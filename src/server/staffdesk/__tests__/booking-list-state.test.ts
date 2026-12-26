import { describe, expect, it } from "vitest";
import type { BookingStateFilter } from "../after-sale-contracts";
import { groupOf, needsPerson, pickupTimeMissing, pickupTimeMissingWhere, stateOf, stateWhere, type StateFacts } from "../booking-list-state";
import { saleLabel } from "../desk-labels";
import { orderFactsOf, type DeskOrderRow } from "../desk-status.service";

/** The pill, the filter and the Desk's own label must tell the same story about the same rows. */

const TODAY = "2026-12-25";
const AT = new Date("2026-12-24T10:00:00Z");
const dayOf = (key: string) => new Date(`${key}T00:00:00Z`);

type Booking = StateFacts["supplierBookings"][number];
type Request = StateFacts["cancellationRequests"][number];
const DOCS: Booking["documents"] = [{ kind: "voucher_pdf", status: "valid", validatedAt: AT }];
/** With the columns the select filters on, so the test can filter on them too. */
const CONFIRMED_EVENT = { id: "e", kind: "state_change", toState: "confirmed" } as unknown as Booking["events"][number];
const OPEN_CHANGE = { id: "c", status: "open" };
const booking = (state: Booking["state"], confirmedBefore = state === "confirmed", more: Partial<Booking> = {}): Booking => ({
  state,
  attentionRequiredAt: null,
  pickupTimeMinutes: null,
  events: confirmedBefore ? [CONFIRMED_EVENT] : [],
  documents: [],
  ...more,
});
const request = (kind: string, status: string, more: Partial<Request> = {}): Request => ({ kind, status, requestedVia: "customer", reasonCode: null, closedAt: null, attentionRequiredAt: null, ...more });

interface Mix extends Partial<Omit<StateFacts, "order">> {
  orderStatus?: StateFacts["order"]["status"];
  saga?: string | null;
  sagaFlag?: boolean;
  captured?: bigint | null;
}
function facts({ orderStatus = "confirmed", saga = "fulfilled", sagaFlag = false, captured = 100n, ...item }: Mix = {}): StateFacts {
  return {
    status: "confirmed",
    serviceDate: dayOf("2026-12-30"),
    fulfilmentOrigin: "staff_desk",
    pickupHotelNameSnapshot: null,
    supplierBookings: [],
    cancellationRequests: [],
    changeRequests: [],
    refunds: [],
    ...item,
    order: { status: orderStatus, paymentSaga: saga === null ? null : { state: saga, attentionRequiredAt: sagaFlag ? AT : null, payment: captured === null ? null : { capturedMinor: captured } } },
  };
}

/* The few Prisma filter words these rules use, as the database reads them. */
const LISTS = new Set(["some", "none"]);
function matches(row: unknown, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (key === "AND") return [want].flat().every((w) => matches(row, w as Record<string, unknown>));
    if (key === "OR") return (want as Record<string, unknown>[]).some((w) => matches(row, w));
    if (key === "NOT") return !matches(row, want as Record<string, unknown>);
    if (row === null || typeof row !== "object" || !(key in row)) throw new Error(`not loaded: ${key}`);
    return fits((row as Record<string, unknown>)[key], want);
  });
}
function fits(value: unknown, want: unknown): boolean {
  if (want === null || typeof want !== "object") return value === want;
  const w = want as Record<string, unknown>;
  const keys = Object.keys(w);
  if (Array.isArray(value)) {
    if (!keys.every((k) => LISTS.has(k))) throw new Error(`list filter: ${keys}`);
    return (!w.some || value.some((v) => matches(v, w.some as Record<string, unknown>))) && (!w.none || !value.some((v) => matches(v, w.none as Record<string, unknown>)));
  }
  if (keys.length === 1 && keys[0] === "is") return value !== null && matches(value, w.is as Record<string, unknown>);
  const scalar = value === null || typeof value !== "object" || value instanceof Date;
  if (!scalar) return matches(value, w);
  return Object.entries(w).every(([op, x]) => {
    if (op === "not") return x === null ? value !== null : value !== null && value !== x;
    if (value === null) return false;
    if (op === "in") return (x as unknown[]).includes(value);
    if (op === "notIn") return !(x as unknown[]).includes(value);
    if (op === "lt") return (value as Date) < (x as Date);
    if (op === "gt") return Number(value) > Number(x);
    throw new Error(`operator: ${op}`);
  });
}

