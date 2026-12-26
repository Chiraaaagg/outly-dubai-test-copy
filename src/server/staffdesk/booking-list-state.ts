import type { OrderStatus, Prisma, SupplierBookingState } from "@prisma/client";
import { BOOKING_STANDS, WAS_CONFIRMED, bookingStands } from "../services/booking-stands";
import { CANCELLED_NO_REFUND_REASON } from "../services/manual-cancellation";
import type { BookingStateFilter } from "./after-sale-contracts";
import type { DeskTone } from "./contracts";
import { CANCEL_WAITING } from "./desk-pay-link.service";
import { ticketReady } from "./desk-status.service";

/**
 * The state of one booked activity in "All bookings" (doc 34 §3.1), for Desk, website and manual orders.
 *
 * Each rule is written twice, side by side: `is` on the loaded row, for the pill, and `where` for the
 * database, for the filter. The first rule that fits decides, so the filter of a group leaves out what an
 * earlier rule takes. booking-list-state.test.ts runs both over every mix of facts and compares them.
 *
 * The meaning follows desk-labels.ts: an unclear answer is never "booked" and never "not booked", a
 * refused cancellation leaves the booking standing, and an approved card is not a payment.
 */

export type BookingGroup = Exclude<BookingStateFilter, "all" | "person">;

export const ORDER_STATE_SELECT = {
  status: true,
  paymentSaga: { select: { state: true, attentionRequiredAt: true, payment: { select: { capturedMinor: true } } } },
} satisfies Prisma.OrderSelect;

export const ITEM_STATE_SELECT = {
  status: true,
  serviceDate: true,
  fulfilmentOrigin: true,
  pickupHotelNameSnapshot: true,
  // Newest first. At most one is live (index sb_one_live_per_order_item).
  supplierBookings: {
    orderBy: { attempt: "desc" },
    select: { state: true, attentionRequiredAt: true, pickupTimeMinutes: true, events: WAS_CONFIRMED, documents: { select: { kind: true, status: true, validatedAt: true } } },
  },
  cancellationRequests: { select: { kind: true, status: true, reasonCode: true, requestedVia: true, closedAt: true, attentionRequiredAt: true } },
  changeRequests: { where: { status: "open" }, select: { id: true } },
  refunds: { select: { status: true } },
} satisfies Prisma.OrderItemSelect;

const STATE_SELECT = { ...ITEM_STATE_SELECT, order: { select: ORDER_STATE_SELECT } } satisfies Prisma.OrderItemSelect;
export type StateFacts = Prisma.OrderItemGetPayload<{ select: typeof STATE_SELECT }>;

/* ------------------------------------------------------------------- rules */

const SOLD: OrderStatus[] = ["confirmed", "partially_confirmed", "completed"];
const PAID: OrderStatus[] = ["paid", "supplier_pending"];
const ENDED: SupplierBookingState[] = ["rejected", "not_created", "expired", "cancelled"];
const UNCLEAR: SupplierBookingState[] = ["outcome_unknown", "not_found_unresolved", "manual_review", "cancel_unverified"];
/** What a booking can read as while TravelDesk has not answered its cancellation. A confirmed one stands. */
const UNANSWERED: SupplierBookingState[] = ["cancelling", "cancel_unverified", "outcome_unknown", "not_found_unresolved"];
const STOPPED = ["attention", "capture_unknown"];
const MONEY_BACK = ["refund_pending", "refunded"];
const NOT_CHARGED = ["release_pending", "released", "failed"];

const has = (all: readonly string[], v: string | null | undefined): boolean => v != null && all.includes(v);
const day = (today: string) => new Date(`${today}T00:00:00Z`);

type Request = StateFacts["cancellationRequests"][number];
const waits = (r: Request) => r.closedAt === null && r.kind === "supported" && has(CANCEL_WAITING, r.status);
const WAITS = { closedAt: null, kind: "supported", status: { in: [...CANCEL_WAITING] } } satisfies Prisma.CancellationRequestWhereInput;
const asked = (r: Request) => waits(r) || (r.closedAt === null && r.kind === "exception" && has(["customer", "guest"], r.requestedVia));
const ASKED = { OR: [WAITS, { closedAt: null, kind: "exception", requestedVia: { in: ["customer", "guest"] } }] } satisfies Prisma.CancellationRequestWhereInput;

