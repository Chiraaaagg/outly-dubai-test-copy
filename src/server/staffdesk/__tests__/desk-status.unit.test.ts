import { describe, expect, it } from "vitest";
import { stageOf } from "../desk-labels";
import { orderFactsOf, refundMinorOf } from "../desk-status.service";

type Order = Parameters<typeof refundMinorOf>[0];
const order = (refundedMinor: bigint, refunds: [string, bigint][]) =>
  ({ paymentSaga: { payment: { capturedMinor: 62_500n, refundedMinor, refunds: refunds.map(([status, amountMinor]) => ({ status, amountMinor })) } } }) as unknown as Order;

describe("the refund on the Desk screen (doc 32)", () => {
  it("is what goes back, not what was paid", () => {
    expect(refundMinorOf(order(0n, [["pending", 46_875n]]))).toBe(46_875);
    expect(refundMinorOf(order(46_875n, [["succeeded", 46_875n]]))).toBe(46_875);
    expect(refundMinorOf(order(0n, [["failed", 46_875n], ["pending", 31_250n]]))).toBe(31_250);
    // Made at the provider, without a row of ours.
    expect(refundMinorOf(order(62_500n, []))).toBe(62_500);
  });

  it("is null while it is not known", () => {
    for (const o of [null, { paymentSaga: null } as unknown as Order, order(0n, []), order(0n, [["failed", 46_875n]])]) expect(refundMinorOf(o)).toBeNull();
  });
});

describe("the time of the confirmation", () => {
  const NOW = Date.parse("2026-12-24T10:00:00.000Z");
  const ago = (minutes: number) => new Date(NOW - minutes * 60_000);
  /** A paid sale whose booking waited for an external supplier from 40 minutes ago. */
  const facts = (state: string, confirmed: Date | null) =>
    orderFactsOf({
      id: "o1",
      status: "confirmed",
      placedAt: ago(45),
      quote: { id: "q1" },
      paymentSaga: { state: "fulfilled", payment: { quoteId: "q1", amountMinor: 62_500n, capturedMinor: 62_500n, refundedMinor: 0n, authorizedAt: ago(42), capturedAt: ago(41), refunds: [] } },
      items: [{ supplierBookings: [{ state, attentionRequiredAt: null, confirmedAt: ago(40), events: confirmed ? [{ at: confirmed }] : [], documents: [] }] }],
      staffAuthorisations: [],
      remedies: [],
    } as unknown as Parameters<typeof orderFactsOf>[0]);
  const stage = (confirmed: Date | null) =>
    stageOf({ movedToManual: false, refusal: null, check: null, requestedAt: null, approval: null, link: null, order: facts("confirmed", confirmed), ticket: { openedAt: null, chatOpenedAt: null, emailedAt: null } }, NOW);

  it("is the move into `confirmed`, not the start of the wait before it", () => {
    expect(facts("confirmed", ago(1)).items[0].confirmedAt).toBe(ago(1).toISOString());
    expect(stage(ago(1))).toMatchObject({ phase: "confirmed", twist: null, at: ago(1).toISOString() });
    expect(stage(ago(6))).toMatchObject({ phase: "confirmed", twist: "overdue" });
  });

  it("is the booking's own time when no event is stored", () => {
    expect(facts("confirmed", null).items[0].confirmedAt).toBe(ago(40).toISOString());
  });
});