const FILTERS: BookingStateFilter[] = ["booked", "waiting", "failed", "done", "cancelled", "person"];
const ORDER = ["pending_payment", "payment_failed", "paid", "supplier_pending", "confirmed", "partially_confirmed", "cancelled", "refunded", "completed"] as const;
const ITEM = ["pending", "confirmed", "rejected", "cancelled", "completed"] as const;
const SAGA = [null, "session_created", "authorized", "reserve_pending", "reserved", "captured", "capture_unknown", "confirm_pending", "fulfilled", "release_pending", "released", "refund_pending", "refunded", "failed", "attention"];
const STATES: Booking["state"][] = [
  "queued", "reserving", "reserved", "confirming", "awaiting_external", "confirmed", "outcome_unknown", "not_created", "rejected", "expired",
  "cancelling", "cancelled", "cancel_refused", "manual_review", "awaiting_payment", "not_found_unresolved", "cancel_unverified",
];
const BOOKINGS: Booking[][] = [
  [],
  ...STATES.map((s) => [booking(s)]),
  ...(["cancelling", "cancelled", "cancel_refused", "outcome_unknown", "cancel_unverified"] as const).map((s) => [booking(s, true)]),
  [booking("confirmed"), booking("expired")],
  [booking("rejected"), booking("cancelled", true)],
  [booking("awaiting_external", false, { attentionRequiredAt: AT })],
  [booking("confirmed", true, { pickupTimeMinutes: 540 })],
];
const REQUESTS: Request[][] = [
  [],
  [request("supported", "requested")],
  [request("supported", "cancel_unverified", { attentionRequiredAt: AT })],
  [request("supported", "refund_failed")],
  [request("supported", "refused", { closedAt: AT })],
  [request("supported", "refused", { closedAt: AT, reasonCode: "cancelled_no_refund" })],
  [request("exception", "exception_open")],
  [request("exception", "exception_open", { requestedVia: "staff" })],
];
const REFUNDS = [[], [{ status: "failed" }], [{ status: "failed" }, { status: "succeeded" }], [{ status: "requested" }]];