const stands = (f: StateFacts) => f.supplierBookings.some(bookingStands);
const STANDS = { supplierBookings: { some: BOOKING_STANDS } } satisfies Prisma.OrderItemWhereInput;

/** Arranged by hand: no supplier booking of ours, so the order says how it stands. */
const recorded = (f: StateFacts) => f.supplierBookings.length === 0 && (has(SOLD, f.order.status) || (f.fulfilmentOrigin === "assisted_conversion" && has(PAID, f.order.status)));
const RECORDED = {
  supplierBookings: { none: {} },
  OR: [{ order: { status: { in: SOLD } } }, { fulfilmentOrigin: "assisted_conversion", order: { status: { in: PAID } } }],
} satisfies Prisma.OrderItemWhereInput;

/** Its day is over, and nobody waits for an answer about it. */
const over = (f: StateFacts, today: string) => (f.serviceDate < day(today) || f.status === "completed" || f.order.status === "completed") && !f.cancellationRequests.some(asked) && f.changeRequests.length === 0;
const OVER = (today: string) =>
  ({
    OR: [{ serviceDate: { lt: day(today) } }, { status: "completed" }, { order: { status: "completed" } }],
    cancellationRequests: { none: ASKED },
    changeRequests: { none: { status: "open" } },
  }) satisfies Prisma.OrderItemWhereInput;

/** The order was ended by hand, or its stopped payment was. */
const closed = (f: StateFacts) => f.status === "cancelled" || f.order.status === "cancelled" || (f.order.status === "refunded" && f.order.paymentSaga?.state === "attention");
const CLOSED = {
  OR: [{ status: "cancelled" }, { order: { status: "cancelled" } }, { order: { status: "refunded", paymentSaga: { is: { state: "attention" } } } }],
} satisfies Prisma.OrderItemWhereInput;

const stopped = (f: StateFacts) => has(STOPPED, f.order.paymentSaga?.state);
const STOPPED_WHERE = { order: { paymentSaga: { is: { state: { in: STOPPED } } } } } satisfies Prisma.OrderItemWhereInput;

/** A booking of ours is being cancelled. Giving back a hold that was never sold is not that. */
const cancelling = (f: StateFacts) =>
  f.supplierBookings.some((b) => (b.state === "cancelling" && has(SOLD, f.order.status)) || (has(UNANSWERED, b.state) && f.cancellationRequests.some(waits)));
const CANCELLING = {
  OR: [
    { supplierBookings: { some: { state: "cancelling" } }, order: { status: { in: SOLD } } },
    { cancellationRequests: { some: WAITS }, supplierBookings: { some: { state: { in: UNANSWERED } } } },
  ],
} satisfies Prisma.OrderItemWhereInput;

/** A refused cancellation of a hold that was never confirmed is as unclear as no answer. */
const unclear = (f: StateFacts) => f.supplierBookings.some((b) => has(UNCLEAR, b.state) || (b.state === "cancel_refused" && !bookingStands(b)));
const UNCLEAR_WHERE = {
  supplierBookings: { some: { OR: [{ state: { in: UNCLEAR } }, { state: "cancel_refused", events: { none: WAS_CONFIRMED.where } }] } },
} satisfies Prisma.OrderItemWhereInput;

/** Attempts were made, and every one ended without a booking. */
const ended = (f: StateFacts) => f.supplierBookings.length > 0 && f.supplierBookings.every((b) => has(ENDED, b.state));
const ENDED_WHERE = { some: {}, none: { state: { notIn: ENDED } } } satisfies Prisma.SupplierBookingListRelationFilter;

