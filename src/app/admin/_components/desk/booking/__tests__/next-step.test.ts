import { describe, expect, it } from "vitest";
import { checkIsLive, nextAskMs, nextSteps, pollDelay, quietMinutes, replaceStep, wayBack } from "../next-step";
import { approvalRefused } from "../text";
import { ALL_PHASES, approval, check, linkPayment, NOW, qrPayment, viewOf } from "./_view";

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
    expect(names(viewOf("priced"))).toEqual(["Take payment by QR", "Send payment link"]);
    expect(steps(viewOf("priced")).main?.approveOwn).toBe(false);
  });

  it("puts the new link first after an earlier link", () => {
    expect(names(viewOf("priced", { linkFirst: true }))).toEqual(["Send new link", "Take payment by QR"]);
    expect(names(viewOf("priced", { linkFirst: true, can: { sendLink: false } }))).toEqual(["Take payment by QR", null]);
  });

  it("shows no way to pay that the server does not allow", () => {
    expect(names(viewOf("priced", { can: { takePayment: false } }))).toEqual(["Send payment link", null]);
    expect(names(viewOf("priced", { can: { takePayment: false, sendLink: false } }))).toEqual([null, null]);
    // Nobody asks for an approval they could not use.
    const cannotSell = { needsApproval: true, sellStop: "not_pilot_user" as const };
    expect(names(viewOf("priced", { ...cannotSell, can: { takePayment: false, sendLink: false } }))).toEqual([null, null]);
    expect(names(viewOf("priced", { ...cannotSell, can: { approve: true, takePayment: false, sendLink: false } }))).toEqual([null, null]);
  });

  it("from the approval limit: an agent sends it, a manager approves by selling", () => {
    expect(names(viewOf("priced", { needsApproval: true, can: { takePayment: false, sendLink: false } }))).toEqual(["Send for approval", null]);
    const own = steps(viewOf("priced", { needsApproval: true, can: { approve: true } }));
    expect([own.main?.label, own.second?.label]).toEqual(["Approve and take payment by QR", "Approve and send payment link"]);
    expect([own.main?.approveOwn, own.second?.approveOwn]).toEqual([true, true]);
    expect(names(viewOf("approved", { needsApproval: true }))).toEqual(["Take payment by QR", "Send payment link"]);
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
    expect(names(viewOf("link_ended"))).toEqual(["Replace link", "Check price again"]);
    expect(steps(viewOf("link_ended", { needsApproval: true, can: { approve: true } })).main).toMatchObject({ label: "Approve and replace link", approveOwn: true });
    expect(steps(viewOf("link_changed", { needsApproval: true, can: { approve: true } })).main).toMatchObject({ label: "Check price for a new link" });
    expect(steps(viewOf("link_changed", { needsApproval: true, can: { approve: true } })).main?.approveOwn).toBeUndefined();
  });

  it("without links a fresh check is the way on from an ended or changed link", () => {
    for (const phase of ["link_ended", "link_changed"] as const) {
      expect(names(viewOf(phase, { can: { sendLink: false } })), phase).toEqual(["Check price again", null]);
      expect(names(viewOf(phase, { can: { sendLink: false, edit: false } })), phase).toEqual([null, null]);
    }
  });

  it("an open link can be replaced by whoever may send one", () => {
    const open = { payment: linkPayment(), linkFirst: true };
    expect(replaceStep(viewOf("awaiting", open))).toBeNull();
    expect(replaceStep(viewOf("awaiting", { ...open, can: { sendLink: true } }))).toMatchObject({ kind: "replace", label: "Replace link", approveOwn: false });
    expect(replaceStep(viewOf("awaiting", { ...open, needsApproval: true, can: { sendLink: true, approve: true } }))).toMatchObject({ label: "Approve and replace link", approveOwn: true });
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

describe("a booking that is done", () => {
  const MIN = 60_000;
  const LAST_DAY = Date.parse("2026-12-26T00:00:00+04:00");

  it("is looked at now and then, slower when nothing happens, and not after the day that follows the activity", () => {
    const ready = viewOf("ticket_ready", { check: check({ freeCancellationUntil: new Date(NOW).toISOString() }) });
    expect([0, 10, 60, 600].map((m) => nextAskMs(ready, false, m * MIN, NOW))).toEqual([MIN, 2 * MIN, 5 * MIN, 5 * MIN]);
    expect(nextAskMs(ready, false, 0, LAST_DAY + 48 * 60 * MIN - 1)).toBe(MIN);
    expect(nextAskMs(ready, false, 0, LAST_DAY + 48 * 60 * MIN)).toBeNull();
    expect(nextAskMs({ ...ready, draft: { lines: [] } }, false, 0, NOW)).toBeNull();
  });

  it("goes at the usual pace once something is waited for, and nothing else asks without that", () => {
    expect(nextAskMs(viewOf("ticket_ready"), true, 0, NOW)).toBe(5_000);
    expect(nextAskMs(viewOf("cancel_waiting"), true, 0, LAST_DAY + 96 * 60 * MIN)).toBe(5_000);
    for (const phase of ALL_PHASES.filter((p) => p !== "ticket_ready")) expect(nextAskMs(viewOf(phase), false, 0, NOW), phase).toBeNull();
  });
});

describe("a ready ticket the client can still cancel online", () => {
  const MIN = 60_000;
  const until = new Date(NOW + 60 * MIN).toISOString();
  const ready = (over = {}) => ({ ...viewOf("ticket_ready"), check: check({ freeCancellationUntil: until, ...over }) });

  it("is asked about every 15 seconds until the free time ends, then at the quiet pace", () => {
    expect([0, 10, 59].map((m) => nextAskMs(ready(), false, m * MIN, NOW + m * MIN))).toEqual([15_000, 15_000, 15_000]);
    expect(nextAskMs(ready(), false, 60 * MIN, NOW + 60 * MIN)).toBe(5 * MIN);
    // Something else is waited for: never slower than that.
    expect(nextAskMs(ready(), true, 0, NOW)).toBe(5_000);
    expect(nextAskMs(ready(), true, 30 * MIN, NOW)).toBe(15_000);
    const change = { open: { id: "c1" } } as unknown as ReturnType<typeof viewOf>["change"];
    expect(nextAskMs({ ...ready(), change }, false, 0, NOW)).toBe(15_000);
  });

  it("keeps the quiet pace when it was never free, or the check is not there, and asks nothing more in other phases", () => {
    for (const view of [ready({ freeCancellationUntil: null }), ready({ nonRefundableAfterConfirm: true }), { ...ready(), check: null }]) expect(nextAskMs(view, false, 0, NOW)).toBe(MIN);
    for (const phase of ALL_PHASES.filter((p) => p !== "ticket_ready")) expect(nextAskMs({ ...viewOf(phase), check: check({ freeCancellationUntil: until }) }, false, 0, NOW), phase).toBeNull();
  });
});

describe("an open change request", () => {
  it("keeps the screen asking in every phase, so the answer appears by itself", () => {
    const change = { open: { id: "c1" } } as unknown as ReturnType<typeof viewOf>["change"];
    for (const phase of ALL_PHASES) expect(nextAskMs({ ...viewOf(phase), change, check: null }, false, 0, NOW), phase).toBe(30_000);
    expect(nextAskMs({ ...viewOf("ticket_ready"), change, check: null }, false, 600_000, NOW)).toBe(120_000);
    expect(nextAskMs({ ...viewOf("not_booked_refunded"), change: null }, false, 0, NOW)).toBeNull();
  });
});

describe("a refused approval", () => {
  const refused = (code: string) => approvalRefused({ ok: false as const, code, message: "You are over the limit" });

  it("speaks about the seller, whose limits they are, and leaves every other refusal as it is", () => {
    expect(refused("over_daily_limit")).toMatchObject({ code: "over_daily_limit", message: "This agent is over today's limit." });
    expect(refused("not_pilot_user")).toMatchObject({ message: "This agent is not on the list of people who may take payments yet." });
    expect(refused("wallet_low")).toMatchObject({ message: "You are over the limit" });
    expect(approvalRefused({ ok: true, data: 1 })).toEqual({ ok: true, data: 1 });
  });
});