describe("state of a booking", () => {
  it("the filter finds exactly the rows whose pill says so, for every mix of facts", () => {
    const where = new Map(FILTERS.map((f) => [f, stateWhere(f, TODAY) as Record<string, unknown>]));
    const noPickup = pickupTimeMissingWhere(TODAY) as Record<string, unknown>;
    const wrong: unknown[] = [];
    const seen = new Set<string>();
    let n = 0;
    for (const orderStatus of ORDER)
      for (const status of ITEM)
        for (const saga of SAGA)
          for (const supplierBookings of BOOKINGS)
            for (const cancellationRequests of REQUESTS) {
              n += 1;
              const f = facts({
                orderStatus,
                status,
                saga,
                supplierBookings,
                cancellationRequests,
                // The rest turns at its own pace, so each value meets each of the above.
                captured: [null, 0n, 100n][n % 3],
                sagaFlag: n % 11 === 0,
                serviceDate: dayOf(["2026-12-24", TODAY, "2026-12-26"][Math.floor(n / 3) % 3]!),
                fulfilmentOrigin: ["staff_desk", "instant_checkout", "assisted_conversion"][Math.floor(n / 5) % 3]!,
                changeRequests: n % 4 === 0 ? [OPEN_CHANGE] : [],
                refunds: REFUNDS[Math.floor(n / 13) % 4]!,
                pickupHotelNameSnapshot: n % 2 ? "Test Hotel" : null,
              });
              const group = groupOf(f, TODAY);
              seen.add(group);
              for (const [filter, w] of where) if (matches(f, w) !== (filter === "person" ? needsPerson(f) : group === filter)) wrong.push({ filter, group, f });
              if (matches(f, noPickup) !== pickupTimeMissing(f, TODAY)) wrong.push({ filter: "nopickup", group, f });
            }
    expect(wrong.slice(0, 1)).toEqual([]);
    expect([...seen].sort()).toEqual(["booked", "cancelled", "done", "failed", "waiting"]);
    expect(n).toBeGreaterThan(100_000);
  }, 60_000);

  const ready = { documents: DOCS };
  /** One Desk row as both screens read it. */
  const asked = request("exception", "exception_open");
  const waiting = request("supported", "cancelling");
  it.each<[string, Mix, string, string]>([
    ["payment page open", { orderStatus: "pending_payment", status: "pending", saga: "session_created", captured: 0n }, "Payment time ended", "Waiting for payment"],
    ["card approved", { orderStatus: "pending_payment", status: "pending", saga: "authorized", captured: 0n }, "Card approved, not charged yet", "Card approved, not charged yet"],
    ["charged", { orderStatus: "paid", status: "pending", saga: "captured", supplierBookings: [booking("confirming")] }, "Payment received", "Paid, being confirmed"],
    ["waits for the operator", { orderStatus: "paid", status: "pending", saga: "confirm_pending", supplierBookings: [booking("awaiting_external")] }, "Waiting for the operator", "Paid, being confirmed"],
    ["booked, no ticket", { supplierBookings: [booking("confirmed")] }, "Booked, ticket pending", "Confirmed, ticket coming"],
    ["booked", { supplierBookings: [booking("confirmed", true, ready)] }, "Ticket ready", "Confirmed"],
    ["the client asks to cancel", { supplierBookings: [booking("confirmed", true, ready)], cancellationRequests: [asked] }, "Client asked to cancel", "Cancellation asked"],
    ["TravelDesk has to answer", { supplierBookings: [booking("cancelling", true)], cancellationRequests: [waiting] }, "Cancellation waiting", "Cancellation asked"],
    ["the answer is not known", { supplierBookings: [booking("outcome_unknown", true)], cancellationRequests: [waiting] }, "Cancellation waiting", "Cancellation asked"],
    ["cancellation refused", { supplierBookings: [booking("cancel_refused", true, ready)] }, "Cancellation refused, booking stands", "Confirmed"],
    ["a hold not taken back", { orderStatus: "paid", supplierBookings: [booking("cancel_refused", false)] }, "Outcome unknown", "Outcome unknown"],
    ["unknown outcome", { orderStatus: "paid", saga: "confirm_pending", supplierBookings: [booking("outcome_unknown", false)] }, "Outcome unknown", "Outcome unknown"],
    ["unknown, money already back", { orderStatus: "refunded", saga: "refunded", supplierBookings: [booking("outcome_unknown", false)] }, "Outcome unknown", "Outcome unknown"],
    ["cancelled, refund started", { supplierBookings: [booking("cancelled", true)], refunds: [{ status: "requested" }] }, "Cancelled, refund started", "Cancelled, refund on its way"],
    ["cancelled, no refund", { supplierBookings: [booking("cancelled", true)] }, "Cancelled, no refund yet", "Cancelled, no refund yet"],
    ["cancelled, nothing returned", { supplierBookings: [booking("cancelled", true)], cancellationRequests: [request("supported", "refused", { closedAt: AT, reasonCode: "cancelled_no_refund" })] }, "Cancelled, no refund", "Cancelled, no refund"],
    ["cancelled and refunded", { orderStatus: "refunded", supplierBookings: [booking("cancelled", true)] }, "Cancelled, refunded", "Cancelled"],
    ["not supplied, refund started", { orderStatus: "paid", saga: "refund_pending", supplierBookings: [booking("rejected")], refunds: [{ status: "requested" }] }, "Not booked, refund started", "Not booked, refund on its way"],
    ["not supplied, refunded", { orderStatus: "refunded", status: "rejected", saga: "refunded", supplierBookings: [booking("rejected")] }, "Not booked, refunded", "Not booked, refunded"],
    ["not supplied, not charged", { orderStatus: "payment_failed", saga: "released", captured: 0n, supplierBookings: [booking("rejected")] }, "Not booked, card not charged", "Not booked, card not charged"],
    ["payment stopped", { orderStatus: "paid", saga: "attention" }, "Payment stopped", "Payment stopped"],
    ["charge not known", { orderStatus: "pending_payment", saga: "capture_unknown", captured: 0n }, "Outcome unknown", "Outcome unknown"],
    ["closed by hand", { orderStatus: "cancelled", status: "cancelled", saga: "attention" }, "Closed, not booked", "Cancelled"],
    ["payment failed", { orderStatus: "payment_failed", saga: "failed", captured: 0n }, "Closed, not booked", "Payment failed"],
  ])("agrees with the Desk: %s", (_name, mix, desk, list) => {
    const f = facts(mix);
    const row = {
      id: "o", reference: "OUT-1", status: f.order.status, placedAt: AT, currency: "AED", sourceInquiryId: null, quote: null, staffAuthorisations: [], remedies: [],
      paymentSaga: f.order.paymentSaga && {
        id: "s", state: f.order.paymentSaga.state, deadlineAt: null, attentionRequiredAt: null,
        payment: { quoteId: null, amountMinor: 100n, capturedMinor: f.order.paymentSaga.payment?.capturedMinor ?? 0n, refundedMinor: 0n, authorizedAt: null, capturedAt: null, paymentLinkUrl: null, refunds: f.refunds.map((r) => ({ ...r, amountMinor: 100n })) },
      },
      items: [
        {
          titleSnapshot: "Test Tour", chargedAmountMinor: 100n, discountAllocMinor: 0n, taxAllocMinor: 0n,
          cancellationRequests: f.cancellationRequests.map((r) => ({ ...r, eligibility: {}, createdAt: AT })),
          supplierBookings: f.supplierBookings.slice(0, 1).map((b) => ({ ...b, confirmedAt: AT, events: b.events.map(() => ({ at: AT })) })),
        },
      ],
    } as unknown as DeskOrderRow;
    expect(saleLabel(orderFactsOf(row), { openedAt: null, chatOpenedAt: null, emailedAt: null }, AT.getTime() + 60_000).text).toBe(desk);
    expect(stateOf(f, TODAY).text).toBe(list);
  });

  it("reads a manual booking from its order", () => {
    const manual = (orderStatus: Mix["orderStatus"], more: Mix = {}) => stateOf(facts({ fulfilmentOrigin: "assisted_conversion", saga: null, status: "pending", orderStatus, ...more }), TODAY).text;
    expect(manual("pending_payment")).toBe("Waiting for payment");
    expect(manual("paid")).toBe("Confirmed");
    expect(manual("paid", { serviceDate: dayOf("2026-12-24") })).toBe("Done");
    expect(manual("refunded")).toBe("Cancelled");
    expect(stateOf(facts({ fulfilmentOrigin: "instant_checkout", saga: "captured", orderStatus: "paid" }), TODAY).text).toBe("Paid, being confirmed");
  });

  it("is done the day after, unless somebody still waits for an answer", () => {
    const at = (serviceDate: string, more: Mix = {}) => stateOf(facts({ supplierBookings: [booking("confirmed", true, ready)], serviceDate: dayOf(serviceDate), ...more }), TODAY).text;
    expect(at(TODAY)).toBe("Confirmed");
    expect(at("2026-12-24")).toBe("Done");
    expect(at("2026-12-24", { changeRequests: [OPEN_CHANGE] })).toBe("Change asked");
    expect(at("2026-12-24", { cancellationRequests: [asked] })).toBe("Cancellation asked");
    // A cancellation says more than a change.
    expect(at(TODAY, { changeRequests: [OPEN_CHANGE], cancellationRequests: [asked] })).toBe("Cancellation asked");
  });

  it("asks for a pickup time only for a booking that stands, has a hotel and is not over", () => {
    const missing = (mix: Mix) => pickupTimeMissing(facts({ pickupHotelNameSnapshot: "Test Hotel", supplierBookings: [booking("confirmed")], ...mix }), TODAY);
    expect(missing({})).toBe(true);
    expect(missing({ pickupHotelNameSnapshot: null })).toBe(false);
    expect(missing({ supplierBookings: [booking("confirmed", true, { pickupTimeMinutes: 0 })] })).toBe(false);
    expect(missing({ serviceDate: dayOf("2026-12-24") })).toBe(false);
    expect(missing({ supplierBookings: [booking("reserved")] })).toBe(false);
  });
});
