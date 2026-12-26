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

describe("the open cancellation of an item (doc 32)", () => {
  const at = new Date("2026-12-24T09:00:00.000Z");
  const cancelOf = (r: Record<string, unknown> | null, booking?: Record<string, unknown>) =>
    orderFactsOf({
      id: "o1",
      status: "confirmed",
      placedAt: new Date("2026-12-24T08:00:00.000Z"),
      quote: null,
      paymentSaga: null,
      items: [
        {
          chargedAmountMinor: 34_600n,
          discountAllocMinor: 1_000n,
          taxAllocMinor: null,
          cancellationRequests: r ? [{ kind: "supported", status: "requested", requestedVia: "staff", eligibility: {}, attentionRequiredAt: null, createdAt: at, ...r }] : [],
          supplierBookings: booking ? [{ state: "confirmed", events: [], documents: [], ...booking }] : [],
        },
      ],
      staffAuthorisations: [],
      remedies: [],
    } as unknown as Parameters<typeof orderFactsOf>[0]);
  const manual = { mode: "manual", lockedPercent: 75, lockedStepUntilUtc: "2026-12-25T06:00:00.000Z" };

  it("manual: the most it can be until it is recorded, then what TravelDesk returns, of what the client paid for it", () => {
    const facts = cancelOf({ eligibility: manual, attentionRequiredAt: at });
    expect(facts.items[0].cancel).toEqual({ kind: "waiting", manual: true, checking: false, late: false, percent: 75, refundMinor: 25_200, upTo: true, free: null, at: at.toISOString() });
    expect(facts.changedAt).toBe(at.toISOString());
    expect(cancelOf({ eligibility: { ...manual, returnedPercent: 40 } }).items[0].cancel).toMatchObject({ percent: 40, refundMinor: 13_440, upTo: false });
    // Nothing comes back: that is an amount too, not "unknown".
    expect(cancelOf({ eligibility: { ...manual, returnedPercent: 0 } }).items[0].cancel).toMatchObject({ percent: 0, refundMinor: 0, upTo: false });
    // A record above the lock is none.
    expect(cancelOf({ eligibility: { ...manual, returnedPercent: 80 } }).items[0].cancel).toMatchObject({ percent: 75, refundMinor: 25_200, upTo: true });
  });

  it("by hand at 100%: being checked when a cancel was sent before, waiting when the client asked in time", () => {
    const full = { ...manual, lockedPercent: 100 };
    expect(cancelOf({ eligibility: full }).items[0].cancel).toMatchObject({ checking: true, percent: 100, refundMinor: 33_600 });
    expect(cancelOf({ eligibility: { ...full, askedInTime: true } }).items[0].cancel).toMatchObject({ checking: false, percent: 100, refundMinor: 33_600 });
  });

  it("manual with a damaged snapshot: no number", () => {
    expect(cancelOf({ eligibility: { mode: "manual" } }).items[0].cancel).toMatchObject({ manual: true, percent: null, refundMinor: null });
  });

  it("ordinary: no number, and late once it is flagged", () => {
    expect(cancelOf({}).items[0].cancel).toMatchObject({ kind: "waiting", manual: false, late: false, percent: null, refundMinor: null, upTo: false });
    expect(cancelOf({ status: "cancel_unverified", attentionRequiredAt: at }).items[0].cancel).toMatchObject({ late: true });
  });

  it("only a client's request to our team reads as asked; a refund under way is no open cancellation", () => {
    for (const requestedVia of ["customer", "guest"]) expect(cancelOf({ kind: "exception", status: "exception_open", requestedVia }).items[0].cancel).toMatchObject({ kind: "asked" });
    expect(cancelOf({ kind: "exception", status: "exception_open" }).items[0].cancel).toBeNull();
    expect(cancelOf({ status: "refund_pending" }).items[0].cancel).toBeNull();
    expect(cancelOf(null).items[0].cancel).toBeNull();
  });

  it("the free time a client asked in, only for a request made in it about this booking", () => {
    const until = "2026-12-24T09:00:00.001Z";
    const start = "2026-12-25T09:00:00.000Z";
    const facts = { freeCancellationUntilUtc: until, serviceStartUtc: start, nonRefundableAfterConfirm: false };
    const booking = { id: "b1", bookingKind: "live_book" };
    const free = (over: Record<string, unknown> = {}, b: Record<string, unknown> | undefined = booking) =>
      cancelOf({ kind: "exception", status: "exception_open", requestedVia: "customer", supplierBookingId: "b1", eligibility: facts, ...over }, b).items[0].cancel?.free;
    expect(free()).toEqual({ until, start });
    expect(free({ requestedVia: "guest" })).toEqual({ until, start });
    // Asked at the very end of it is asked too late, as for the refund.
    expect(free({ eligibility: { ...facts, freeCancellationUntilUtc: at.toISOString() } })).toBeNull();
    expect(free({ eligibility: { ...facts, freeCancellationUntilUtc: null } })).toBeNull();
    expect(free({ eligibility: { ...facts, nonRefundableAfterConfirm: true } })).toBeNull();
    for (const eligibility of [null, {}, { freeCancellationUntilUtc: until }, { ...facts, freeCancellationUntilUtc: "soon" }, { ...facts, serviceStartUtc: "soon" }]) expect(free({ eligibility })).toBeNull();
    expect(free({ supplierBookingId: "b0" })).toBeNull();
    expect(free({}, { id: "b1", bookingKind: "ticket_only" })).toBeNull();
    expect(free({ kind: "supported", status: "requested" })).toBeNull();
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
      items: [{ cancellationRequests: [], supplierBookings: [{ state, attentionRequiredAt: null, confirmedAt: ago(40), events: confirmed ? [{ at: confirmed }] : [], documents: [] }] }],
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

describe("the refund of a cancelled booking", () => {
  const all = (refundedMinor: bigint, refunds: string[], requests: { kind: string; status: string }[] = [], flag: string | null | undefined = undefined) =>
    orderFactsOf({
      id: "o1",
      status: "confirmed",
      placedAt: new Date(0),
      quote: null,
      paymentSaga: { state: "fulfilled", payment: { quoteId: "q1", amountMinor: 100n, capturedMinor: 100n, refundedMinor, authorizedAt: null, capturedAt: null, refunds: refunds.map((status) => ({ status, amountMinor: 50n })) } },
      items: [{ cancellationRequests: requests.map((r) => ({ ...r, requestedVia: "staff", eligibility: null, attentionRequiredAt: null, createdAt: new Date(0) })), supplierBookings: [{ state: "cancelled", attentionRequiredAt: flag === undefined ? null : new Date(0), errorCode: flag ?? null, events: [], documents: [] }] }],
      staffAuthorisations: [],
      remedies: [],
    } as unknown as Parameters<typeof orderFactsOf>[0]);
  const facts = (...a: Parameters<typeof all>) => all(...a).refundDone;
  const given = (refundedMinor: bigint, ...refunds: string[]) => facts(refundedMinor, refunds);
  const done = (...refunds: string[]) => given(refunds.includes("succeeded") ? 50n : 0n, ...refunds);

  it("has arrived when the newest one succeeded and none is on its way", () => {
    expect([done("succeeded"), done("failed", "succeeded")]).toEqual([true, true]);
    expect([done(), done("requested"), done("accepted"), done("unknown"), done("failed"), done("succeeded", "failed"), done("unknown", "succeeded")]).toEqual(Array(7).fill(false));
  });

  it("has arrived when ours failed and the money was sent at the provider", () => {
    expect([given(50n, "failed"), given(100n), given(50n), given(50n, "failed", "accepted")]).toEqual([true, true, false, false]);
  });

  it("has not arrived while the cancellation is open: some of the money is not all that is owed", () => {
    const open = { kind: "supported", status: "refund_failed" };
    expect([facts(50n, ["failed"], [open]), facts(100n, [], [open]), facts(50n, ["succeeded"], [open])]).toEqual([false, false, false]);
    // A question of the client says nothing about the money.
    expect(facts(50n, ["succeeded"], [{ kind: "exception", status: "exception_open" }])).toBe(true);
  });

  it("has arrived once the cancellation closed as refunded, whoever sent the money", () => {
    const closed = { kind: "supported", status: "refunded" };
    // Half was owed and sent at the provider; closed on evidence, as the payment cannot be read here; asked about since.
    expect([facts(50n, [], [closed]), facts(0n, ["failed"], [closed]), facts(50n, [], [{ kind: "exception", status: "exception_open" }, closed])]).toEqual([true, true, true]);
    // A person still decides about the rest.
    for (const code of ["refund_short_of_full_cancel", "cancelled_after_refusal"]) expect(facts(50n, ["succeeded"], [closed], code), code).toBe(false);
    // A flag left from a cancel that was unclear at first says nothing about the money.
    expect(facts(100n, ["succeeded"], [closed], null)).toBe(true);
  });

  it("is never coming when TravelDesk returned nothing, unless a person still decides", () => {
    // Read with these states only: `refused` is the close with nothing returned (DESK_ORDER_SELECT).
    const nothing = { kind: "supported", status: "refused" };
    expect(all(0n, [], [nothing])).toMatchObject({ noRefund: true, refundDone: false });
    expect(all(0n, [], [{ kind: "exception", status: "exception_open" }, nothing])).toMatchObject({ noRefund: true });
    for (const code of ["refund_short_of_full_cancel", "cancelled_after_refusal"]) expect(all(0n, [], [nothing], code).noRefund, code).toBe(false);
    // Beside another item's refund: that one says how it ends.
    expect(all(50n, ["succeeded"], [nothing, { kind: "supported", status: "refunded" }])).toMatchObject({ noRefund: false, refundDone: true });
    expect(all(50n, ["accepted"], [nothing, { kind: "supported", status: "refund_pending" }])).toMatchObject({ noRefund: false, refundDone: false });
    for (const none of [[], [{ kind: "supported", status: "requested" }], [{ kind: "exception", status: "exception_open" }]]) expect(all(0n, [], none).noRefund).toBe(false);
  });
});
