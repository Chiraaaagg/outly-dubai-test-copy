import { describe, expect, it, vi } from "vitest";
import type { CancellationFacts } from "../cancellation.service";

/**
 * How the existing readers treat an order sold on the staff Desk (doc 31
 * §2.7, §2.23): `rail = assisted`, but paid by card and booked by the engine
 * through a payment saga. Pure: the database module throws if touched. The
 * request flow, the queues, analytics and phone linking run against the
 * disposable database in src/server/__tests__/b5/desk-order-readers.test.ts.
 */

vi.mock("../../lib/db", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("no database in this suite"); } }),
  TX_OPTIONS: {},
}));

const { evaluateCancellation, STAFF_CANCELLATION_REFUSAL_TEXT, staffCancellationRefusal } = await import("../cancellation.service");
const { projectCustomerStatus } = await import("../order-status.service");
const { originLabel } = await import("../ops-queue.service");
type Snapshot = import("../order-status.service").StatusSnapshot;
type Item = import("../order-status.service").StatusItemSnapshot;

const NOW = new Date("2030-01-10T08:00:00.000Z");
const T0 = new Date("2030-01-10T07:00:00.000Z");
const ITEM = "01890000-0000-7000-8000-0000000000a1";

function facts(over: Partial<CancellationFacts> = {}): CancellationFacts {
  return {
    orderItemId: ITEM,
    rail: "assisted",
    fulfilmentOrigin: "staff_desk",
    serviceDate: "2030-01-15",
    startMinutes: 600,
    booking: { id: "01890000-0000-7000-8000-0000000000b1", state: "confirmed", bookingKind: "live_book" },
    policy: { freeCancellationUntilUtc: "2030-01-14T06:00:00.000Z", nonRefundableAfterConfirm: false },
    issuesTicketsAtConfirm: "no",
    ticketsStored: false,
    currency: "AED",
    payableMinor: 45_000n,
    payment: { id: "01890000-0000-7000-8000-0000000000c1", captured: true, verified: true, refundableMinor: 45_000n, frozen: false },
    orderPaid: true,
    ...over,
  };
}

