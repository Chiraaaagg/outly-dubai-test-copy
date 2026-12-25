import { describe, expect, it, vi } from "vitest";
import type { CancellationFacts } from "../cancellation.service";

/**
 * Cancellation eligibility from the stored verified policy only (doc 22
 * §23 B5, F15, F51). Pure: the database module throws if touched. The
 * request flow runs against the disposable database in
 * src/server/__tests__/b5/customer-cancellation.test.ts.
 */

vi.mock("../../lib/db", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("no database in this suite"); } }),
  TX_OPTIONS: {},
}));

const { evaluateCancellation, serviceStartUtc } = await import("../cancellation.service");

const NOW = new Date("2030-01-10T08:00:00.000Z");

function facts(over: Partial<CancellationFacts> = {}): CancellationFacts {
  return {
    orderItemId: "01890000-0000-7000-8000-0000000000a1",
    rail: "self_serve",
    fulfilmentOrigin: "instant_checkout",
    serviceDate: "2030-01-15",
    startMinutes: 600,
    booking: { id: "01890000-0000-7000-8000-0000000000b1", state: "confirmed" },
    policy: { freeCancellationUntilUtc: "2030-01-14T06:00:00.000Z", nonRefundableAfterConfirm: false },
    issuesTicketsAtConfirm: "no",
    ticketsStored: false,
    currency: "INR",
    payableMinor: 250_000n,
    payment: { id: "01890000-0000-7000-8000-0000000000c1", captured: true, verified: true, refundableMinor: 250_000n, frozen: false },
    orderPaid: true,
    ...over,
  };
}