interface Rule {
  group: BookingGroup;
  is: (f: StateFacts, today: string) => boolean;
  where: (today: string) => Prisma.OrderItemWhereInput;
}
const RULES: readonly Rule[] = [
  { group: "cancelled", is: closed, where: () => CLOSED },
  { group: "waiting", is: stopped, where: () => STOPPED_WHERE },
  { group: "booked", is: cancelling, where: () => CANCELLING },
  { group: "waiting", is: unclear, where: () => UNCLEAR_WHERE },
  {
    // The money goes back, or went back.
    group: "cancelled",
    is: (f) =>
      f.status === "rejected" ||
      f.order.status === "refunded" ||
      has(MONEY_BACK, f.order.paymentSaga?.state) ||
      (f.order.paymentSaga?.state === "release_pending" && (f.order.paymentSaga.payment?.capturedMinor ?? 0n) > 0n),
    where: () => ({
      OR: [
        { status: "rejected" },
        { order: { status: "refunded" } },
        { order: { paymentSaga: { is: { state: { in: MONEY_BACK } } } } },
        { order: { paymentSaga: { is: { state: "release_pending", payment: { is: { capturedMinor: { gt: 0 } } } } } } },
      ],
    }),
  },
  {
    group: "failed",
    is: (f) => f.order.status === "payment_failed" || has(NOT_CHARGED, f.order.paymentSaga?.state),
    where: () => ({ OR: [{ order: { status: "payment_failed" } }, { order: { paymentSaga: { is: { state: { in: NOT_CHARGED } } } } }] }),
  },
  { group: "done", is: (f, today) => (stands(f) || recorded(f)) && over(f, today), where: (today) => ({ AND: [{ OR: [STANDS, RECORDED] }, OVER(today)] }) },
  { group: "booked", is: (f) => stands(f) || recorded(f), where: () => ({ OR: [STANDS, RECORDED] }) },
  // Nothing is booked. Before the charge nothing was taken; after it the money goes back.
  {
    group: "failed",
    is: (f) => f.order.status === "pending_payment" && ended(f),
    where: () => ({ order: { status: "pending_payment" }, supplierBookings: ENDED_WHERE }),
  },
  { group: "cancelled", is: ended, where: () => ({ supplierBookings: ENDED_WHERE }) },
  { group: "waiting", is: () => true, where: () => ({}) },
];

export const groupOf = (f: StateFacts, today: string): BookingGroup => RULES.find((r) => r.is(f, today))!.group;

function groupWhere(group: BookingGroup, today: string): Prisma.OrderItemWhereInput {
  return {
    OR: RULES.flatMap((r, i) => {
      if (r.group !== group) return [];
      const earlier = RULES.slice(0, i).filter((e) => e.group !== group);
      return [earlier.length ? { AND: [r.where(today), { NOT: { OR: earlier.map((e) => e.where(today)) } }] } : r.where(today)];
    }),
  };
}

/* ---------------------------------------------------------- needs a person */

/** Something is flagged for our team, or can only be settled by a person. An order that was ended by hand is settled. */
export function needsPerson(f: StateFacts): boolean {
  return (
    !closed(f) &&
    (stopped(f) ||
      unclear(f) ||
      Boolean(f.order.paymentSaga?.attentionRequiredAt) ||
      f.supplierBookings.some((b) => b.attentionRequiredAt !== null) ||
      f.cancellationRequests.some((r) => r.closedAt === null && (r.attentionRequiredAt !== null || has(["refund_failed", "exception_open"], r.status))) ||
      (f.refunds.length > 0 && f.refunds.every((r) => r.status === "failed")))
  );
}
const PERSON = {
  AND: [
    { NOT: CLOSED },
    {
      OR: [
        STOPPED_WHERE,
        UNCLEAR_WHERE,
        { order: { paymentSaga: { is: { attentionRequiredAt: { not: null } } } } },
        { supplierBookings: { some: { attentionRequiredAt: { not: null } } } },
        { cancellationRequests: { some: { closedAt: null, OR: [{ attentionRequiredAt: { not: null } }, { status: { in: ["refund_failed", "exception_open"] } }] } } },
        // A failed refund that was not made again.
        { refunds: { some: { status: "failed" }, none: { status: { not: "failed" } } } },
      ],
    },
  ],
} satisfies Prisma.OrderItemWhereInput;

