import { describe, expect, it } from "vitest";
import { checkIsLive, nextSteps, pollDelay, quietMinutes, wayBack } from "../next-step";
import { ALL_PHASES, approval, linkPayment, NOW, qrPayment, viewOf } from "./_view";

/** The one main button (plan 2.14): it follows what the server said, never a rule of its own. */

const steps = (view: ReturnType<typeof viewOf>, o: { live?: boolean; rechecked?: boolean } = {}) => nextSteps(view, view.status.phase, { live: o.live ?? true, rechecked: o.rechecked ?? false });
const names = (view: ReturnType<typeof viewOf>, o?: Parameters<typeof steps>[1]) => {
  const { main, second } = steps(view, o);
  return [main?.label ?? null, second?.label ?? null];
};

describe("main button", () => {
  it("checks the price first, and waits for what is still missing", () => {
    expect(names(viewOf("draft"))).toEqual(["Check price", null]);
    expect(steps(viewOf("draft", { missing: ["date"] })).main?.disabled).toBe(true);
    expect(names(viewOf("refused"))).toEqual(["Check price again", null]);
    expect(names(viewOf("priced"), { live: false })).toEqual(["Check price again", null]);
  });

  it("offers both ways to pay to every client, take payment first", () => {
    expect(names(viewOf("priced"))).toEqual(["Take payment", "Send payment link"]);
    expect(steps(viewOf("priced")).main?.approveOwn).toBe(false);
  });

  it("puts the new link first after an earlier link", () => {
    expect(names(viewOf("priced", { linkFirst: true }))).toEqual(["Send new link", "Take payment here"]);
    expect(names(viewOf("priced", { linkFirst: true, can: { sendLink: false } }))).toEqual(["Take payment", null]);
  });

  it("shows no way to pay that the server does not allow", () => {
    expect(names(viewOf("priced", { can: { takePayment: false } }))).toEqual(["Send payment link", null]);
    expect(names(viewOf("priced", { can: { takePayment: false, sendLink: false } }))).toEqual([null, null]);
  });

  it("from the approval limit: an agent sends it, a manager approves by selling", () => {
    expect(names(viewOf("priced", { needsApproval: true, can: { takePayment: false, sendLink: false } }))).toEqual(["Send for approval", null]);
    const own = steps(viewOf("priced", { needsApproval: true, can: { approve: true } }));
    expect([own.main?.label, own.second?.label]).toEqual(["Approve and take payment", "Approve and send payment link"]);
    expect([own.main?.approveOwn, own.second?.approveOwn]).toEqual([true, true]);
    expect(names(viewOf("approved", { needsApproval: true }))).toEqual(["Take payment", "Send payment link"]);
    expect(steps(viewOf("approved", { needsApproval: true })).main?.approveOwn).toBe(false);
  });

  it("lets a manager approve only after their own fresh check and a reviewed change", () => {
    const asked = viewOf("approval_requested", { can: { approve: true } });
    expect(names(asked)).toEqual(["Check again", null]);
    expect(names(asked, { rechecked: true })).toEqual(["Approve", null]);
    expect(names(asked, { rechecked: true, live: false })).toEqual(["Check again", null]);
    const changes = [{ field: "total" as const, from: "AED 2,600.00", to: "AED 2,700.00" }];
    expect(steps(viewOf("approval_requested", { can: { approve: true }, approval: approval({ changes }) }), { rechecked: true }).main?.disabled).toBe(true);
    expect(steps(viewOf("approval_requested", { can: { approve: true }, approval: approval({ changes, changeReviewed: true }) }), { rechecked: true }).main?.disabled).toBe(false);
    expect(names(viewOf("approval_requested"))).toEqual([null, null]);
  });

  it("replaces an ended link, and never approves a new total nobody has read", () => {
    expect(names(viewOf("link_ended"))).toEqual(["Replace link", null]);
    expect(steps(viewOf("link_ended", { needsApproval: true, can: { approve: true } })).main).toMatchObject({ label: "Approve and replace link", approveOwn: true });
    expect(steps(viewOf("link_changed", { needsApproval: true, can: { approve: true } })).main).toMatchObject({ label: "Check price for a new link" });
    expect(steps(viewOf("link_changed", { needsApproval: true, can: { approve: true } })).main?.approveOwn).toBeUndefined();
  });

  it("offers a second press only when the payment page did not open", () => {
    expect(names(viewOf("awaiting"))).toEqual([null, null]);
    expect(names(viewOf("awaiting", { payment: qrPayment({ url: null }), can: { takePayment: true } }))).toEqual(["Try again", null]);
    expect(names(viewOf("awaiting", { payment: qrPayment({ url: null }) }))).toEqual([null, null]);
  });

  it("never offers to pay or book again while money or a booking is on its way", () => {
    for (const phase of ["authorized", "captured", "external_wait", "confirmed", "attention", "not_booked_refunding", "manual"] as const) expect(names(viewOf(phase))).toEqual([null, null]);
  });

  it("has an answer for every phase", () => {
    for (const phase of ALL_PHASES) expect(() => steps(viewOf(phase))).not.toThrow();
  });
});

describe("way back from an approval", () => {
  const back = (view: ReturnType<typeof viewOf>) => wayBack(view, view.status.phase);

  it("asked for: an agent and a manager take it back at once", () => {
    expect(back(viewOf("approval_requested"))).toMatchObject({ label: "Take back request", confirm: false });
    expect(back(viewOf("approval_requested", { can: { approve: true } }))).toMatchObject({ label: "Take back request", confirm: false });
    expect(back(viewOf("approval_requested", { can: { edit: false } }))).toBeNull();
  });

  it("approved: only a manager withdraws it, after a question", () => {
    expect(back(viewOf("approved"))).toBeNull();
    expect(back(viewOf("approved", { can: { approve: true } }))).toMatchObject({ label: "Withdraw approval", confirm: true });
  });

  it("is not offered in any other phase, nor while a payment or link is open", () => {
    for (const phase of ALL_PHASES) if (phase !== "approval_requested" && phase !== "approved") expect(back(viewOf(phase, { can: { approve: true } })), phase).toBeNull();
    for (const payment of [qrPayment(), linkPayment()]) expect(back(viewOf("awaiting", { payment, can: { approve: true } }))).toBeNull();
    // Whatever the phase says, a booking that is locked has no such button.
    expect(back(viewOf("approved", { can: { approve: true, edit: false } }))).toBeNull();
  });
});

describe("clock and polling", () => {
  it("a check ends by the page's clock", () => {
    expect(checkIsLive(viewOf("priced"), NOW)).toBe(true);
    expect(checkIsLive(viewOf("priced"), NOW + 9 * 60_000)).toBe(false);
    expect(checkIsLive(viewOf("draft"), NOW)).toBe(false);
  });

  it("asks every 5, 15, then 30 seconds and names a long silence", () => {
    expect([pollDelay(0), pollDelay(119_999), pollDelay(120_000), pollDelay(599_999), pollDelay(600_000)]).toEqual([5_000, 5_000, 15_000, 15_000, 30_000]);
    expect(pollDelay(0, 30_000)).toBe(30_000);
    expect([quietMinutes(599_999), quietMinutes(600_000), quietMinutes(790_000)]).toEqual([null, 10, 13]);
  });
});