describe("evaluateCancellation", () => {
  it("eligible: the payable allocation, the currency and the stored deadline", () => {
    expect(evaluateCancellation(facts(), NOW)).toEqual({ kind: "eligible", refundMinor: "250000", currency: "INR", untilUtc: "2030-01-14T06:00:00.000Z" });
  });

  it("each refusal names its reason", () => {
    const cases: Array<[Partial<CancellationFacts>, string, boolean]> = [
      [{ fulfilmentOrigin: "assisted_conversion" }, "not_supported", true],
      [{ rail: "assisted" }, "not_supported", true],
      [{ policy: { freeCancellationUntilUtc: "2030-01-14T06:00:00.000Z", nonRefundableAfterConfirm: true } }, "non_refundable", true],
      [{ policy: { freeCancellationUntilUtc: null, nonRefundableAfterConfirm: false } }, "non_refundable", true],
      [{ policy: null }, "non_refundable", true],
      [{ policy: { freeCancellationUntilUtc: "2030-01-10T07:59:59.000Z", nonRefundableAfterConfirm: false } }, "past_deadline", true],
      [{ issuesTicketsAtConfirm: "unknown" }, "tickets_issued", true],
      [{ issuesTicketsAtConfirm: "yes" }, "tickets_issued", true],
      [{ payment: null }, "payment_not_refundable", true],
      [{ payment: { id: "x", captured: false, verified: true, refundableMinor: 0n, frozen: false } }, "payment_not_refundable", true],
      [{ payment: { id: "x", captured: true, verified: false, refundableMinor: 250_000n, frozen: false } }, "payment_not_refundable", true],
      [{ payment: { id: "x", captured: true, verified: true, refundableMinor: 249_999n, frozen: false } }, "payment_not_refundable", true],
      [{ payment: { id: "x", captured: true, verified: true, refundableMinor: 250_000n, frozen: true } }, "payment_not_refundable", false],
      [{ payableMinor: null }, "payment_not_refundable", true],
      [{ serviceDate: "2030-01-10", startMinutes: 9 * 60 }, "activity_started", false],
    ];
    for (const [over, reason, exceptionAllowed] of cases) {
      expect(evaluateCancellation(facts(over), NOW), JSON.stringify(over, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toEqual({ kind: "not_eligible", reason, exceptionAllowed });
    }
  });

  it("the activity start counts before the policy: a started activity offers no exception either", () => {
    expect(evaluateCancellation(facts({ serviceDate: "2030-01-09", issuesTicketsAtConfirm: "yes", policy: null }), NOW)).toEqual({ kind: "not_eligible", reason: "activity_started", exceptionAllowed: false });
  });

  it("nothing to offer before the operator confirms, or once the booking is gone", () => {
    for (const state of ["awaiting_payment", "confirming", "cancelling", "cancelled"]) {
      expect(evaluateCancellation(facts({ booking: { id: "b", state } }), NOW)).toEqual({ kind: "none" });
    }
    expect(evaluateCancellation(facts({ booking: null }), NOW)).toEqual({ kind: "none" });
    expect(evaluateCancellation(facts({ rail: "assisted", orderPaid: false }), NOW)).toEqual({ kind: "none" });
  });

  it("after the operator refused a cancellation (F51) the booking is live: no self-serve cancel, but our team may be asked", () => {
    expect(evaluateCancellation(facts({ booking: { id: "b", state: "cancel_refused" } }), NOW)).toEqual({ kind: "not_eligible", reason: "non_refundable", exceptionAllowed: true });
    expect(evaluateCancellation(facts({ booking: { id: "b", state: "cancel_refused" }, serviceDate: "2030-01-09" }), NOW)).toEqual({ kind: "not_eligible", reason: "activity_started", exceptionAllowed: false });
  });
});

describe("serviceStartUtc", () => {
  it("is the Dubai local start (UTC+4), or local midnight without a slot", () => {
    expect(serviceStartUtc("2030-01-15", 600).toISOString()).toBe("2030-01-15T06:00:00.000Z");
    expect(serviceStartUtc("2030-01-15", null).toISOString()).toBe("2030-01-14T20:00:00.000Z");
  });
});

describe("evaluateCancellation: partial refund steps (doc 32)", () => {
  // Start 2030-01-15 10:00 Dubai (06:00Z): 75% until 72 h before, 50% until 24 h before.
  const refundSteps = {
    v: 1 as const,
    basis: "slot_start" as const,
    startUtc: "2030-01-15T06:00:00.000Z",
    steps: [
      { percent: 75, moreThanHours: 72, untilUtc: "2030-01-12T06:00:00.000Z" },
      { percent: 50, moreThanHours: 24, untilUtc: "2030-01-14T06:00:00.000Z" },
    ],
  };
  const policy = { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z", nonRefundableAfterConfirm: false, refundSteps };
  const at = (iso: string) => new Date(iso);
  const IN_75 = at("2030-01-11T12:00:00.000Z");

  it("full, then 75%, then 50%, then nothing; each deadline itself is too late", () => {
    const full = { kind: "eligible", refundMinor: "250000", currency: "INR", untilUtc: "2030-01-11T06:00:00.000Z" };
    const p75 = { kind: "partial", percent: 75, refundMinor: "187500", currency: "INR", untilUtc: "2030-01-12T06:00:00.000Z" };
    const p50 = { kind: "partial", percent: 50, refundMinor: "125000", currency: "INR", untilUtc: "2030-01-14T06:00:00.000Z" };
    const cases: Array<[string, unknown]> = [
      ["2030-01-11T05:59:59.999Z", full],
      ["2030-01-11T06:00:00.000Z", p75],
      ["2030-01-12T05:59:59.999Z", p75],
      ["2030-01-12T06:00:00.000Z", p50],
      ["2030-01-14T05:59:59.999Z", p50],
      ["2030-01-14T06:00:00.000Z", { kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true }],
    ];
    for (const [t, expected] of cases) expect(evaluateCancellation(facts({ policy }), at(t)), t).toEqual(expected);
  });

  it("a step is offered when there never was a free window", () => {
    expect(evaluateCancellation(facts({ policy: { ...policy, freeCancellationUntilUtc: null } }), NOW)).toMatchObject({ kind: "partial", percent: 75 });
  });

  it("without stored steps nothing changes", () => {
    const old = { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z", nonRefundableAfterConfirm: false };
    expect(evaluateCancellation(facts({ policy: old }), NOW)).toMatchObject({ kind: "eligible", refundMinor: "250000" });
    expect(evaluateCancellation(facts({ policy: old }), IN_75)).toEqual({ kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true });
  });

  it("every guard still comes first", () => {
    const pay = { id: "x", captured: true, verified: true, refundableMinor: 250_000n, frozen: false };
    const cases: Array<[Partial<CancellationFacts>, string]> = [
      [{ rail: "assisted" }, "not_supported"],
      [{ policy: { ...policy, nonRefundableAfterConfirm: true } }, "non_refundable"],
      [{ issuesTicketsAtConfirm: "yes" }, "tickets_issued"],
      [{ issuesTicketsAtConfirm: "unknown" }, "tickets_issued"],
      [{ ticketsStored: true }, "tickets_issued"],
      [{ payment: null }, "payment_not_refundable"],
      [{ payment: { ...pay, captured: false } }, "payment_not_refundable"],
      [{ payment: { ...pay, verified: false } }, "payment_not_refundable"],
      [{ payment: { ...pay, frozen: true } }, "payment_not_refundable"],
      [{ payment: { ...pay, refundableMinor: 187_499n } }, "payment_not_refundable"],
      [{ payableMinor: null }, "payment_not_refundable"],
      // 75% of 1 paisa is nothing.
      [{ payableMinor: 1n }, "payment_not_refundable"],
      [{ serviceDate: "2030-01-11" }, "activity_started"],
    ];
    for (const [over, reason] of cases) {
      const f = facts({ policy, ...over });
      expect(evaluateCancellation(f, IN_75), reason + JSON.stringify(over, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toMatchObject({ kind: "not_eligible", reason });
    }
    for (const state of ["confirming", "cancelling", "cancelled"]) expect(evaluateCancellation(facts({ policy, booking: { id: "b", state } }), IN_75)).toEqual({ kind: "none" });
    expect(evaluateCancellation(facts({ policy, orderSettling: true }), IN_75).kind).not.toBe("partial");
  });

  it("only the step's own amount must still be refundable", () => {
    const payment = { id: "x", captured: true, verified: true, refundableMinor: 187_500n, frozen: false };
    expect(evaluateCancellation(facts({ policy, payment }), IN_75)).toMatchObject({ kind: "partial", refundMinor: "187500" });
  });

  it("a Desk item: the client asks our team, staff get the step", () => {
    const desk = facts({ policy, rail: "assisted", fulfilmentOrigin: "staff_desk" });
    expect(evaluateCancellation(desk, IN_75)).toEqual({ kind: "not_eligible", reason: "not_supported", exceptionAllowed: true });
    expect(evaluateCancellation(desk, IN_75, "staff")).toMatchObject({ kind: "partial", percent: 75, refundMinor: "187500" });
  });

  it("a Desk client's own ask fixes the refund for staff: the step it was asked in, or all of it when it was still free", () => {
    const IN_50 = at("2030-01-13T06:00:00.000Z");
    const AFTER = at("2030-01-14T12:00:00.000Z");
    const desk = (clientAskedAt: string, over: Partial<CancellationFacts> = {}) => facts({ policy, rail: "assisted", fulfilmentOrigin: "staff_desk", clientAskedAt, ...over });
    const cases: Array<[string, Date, unknown]> = [
      ["2030-01-11T12:00:00.000Z", IN_50, { kind: "partial", percent: 75, untilUtc: "2030-01-12T06:00:00.000Z" }],
      ["2030-01-11T12:00:00.000Z", AFTER, { kind: "partial", percent: 75 }],
      ["2030-01-13T00:00:00.000Z", AFTER, { kind: "partial", percent: 50 }],
      // Asked in the free window, up to its last millisecond: the full refund by hand, also after the last step.
      ["2030-01-10T00:00:00.000Z", IN_50, { kind: "partial", percent: 100, refundMinor: "250000", untilUtc: "2030-01-11T06:00:00.000Z" }],
      ["2030-01-11T05:59:59.999Z", IN_50, { kind: "partial", percent: 100 }],
      ["2030-01-10T00:00:00.000Z", AFTER, { kind: "partial", percent: 100 }],
      // On the deadline itself it is too late for that: the step open then counts.
      ["2030-01-11T06:00:00.000Z", IN_50, { kind: "partial", percent: 75 }],
      // Asked after the last step: nothing.
      ["2030-01-14T06:00:00.000Z", AFTER, { kind: "not_eligible", reason: "past_deadline" }],
    ];
    for (const [askedAt, now, expected] of cases) expect(evaluateCancellation(desk(askedAt), now, "staff"), `${askedAt} ${now.toISOString()}`).toMatchObject(expected as object);
    // Still inside the free window: the full refund, as always.
    expect(evaluateCancellation(desk("2030-01-10T00:00:00.000Z"), at("2030-01-11T00:00:00.000Z"), "staff")).toMatchObject({ kind: "eligible" });
    // The other guards still look at now, and nobody else gets an older step.
    expect(evaluateCancellation(desk("2030-01-11T12:00:00.000Z"), at("2030-01-15T06:00:00.000Z"), "staff")).toMatchObject({ reason: "activity_started" });
    expect(evaluateCancellation(desk("2030-01-11T12:00:00.000Z"), IN_50)).toMatchObject({ kind: "not_eligible", reason: "not_supported" });
    expect(evaluateCancellation(facts({ policy, clientAskedAt: "2030-01-11T12:00:00.000Z" }), IN_50, "staff")).toMatchObject({ kind: "partial", percent: 50 });
  });

  it("asked while it was free, handled late: works without any steps, and every other guard still holds", () => {
    const LATE = at("2030-01-13T06:00:00.000Z");
    const noSteps = { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z", nonRefundableAfterConfirm: false };
    const f = (over: Partial<CancellationFacts> = {}) => facts({ policy: noSteps, rail: "assisted", fulfilmentOrigin: "staff_desk", clientAskedAt: "2030-01-10T00:00:00.000Z", ...over });
    expect(evaluateCancellation(f(), LATE, "staff")).toMatchObject({ kind: "partial", percent: 100, refundMinor: "250000" });
    expect(evaluateCancellation(f({ clientAskedAt: undefined }), LATE, "staff")).toMatchObject({ reason: "past_deadline" });
    expect(evaluateCancellation(f(), at("2030-01-15T06:00:00.000Z"), "staff")).toMatchObject({ reason: "activity_started" });
    expect(evaluateCancellation(f({ ticketsStored: true }), LATE, "staff")).toMatchObject({ reason: "tickets_issued" });
    expect(evaluateCancellation(f({ policy: { ...noSteps, nonRefundableAfterConfirm: true } }), LATE, "staff")).toMatchObject({ reason: "non_refundable" });
    // Never a lower amount in silence: all of it must still be refundable.
    const payment = { id: "x", captured: true, verified: true, refundableMinor: 249_999n, frozen: false };
    expect(evaluateCancellation(f({ payment }), LATE, "staff")).toMatchObject({ reason: "payment_not_refundable", exceptionAllowed: true });
    expect(evaluateCancellation(f({ payment: { ...payment, frozen: true } }), LATE, "staff")).toMatchObject({ reason: "payment_not_refundable", exceptionAllowed: false });
    // The client, and a website booking, get nothing from it.
    expect(evaluateCancellation(f(), LATE)).toMatchObject({ kind: "not_eligible", reason: "past_deadline" });
    expect(evaluateCancellation(facts({ policy: noSteps, clientAskedAt: "2030-01-10T00:00:00.000Z" }), LATE, "staff")).toMatchObject({ reason: "past_deadline" });
  });
});