export function stateWhere(state: BookingStateFilter, today: string): Prisma.OrderItemWhereInput {
  if (state === "all") return {};
  return state === "person" ? PERSON : groupWhere(state, today);
}

/* ------------------------------------------------------------- pickup time */

/** Booked with a pickup hotel, and TravelDesk has not named the time. A manual booking has no place for one, so it is never asked for. */
export function pickupTimeMissing(f: StateFacts, today: string): boolean {
  return f.pickupHotelNameSnapshot !== null && groupOf(f, today) === "booked" && f.supplierBookings.some((b) => bookingStands(b) && b.pickupTimeMinutes === null);
}
export const pickupTimeMissingWhere = (today: string): Prisma.OrderItemWhereInput => ({
  AND: [{ pickupHotelNameSnapshot: { not: null } }, { supplierBookings: { some: { AND: [BOOKING_STANDS, { pickupTimeMinutes: null }] } } }, groupWhere("booked", today)],
});

/* ------------------------------------------------------------------- words */

export interface BookingState {
  group: BookingGroup;
  text: string;
  tone: DeskTone;
}

export function stateOf(f: StateFacts, today: string): BookingState {
  const group = groupOf(f, today);
  const [text, tone] = words(f, group);
  return { group, text, tone };
}

function words(f: StateFacts, group: BookingGroup): [string, DeskTone] {
  const saga = f.order.paymentSaga?.state;
  switch (group) {
    case "done":
      return ["Done", "neutral"];
    case "failed":
      return f.order.status === "pending_payment" || has(["release_pending", "released"], saga) ? ["Not booked, card not charged", "neutral"] : ["Payment failed", "neutral"];
    case "waiting":
      if (saga === "attention") return ["Payment stopped", "danger"];
      if (saga === "capture_unknown" || unclear(f)) return ["Outcome unknown", "danger"];
      if (f.order.status !== "pending_payment") return ["Paid, being confirmed", "warning"];
      return saga === undefined || saga === "session_created" ? ["Waiting for payment", "info"] : ["Card approved, not charged yet", "info"];
    case "booked":
      if (cancelling(f) || f.cancellationRequests.some(asked)) return ["Cancellation asked", "warning"];
      if (f.changeRequests.length) return ["Change asked", "warning"];
      return f.supplierBookings.some((b) => bookingStands(b) && !ticketReady(b.documents).ready) ? ["Confirmed, ticket coming", "info"] : ["Confirmed", "success"];
    case "cancelled":
      return cancelledWords(f);
  }
}

function cancelledWords(f: StateFacts): [string, DeskTone] {
  if (closed(f)) return f.order.status === "refunded" ? ["Not booked, refunded", "neutral"] : ["Cancelled", "neutral"];
  const saga = f.order.paymentSaga?.state;
  const booked = f.supplierBookings.length === 0 || f.supplierBookings.some((b) => b.events.length > 0);
  const what = booked ? "Cancelled" : "Not booked";
  const back: [string, DeskTone] = [booked ? "Cancelled" : "Not booked, refunded", "neutral"];
  if (f.order.status === "refunded" || saga === "refunded") return back;
  const request = (status: string) => f.cancellationRequests.some((r) => r.status === status);
  if (has(["refund_pending", "release_pending"], saga) || request("refund_pending") || f.refunds.some((r) => has(["requested", "accepted", "unknown"], r.status))) return [`${what}, refund on its way`, "warning"];
  if (request("refunded") || f.refunds.some((r) => r.status === "succeeded")) return back;
  if (f.cancellationRequests.some((r) => r.status === "refused" && r.reasonCode === CANCELLED_NO_REFUND_REASON)) return ["Cancelled, no refund", "neutral"];
  return [`${what}, no refund yet`, "warning"];
}
