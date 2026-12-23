import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** The staff cancel of a Desk item shows only what the service offered (`item.staffCancellation`). */

vi.mock("@/app/admin/_actions/bookings", () => ({
  approveResolutionAction: vi.fn(),
  cancelDeskBookingAction: vi.fn(),
  deliberateReadAction: vi.fn(),
  requestRefetchAction: vi.fn(),
  requestResolutionAction: vi.fn(),
}));

const { StaffCancelForm } = await import("../booking-actions");
type Offer = Parameters<typeof StaffCancelForm>[0]["offer"];
const render = (offer: Offer) => renderToStaticMarkup(h(StaffCancelForm, { orderId: "order-1", orderItemId: "item-1", reference: "OUT-000001", booking: "Test activity, 25 Dec 2026", offer }));

describe("StaffCancelForm", () => {
  it("draws nothing without an offer", () => {
    expect(render(null)).toBe("");
  });

  it("offers the cancel with its refund and deadline, and sends nothing before the dialog", () => {
    const html = render({ allowed: true, refundMinor: "123450", currency: "AED", untilUtc: "2026-12-25T11:00:00.000Z" });
    expect(html).toContain("Cancel booking");
    expect(html).toContain("Free cancellation until Fri 25 Dec, 15:00. Refund AED 1,234.50.");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Send to a manager");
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