describe("evaluateCancellation: a Desk booking", () => {
  it("staff may cancel inside the stored policy, for the amount the client paid", () => {
    expect(evaluateCancellation(facts(), NOW, "staff")).toEqual({ kind: "eligible", refundMinor: "45000", currency: "AED", untilUtc: "2030-01-14T06:00:00.000Z" });
  });

  it("the client may cancel it online while it is free, on the same terms; that is also the default", () => {
    expect(evaluateCancellation(facts(), NOW, "customer")).toEqual(evaluateCancellation(facts(), NOW, "staff"));
    expect(evaluateCancellation(facts(), NOW)).toEqual(evaluateCancellation(facts(), NOW, "customer"));
    // The deadline itself is too late. In a refund step the client asks our team, and staff get that step.
    const until = new Date("2030-01-14T06:00:00.000Z");
    expect(evaluateCancellation(facts(), until)).toEqual({ kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true });
    const refundSteps = { v: 1 as const, basis: "slot_start" as const, startUtc: "2030-01-15T06:00:00.000Z", steps: [{ percent: 75, moreThanHours: 12, untilUtc: "2030-01-14T18:00:00.000Z" }] };
    const stepped = facts({ policy: { freeCancellationUntilUtc: until.toISOString(), nonRefundableAfterConfirm: false, refundSteps } });
    expect(evaluateCancellation(stepped, NOW)).toMatchObject({ kind: "eligible" });
    expect(evaluateCancellation(stepped, until)).toEqual({ kind: "not_eligible", reason: "not_supported", exceptionAllowed: true });
    expect(evaluateCancellation(stepped, until, "staff")).toMatchObject({ kind: "partial", percent: 75 });
  });

  it("every other guard holds for the client: tickets, and a payment that cannot be refunded", () => {
    const payment = facts().payment!;
    const cases: Array<[Partial<CancellationFacts>, string]> = [
      [{ booking: { id: "b", state: "confirmed", bookingKind: "ticket_only" } }, "tickets_issued"],
      [{ issuesTicketsAtConfirm: "yes" }, "tickets_issued"],
      [{ ticketsStored: true }, "tickets_issued"],
      [{ payment: { ...payment, captured: false } }, "payment_not_refundable"],
      [{ payment: { ...payment, verified: false } }, "payment_not_refundable"],
      [{ payment: { ...payment, frozen: true } }, "payment_not_refundable"],
      [{ payment: { ...payment, refundableMinor: 44_999n } }, "payment_not_refundable"],
    ];
    for (const [over, reason] of cases) expect(evaluateCancellation(facts(over), NOW, "customer"), JSON.stringify(Object.keys(over))).toMatchObject({ kind: "not_eligible", reason });
  });

  it("refuses staff outside the policy and for any ticket, with the Desk's own words", () => {
    const outside = "Outside free cancellation. Send to a manager.";
    const tickets = "Tickets cannot be cancelled.";
    const cases: Array<[Partial<CancellationFacts>, string]> = [
      [{ policy: { freeCancellationUntilUtc: "2030-01-10T07:59:59.000Z", nonRefundableAfterConfirm: false } }, outside],
      [{ policy: { freeCancellationUntilUtc: "2030-01-14T06:00:00.000Z", nonRefundableAfterConfirm: true } }, outside],
      [{ policy: null }, outside],
      [{ booking: { id: "b", state: "cancel_refused" } }, outside],
      [{ booking: { id: "b", state: "confirmed", bookingKind: "ticket_only" } }, tickets],
      [{ issuesTicketsAtConfirm: "yes" }, tickets],
      [{ issuesTicketsAtConfirm: "unknown" }, tickets],
      [{ ticketsStored: true }, tickets],
      [{ serviceDate: "2030-01-09" }, "The activity has already started."],
      [{ payment: null }, "This payment cannot be refunded here. Send to a manager."],
      [{ booking: { id: "b", state: "confirming" } }, "This booking is not confirmed, so there is nothing to cancel."],
      [{ booking: null }, "This booking is not confirmed, so there is nothing to cancel."],
    ];
    for (const [over, text] of cases) {
      const refusal = staffCancellationRefusal(evaluateCancellation(facts(over), NOW, "staff"));
      expect(refusal && STAFF_CANCELLATION_REFUSAL_TEXT[refusal], Object.keys(over).join()).toBe(text);
    }
  });

  it("asking as staff opens nothing for a converted lead, and changes nothing for a website order", () => {
    const lead = facts({ fulfilmentOrigin: "assisted_conversion" });
    expect(evaluateCancellation(lead, NOW, "staff")).toEqual({ kind: "not_eligible", reason: "not_supported", exceptionAllowed: true });
    expect(evaluateCancellation(lead, NOW)).toEqual(evaluateCancellation(lead, NOW, "staff"));
    const website = facts({ rail: "self_serve", fulfilmentOrigin: "instant_checkout" });
    expect(evaluateCancellation(website, NOW)).toMatchObject({ kind: "eligible" });
    expect(evaluateCancellation(website, NOW)).toEqual(evaluateCancellation(website, NOW, "staff"));
  });
});

/* ------------------------------------------------------------ status page */

const confirmedBooking = { state: "confirmed", startMinutes: 600, confirmedAt: T0, cancelledAt: null, updatedAt: T0 };
const pdf = { id: "01890000-0000-7000-8000-0000000000d1", kind: "tickets_pdf" as const, version: 1, status: "valid" as const, contentType: "application/pdf", byteSize: 2048, createdAt: T0.toISOString() };

function snap(sagaState: string | null, over: { item?: Partial<Item>; order?: Partial<Snapshot["order"]>; captured?: bigint; refunded?: bigint; authorized?: boolean } = {}): Snapshot {
  const captured = over.captured ?? 0n;
  return {
    order: { reference: "OUT-10000018", status: "pending_payment", rail: "assisted", currency: "AED", totalMinor: 45_000n, placedAt: T0, updatedAt: T0, paidAt: null, ...over.order },
    saga: sagaState ? { orderItemId: ITEM, state: sagaState, deadlineAt: null, attentionRequiredAt: null, updatedAt: T0 } : null,
    payment: { status: captured > 0n ? "captured" : "authorized", capturedMinor: captured, refundedMinor: over.refunded ?? 0n, authorizedAt: over.authorized === false ? null : T0, capturedAt: captured > 0n ? T0 : null },
    items: [
      {
        id: ITEM,
        title: "Desert safari (synthetic)",
        serviceDate: "2030-01-15",
        timeslot: null,
        pax: { adult: 2 },
        status: "pending",
        booking: null,
        tickets: { fulfilment: "not_applicable", documents: [] },
        refunds: [],
        remedies: [],
        request: null,
        cancellation: null,
        desk: true,
        ...over.item,
      },
    ],
    canDownload: true,
  };
}

