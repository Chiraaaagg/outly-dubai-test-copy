import { describe, expect, it } from "vitest";
import { applySupplierLineRules, MIN_PAYMENT_WINDOW_MS } from "../supplier-line-rules";
import type { SupplierQuoteResult } from "../contracts";

/**
 * The supplier line rules the website's quote and the staff Desk share (plan 2.9). The
 * website's own results are covered by quote.service.test.ts. Synthetic figures only.
 */

const NOW = new Date("2026-11-01T08:00:00Z"); // 12:00 in Dubai
const DATE = "2026-11-05";

type Yes = Extract<SupplierQuoteResult, { ok: true }>;
const supplier = (over: Partial<Yes> = {}): Yes => ({
  ok: true,
  slotRef: "17@18:00",
  netAedMinor: 30_000n,
  netUsdMinor: 8_000n,
  checkedAt: NOW.toISOString(),
  capacity: "limited",
  seatsLeft: 3,
  cutoffUtc: "2026-11-05T10:00:00.000Z",
  issuesTicketsAtConfirm: "no",
  // 24 hours before 18:00 Dubai on the service date.
  supplierFreeCancellationUntilUtc: "2026-11-04T14:00:00.000Z",
  ticketValidUntil: null,
  ...over,
});
const apply = (s: Yes, over: Partial<Parameters<typeof applySupplierLineRules>[0]> = {}) => applySupplierLineRules({ supplier: s, seats: 2, serviceDate: DATE, freeCancellationHours: 24, now: NOW, ...over });

describe("applySupplierLineRules", () => {
  it("a party above the seats left is refused; exactly the seats left passes", () => {
    expect(apply(supplier(), { seats: 4 })).toEqual({ ok: false, reason: "sold_out", policyChanged: false });
    expect(apply(supplier(), { seats: 3 }).ok).toBe(true);
    expect(apply(supplier({ capacity: "unlimited", seatsLeft: null }), { seats: 40 }).ok).toBe(true);
  });

  it("an unknown seat count is refused unless the supplier states that it gives none", () => {
    const unknown = { capacity: "unknown", seatsLeft: null } as const;
    expect(apply(supplier(unknown))).toMatchObject({ ok: false, reason: "availability_unknown" });
    expect(apply(supplier({ ...unknown, seatsUnstated: true })).ok).toBe(true);
  });

  it("less than the payment window before the cut-off is refused; exactly the window passes", () => {
    const at = (ms: number) => supplier({ cutoffUtc: new Date(NOW.getTime() + ms).toISOString() });
    expect(apply(at(MIN_PAYMENT_WINDOW_MS - 1))).toMatchObject({ ok: false, reason: "past_cutoff" });
    expect(apply(at(MIN_PAYMENT_WINDOW_MS)).ok).toBe(true);
  });

  it("the deadline is never later than the supplier's", () => {
    const equal = apply(supplier());
    expect(equal).toEqual({ ok: true, freeCancellationUntilUtc: "2026-11-04T14:00:00.000Z", nonRefundableAfterConfirm: false });
    // One minute earlier than the page's promise: refused, never shown with the later time.
    expect(apply(supplier({ supplierFreeCancellationUntilUtc: "2026-11-04T13:59:00.000Z" }))).toEqual({ ok: false, reason: "policy_exceeds_supplier", policyChanged: true });
    // A more generous supplier does not lengthen ours either.
    expect(apply(supplier({ supplierFreeCancellationUntilUtc: "2026-11-05T08:00:00.000Z" }))).toMatchObject({ ok: true, freeCancellationUntilUtc: "2026-11-04T14:00:00.000Z" });
  });

  it("a promise the supplier cannot keep is refused and reported as changed terms", () => {
    for (const s of [supplier({ issuesTicketsAtConfirm: "unknown" }), supplier({ supplierFreeCancellationUntilUtc: null }), supplier({ supplierFreeCancellationUntilUtc: "soon" }), supplier({ openDatedTicket: true })]) {
      expect(apply(s)).toEqual({ ok: false, reason: "policy_exceeds_supplier", policyChanged: true });
    }
  });

  it("no promise, or one that has passed, is non-refundable", () => {
    expect(apply(supplier({ supplierFreeCancellationUntilUtc: null, issuesTicketsAtConfirm: "yes" }), { freeCancellationHours: 0 })).toEqual({ ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true });
    expect(apply(supplier({ cutoffUtc: null }), { now: new Date("2026-11-04T14:00:00.000Z") })).toEqual({ ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true });
  });

  it("a date-only line counts from the start of the day, whatever start its row names", () => {
    const dateOnly = supplier({ availabilitySlot: { timeSlotId: 0, startMinutes: 1080, endMinutes: 1200 }, supplierFreeCancellationUntilUtc: "2026-11-03T20:00:00.000Z" });
    expect(apply(dateOnly)).toMatchObject({ ok: true, freeCancellationUntilUtc: "2026-11-03T20:00:00.000Z" });
  });
});
