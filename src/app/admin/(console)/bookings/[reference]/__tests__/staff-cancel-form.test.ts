import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** The staff cancel of a Desk item shows only what the service offered (`item.staffCancellation`); so does an open cancellation made by hand (doc 32). */

vi.mock("@/app/admin/_actions/bookings", () => ({
  approveResolutionAction: vi.fn(),
  cancelDeskBookingAction: vi.fn(),
  checkManualCancelAction: vi.fn(),
  deliberateReadAction: vi.fn(),
  refuseManualCancelAction: vi.fn(),
  requestRefetchAction: vi.fn(),
  requestResolutionAction: vi.fn(),
}));

const { CloseManualRequestForm, ManualCancelPanel, StaffCancelForm } = await import("../booking-actions");
type Offer = Parameters<typeof StaffCancelForm>[0]["offer"];
const render = (offer: Offer) => renderToStaticMarkup(h(StaffCancelForm, { orderId: "order-1", orderItemId: "item-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", offer, request: null }));

describe("StaffCancelForm", () => {
  it("draws nothing without an offer", () => {
    expect(render(null)).toBe("");
  });

  it("offers the cancel with its refund and deadline, and sends nothing before the dialog", () => {
    const html = render({ allowed: true, percent: 100, refundMinor: "123450", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: false });
    expect(html).toContain("Cancel booking");
    expect(html).toContain("Free cancellation until Fri 25 Dec, 15:00. Refund AED 1,234.50.");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Send to a manager");
    expect(html).not.toContain("by hand");
  });

  it("in a refund step it says how much, until when, and what to do first", () => {
    const html = render({ allowed: true, percent: 75, refundMinor: "17175", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: false });
    expect(html).toContain("75% refund until Fri 25 Dec, 15:00. Refund AED 171.75.");
    expect(html).toContain("ask TravelDesk operations to cancel it by hand");
    expect(html).not.toContain("Free cancellation");
  });

  it("a step the client asked in earlier shows no deadline, only why it still counts", () => {
    const html = render({ allowed: true, percent: 75, refundMinor: "17175", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z", fixedByClient: true });
    expect(html).toContain("75% refund, fixed when the client asked our team. Refund AED 171.75.");
    expect(html).not.toContain("until");
  });

  it("outside the policy it asks a manager, and says that this cancels nothing", () => {
    const html = render({ allowed: false, message: "Outside free cancellation. Send to a manager.", canAskManager: true });
    expect(html).toMatch(/<input type="hidden" name="kind" value="exception"\/>/);
    for (const [name, value] of [["orderId", "order-1"], ["orderItemId", "item-1"], ["reference", "OUT-000001"]]) expect(html).toContain(`name="${name}" value="${value}"`);
    expect(html).toContain("Nothing is cancelled or refunded by this.");
    expect(html).not.toContain("Cancel booking");
  });

  it("only says why when a manager cannot help either", () => {
    const html = render({ allowed: false, message: "Tickets cannot be cancelled.", canAskManager: false });
    expect(html).toContain("Tickets cannot be cancelled.");
    expect(html).not.toMatch(/<form|<button/);
  });
});

describe("ManualCancelPanel", () => {
  type Request = Parameters<typeof ManualCancelPanel>[0]["request"];
  const open = { requestId: "req-1", percent: 75, refundMinor: "17175", currency: "AED", stepUntilUtc: "2026-12-25T11:00:00.000Z", supplierRef: "900123", supplierCancelled: false };
  const panel = (request: Request, mayAct = true) => renderToStaticMarkup(h(ManualCancelPanel, { orderId: "order-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", request, mayAct }));

  it("draws nothing without an open request", () => {
    expect(panel(null)).toBe("");
  });

  it("says what was promised, what to do first, and offers both answers", () => {
    const html = panel(open);
    expect(html).toContain("The client was promised a 75% refund, AED 171.75.");
    expect(html).toContain("First ask TravelDesk operations to cancel booking 900123 by hand, before Fri 25 Dec, 15:00.");
    expect(html).toContain("Check with TravelDesk");
    expect(html).toContain("TravelDesk refused");
    expect(html).toContain('name="requestId" value="req-1"');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it("no buttons for someone who may not cancel, or once TravelDesk shows it cancelled", () => {
    expect(panel(open, false)).not.toMatch(/<form|<button/);
    expect(panel(open, false)).toContain("75% refund");
    // Nor the name of a button they do not have: who does it instead.
    expect(panel(open, false)).not.toContain("press Check with TravelDesk");
    expect(panel(open, false)).toContain("Tell a manager or our operations team. They ask TravelDesk to cancel booking 900123 by hand, before Fri 25 Dec, 15:00, and check it here.");
    const done = panel({ ...open, supplierCancelled: true });
    expect(done).not.toMatch(/<form|<button/);
    expect(done).toContain("The refund starts by itself.");
  });

  it("a promise that cannot be read shows no amount", () => {
    const html = panel({ ...open, percent: null, refundMinor: null });
    expect(html).toContain("The promised refund cannot be read. Send this to a manager.");
    expect(html).not.toContain("AED");
  });
});

describe("CloseManualRequestForm", () => {
  const close = (open: boolean) => renderToStaticMarkup(h(CloseManualRequestForm, { targetId: "req-1", reference: "OUT-000001", evidenceMax: 120, open }));

  it("shows only while the request waits", () => {
    expect(close(true)).toContain("Close without a refund");
    expect(close(false)).toBe("");
  });
});

const src = readFileSync(join(process.cwd(), "src/app/admin/(console)/bookings/[reference]/booking-actions.tsx"), "utf8");

describe("answers and typed fields", () => {
  it("every form that asks for evidence keeps what was typed when it is refused", () => {
    const forms = src.split("<form ").slice(1).filter((f) => f.split("</form>")[0].includes("<EvidenceField"));
    expect(forms).toHaveLength(4);
    for (const f of forms) expect(f).toMatch(/^action=\{action\} onSubmit=\{keepTyped\(action\)\}/);
  });

  it("cancelled at TravelDesk after all is good news, not an error", () => {
    const branch = src.split('r.reason === "supplier_shows_cancelled")')[1].split(");")[0];
    expect(branch).toContain('role="status"');
    expect(branch).toContain("--color-success");
  });
});

describe("keyboard focus", () => {

  it("a pressed submit button is never switched off while its form runs: aria-disabled and a click guard", () => {
    expect(src.match(/type="submit"/g)).toHaveLength(1);
    expect(src).toContain("aria-disabled={pending || undefined} onClick={(e) => pending && e.preventDefault()}");
    expect(src).not.toMatch(/\sloading=\{/);
  });
});