const TEAM_TEXTS = ["Payment received by our team", "Arranged by our team", "Sent to you by our team", "Pay with the payment link our team sent you"];

describe("projectCustomerStatus: a Desk order", () => {
  it("shows none of the four \"our team\" texts in any payment state", () => {
    const states = ["session_created", "authorized", "captured", "capture_unknown", "reserve_pending", "reserved", "confirm_pending", "release_pending", "released", "refund_pending", "refunded", "failed", "attention", "fulfilled"];
    for (const state of states) {
      for (const captured of [0n, 45_000n]) {
        const text = JSON.stringify(projectCustomerStatus(snap(state, { captured, item: { booking: confirmedBooking } }), NOW));
        for (const t of TEAM_TEXTS) expect(text, `${state} ${captured}`).not.toContain(t);
      }
    }
  });

  it("follows the payment and the booking like a website order", () => {
    expect(projectCustomerStatus(snap("session_created", { authorized: false }), NOW)).toMatchObject({ state: "awaiting_payment", steps: { payment: { status: "in_progress", label: "Waiting for Stripe to confirm" } } });
    expect(projectCustomerStatus(snap("reserved", { item: { booking: { ...confirmedBooking, state: "awaiting_payment", confirmedAt: null } } }), NOW)).toMatchObject({
      state: "booking_processing",
      steps: { booking: { status: "in_progress", label: "Confirming with the operator" } },
    });
    expect(projectCustomerStatus(snap("fulfilled", { captured: 45_000n, order: { status: "confirmed" }, item: { status: "confirmed", booking: confirmedBooking, tickets: { fulfilment: "issued", documents: [pdf] } } }), NOW)).toMatchObject({
      state: "confirmed",
      steps: { payment: { label: "Payment received" }, booking: { label: "Booked with the operator" }, tickets: { status: "done", label: "Tickets ready" } },
    });
  });

  it("a client who asked our team keeps the free cancel, and reads that we have the question; every other open request shows as before", () => {
    const ask = { kind: "exception" as const, status: "exception_open" as const, createdAt: T0, updatedAt: T0, clientAsk: true };
    const page = (item: Partial<Item>, now = NOW) => projectCustomerStatus(snap("fulfilled", { captured: 45_000n, order: { status: "confirmed" }, item: { status: "confirmed", booking: confirmedBooking, cancellation: facts(), ...item } }), now);
    const offer = { kind: "eligible", refundMinor: "45000", currency: "AED", untilUtc: "2030-01-14T06:00:00.000Z" };
    expect(page({}).items[0].cancellation).toEqual(offer);
    const asked = page({ request: ask });
    expect(asked.items[0].cancellation).toEqual({ ...offer, askedAt: T0.toISOString() });
    expect(asked).toMatchObject({ state: "confirmed", headline: page({}).headline, pollAfterMs: page({}).pollAfterMs });

    const waiting = { kind: "requested", requestKind: "exception", status: "exception_open" };
    // Asked by staff or about another booking, or a cancel that is no longer free or possible.
    expect(page({ request: { ...ask, clientAsk: false } }).items[0].cancellation).toMatchObject(waiting);
    expect(page({ request: ask }, new Date("2030-01-14T06:00:00.000Z")).items[0].cancellation).toMatchObject(waiting);
    expect(page({ request: ask, cancellation: facts({ ticketsStored: true }) }).items[0].cancellation).toMatchObject(waiting);
    expect(page({ request: { ...ask, kind: "supported", status: "cancelling", clientAsk: false } }).items[0].cancellation).toMatchObject({ kind: "requested", requestKind: "supported" });
  });

  it("a question that has ended gives the free cancel back; after the free time its closing words show", () => {
    // `declined` and `handled_offline` reach the page as the same closed status.
    const closed = { kind: "exception" as const, status: "exception_closed" as const, createdAt: T0, updatedAt: T0, clientAsk: false };
    const page = (over: Partial<Item>, now = NOW) =>
      projectCustomerStatus(snap("fulfilled", { captured: 45_000n, order: { status: "confirmed" }, item: { status: "confirmed", booking: confirmedBooking, cancellation: facts(), request: closed, ...over } }), now).items[0]!.cancellation;
    expect(page({})).toEqual({ kind: "eligible", refundMinor: "45000", currency: "AED", untilUtc: "2030-01-14T06:00:00.000Z" });
    const ended = { kind: "requested", requestKind: "exception", status: "exception_closed" };
    expect(page({}, new Date("2030-01-14T06:00:00.000Z"))).toMatchObject(ended);
    expect(page({ cancellation: facts({ ticketsStored: true }) })).toMatchObject(ended);
    // A website client in a refund step gets that step back; a Desk client has no such offer.
    const step = new Date("2030-01-14T06:00:00.000Z");
    const refundSteps = { v: 1 as const, basis: "slot_start" as const, startUtc: "2030-01-15T06:00:00.000Z", steps: [{ percent: 75, moreThanHours: 12, untilUtc: "2030-01-14T18:00:00.000Z" }] };
    const policy = { freeCancellationUntilUtc: step.toISOString(), nonRefundableAfterConfirm: false, refundSteps };
    const website = { desk: false, instant: true, cancellation: facts({ rail: "self_serve", fulfilmentOrigin: "instant_checkout", policy }) };
    expect(page(website, step)).toEqual({ kind: "partial", percent: 75, refundMinor: "33750", currency: "AED", untilUtc: "2030-01-14T18:00:00.000Z" });
    expect(page({ ...website, request: { ...closed, status: "exception_open", clientAsk: true } }, step)).toMatchObject({ kind: "requested", status: "exception_open" });
    expect(page(website, new Date("2030-01-14T18:00:00.000Z"))).toMatchObject(ended);
    expect(page({ cancellation: facts({ policy }) }, step)).toMatchObject(ended);
    // A cancellation the operator refused is not a question.
    expect(page({ request: { ...closed, kind: "supported", status: "refused" } })).toMatchObject({ kind: "requested", requestKind: "supported", status: "refused" });
  });

  it("several items: each has its own deadline and its own offer", () => {
    const s = snap("fulfilled", { captured: 45_000n, order: { status: "confirmed" }, item: { status: "confirmed", booking: confirmedBooking, cancellation: facts() } });
    const over = facts({ policy: { freeCancellationUntilUtc: "2030-01-10T07:59:59.000Z", nonRefundableAfterConfirm: false } });
    s.items.push({ ...s.items[0]!, id: "01890000-0000-7000-8000-0000000000a2", cancellation: over });
    expect(projectCustomerStatus(s, NOW).items.map((i) => i.cancellation)).toMatchObject([{ kind: "eligible" }, { kind: "not_eligible", reason: "past_deadline", exceptionAllowed: true }]);
  });

  it("an order closed by an administrator reads as cancelled, and never says the card is held or all is settled when it is not", () => {
    const unpaid = projectCustomerStatus(snap("attention", { order: { status: "cancelled" } }), NOW);
    expect(unpaid).toMatchObject({ state: "cancelled", headline: "Your booking is cancelled.", pollAfterMs: null, steps: { payment: { status: "not_applicable", label: "Closed" } } });
    expect(JSON.stringify(unpaid)).not.toContain("held on your card");

    const paid = projectCustomerStatus(snap("attention", { captured: 45_000n, order: { status: "cancelled" } }), NOW);
    expect(paid.state).toBe("cancelled");
    expect(paid.nextStep).toContain("question about your payment");
    expect(paid.nextStep).not.toContain("Nothing more is owed");

    expect(projectCustomerStatus(snap("attention", { captured: 45_000n, refunded: 45_000n, order: { status: "refunded" } }), NOW).state).toBe("refunded");
    // Still open: our team is on it.
    expect(projectCustomerStatus(snap("attention", { captured: 45_000n }), NOW).state).toBe("needs_attention");
  });

  it("a converted lead and a website order read as before", () => {
    const lead = projectCustomerStatus(snap(null, { captured: 45_000n, order: { status: "paid", paidAt: T0 }, item: { desk: false } }), NOW);
    expect(lead).toMatchObject({ state: "paid_confirmed_by_team", steps: { payment: { label: "Payment received by our team" }, booking: { label: "Arranged by our team" }, tickets: { label: "Sent to you by our team" } } });
    // The closed-order rule is the Desk's alone.
    const website = snap("attention", { captured: 45_000n, order: { status: "cancelled", rail: "self_serve" }, item: { desk: false, instant: true } });
    expect(projectCustomerStatus(website, NOW).state).toBe("needs_attention");
  });
});

describe("ops queue: how an item was sold", () => {
  it("names each origin, and falls back to the code", () => {
    expect(originLabel("staff_desk")).toBe("Sold on the Desk");
    expect(originLabel("instant_checkout")).toBe("Sold on the website");
    expect(originLabel("assisted_conversion")).toBe("Arranged by our team");
    expect(originLabel("something_new")).toBe("something new");
  });
});
