import { describe, expect, it } from "vitest";
import { applySupplierLineRules, MIN_PAYMENT_WINDOW_MS, storedRefundStepsSchema, tieredPolicyText } from "../supplier-line-rules";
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
const apply = (s: Yes, over: Partial<Parameters<typeof applySupplierLineRules>[0]> = {}) => applySupplierLineRules({ supplier: s, seats: 2, serviceDate: DATE, freeCancellationHours: 24, partialSteps: false, hasPickup: false, now: NOW, ...over });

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
    expect(equal).toEqual({ ok: true, freeCancellationUntilUtc: "2026-11-04T14:00:00.000Z", nonRefundableAfterConfirm: false, refundSteps: null });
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
    expect(apply(supplier({ supplierFreeCancellationUntilUtc: null, issuesTicketsAtConfirm: "yes" }), { freeCancellationHours: 0 })).toEqual({ ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true, refundSteps: null });
    expect(apply(supplier({ cutoffUtc: null }), { now: new Date("2026-11-04T14:00:00.000Z") })).toEqual({ ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true, refundSteps: null });
  });

  it("a date-only line counts from the start of the day, whatever start its row names", () => {
    const dateOnly = supplier({ availabilitySlot: { timeSlotId: 0, startMinutes: 1080, endMinutes: 1200 }, supplierFreeCancellationUntilUtc: "2026-11-03T20:00:00.000Z" });
    expect(apply(dateOnly)).toMatchObject({ ok: true, freeCancellationUntilUtc: "2026-11-03T20:00:00.000Z" });
  });
});

describe("partial refund steps (doc 32)", () => {
  const RULES = [{ moreThanHours: 72, refundPercent: 100 }, { moreThanHours: 48, refundPercent: 75 }, { moreThanHours: 24, refundPercent: 50 }];
  // The 18:00 Dubai start on 5 November is 14:00 UTC, so the free window ends on 2 November at 14:00 UTC.
  const FREE = "2026-11-02T14:00:00.000Z";
  const seventyFive = { percent: 75, moreThanHours: 48, untilUtc: "2026-11-03T14:00:00.000Z" };
  const fifty = { percent: 50, moreThanHours: 24, untilUtc: "2026-11-04T14:00:00.000Z" };
  const tiered = (over: Partial<Yes> = {}) => supplier({ cutoffUtc: null, supplierFreeCancellationUntilUtc: FREE, supplierRefundRules: RULES, ...over });
  const steps = (s: Yes, over: Parameters<typeof apply>[1] = {}) => apply(s, { freeCancellationHours: 72, partialSteps: true, ...over });
  const none = { ok: true, freeCancellationUntilUtc: FREE, nonRefundableAfterConfirm: false, refundSteps: null };

  it("follow the free window, counted from the booked start", () => {
    expect(steps(tiered())).toEqual({ ...none, refundSteps: { v: 1, basis: "slot_start", startUtc: "2026-11-05T14:00:00.000Z", steps: [seventyFive, fifty] } });
  });

  it("the switch off gives today's terms, before and after the free window", () => {
    expect(steps(tiered(), { partialSteps: false })).toEqual(none);
    expect(steps(tiered(), { partialSteps: false, now: new Date(FREE) })).toEqual({ ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true, refundSteps: null });
  });

  it("a sale after the free window carries the steps still open; each deadline itself is too late", () => {
    const at = (iso: string) => steps(tiered(), { now: new Date(iso) });
    const before = (iso: string) => new Date(Date.parse(iso) - 1).toISOString();
    expect(at(before(FREE))).toMatchObject({ freeCancellationUntilUtc: FREE, refundSteps: { steps: [seventyFive, fifty] } });
    expect(at(FREE)).toMatchObject({ freeCancellationUntilUtc: null, nonRefundableAfterConfirm: false, refundSteps: { steps: [seventyFive, fifty] } });
    expect(at(before(seventyFive.untilUtc))).toMatchObject({ refundSteps: { steps: [seventyFive, fifty] } });
    expect(at(seventyFive.untilUtc)).toMatchObject({ nonRefundableAfterConfirm: false, refundSteps: { steps: [fifty] } });
    expect(at(fifty.untilUtc)).toEqual({ ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true, refundSteps: null });
  });

  it("no known start, or a date-only line, counts from 00:00 in Dubai", () => {
    const day = { basis: "day_start", startUtc: "2026-11-04T20:00:00.000Z" };
    const free = { supplierFreeCancellationUntilUtc: "2026-11-01T20:00:00.000Z" };
    expect(steps(tiered({ ...free, slotRef: null }))).toMatchObject({ freeCancellationUntilUtc: "2026-11-01T20:00:00.000Z", refundSteps: day });
    expect(steps(tiered({ ...free, availabilitySlot: { timeSlotId: 0, startMinutes: 1080, endMinutes: 1200 } }))).toMatchObject({ refundSteps: day });
  });

  it("none with a pickup, or without readable rules", () => {
    expect(steps(tiered(), { hasPickup: true })).toEqual(none);
    expect(steps(tiered({ supplierRefundRules: undefined }))).toEqual(none);
    expect(steps(tiered({ supplierRefundRules: [...RULES, { moreThanHours: 12, refundPercent: 120 }] }))).toEqual(none);
  });

  it("none for a page without a refund, whatever the supplier gives back", () => {
    const sold = { ok: true, freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true, refundSteps: null };
    expect(steps(tiered(), { freeCancellationHours: 0 })).toEqual(sold);
    expect(steps(tiered({ issuesTicketsAtConfirm: "yes" }), { freeCancellationHours: 0 })).toEqual(sold);
    expect(steps(tiered({ openDatedTicket: true }), { freeCancellationHours: 0 })).toEqual(sold);
  });

  it("the page sentence names the same steps as the quote", () => {
    expect(tieredPolicyText(72, RULES, false)).toBe("Free cancellation up to 72 hours before the start, 75% back up to 48 hours before, 50% back up to 24 hours before. No refund after that.");
    expect(tieredPolicyText(72, RULES, true)).toBe("Free cancellation up to 72 hours before 00:00 Dubai time on the day, 75% back up to 48 hours before, 50% back up to 24 hours before. No refund after that.");
    expect(tieredPolicyText(2, [{ moreThanHours: 1, refundPercent: 50 }, { moreThanHours: 0, refundPercent: 25 }], false)).toBe("Free cancellation up to 2 hours before the start, 50% back up to 1 hour before, 25% back up to the start. No refund after that.");
    // The free window reaches the 75% deadline: that step never opens, so it is not named.
    expect(tieredPolicyText(48, RULES, false)).toBe("Free cancellation up to 48 hours before the start, 50% back up to 24 hours before. No refund after that.");
    for (const [hours, rules] of [[0, RULES], [72, null], [72, [RULES[0]]], [24, RULES]] as const) expect(tieredPolicyText(hours, rules, false)).toBeNull();
  });

  it("a stored line keeps readable steps and drops anything else", () => {
    const v = steps(tiered());
    if (!v.ok) throw new Error("expected terms");
    expect(storedRefundStepsSchema.parse(JSON.parse(JSON.stringify(v.refundSteps)))).toEqual(v.refundSteps);
    for (const bad of [undefined, null, "75%", {}, { ...v.refundSteps, v: 2 }, { ...v.refundSteps, steps: [] }]) expect(storedRefundStepsSchema.parse(bad)).toBeUndefined();
  });
});
