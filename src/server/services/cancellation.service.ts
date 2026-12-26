import "server-only";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { customerActor, requirePermission, SYSTEM_ACTOR, type Actor } from "../lib/actor";
import { audit, auditFieldChanges } from "../lib/audit";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { hmacFor } from "../lib/crypto";
import { env } from "../lib/env";
import { Errors } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { emitEvent } from "../lib/structured-events";
import { lockPayment } from "../payments/ledger";
import { openRefund, REFUND_MISMATCH_ENDS_AFTER_MS, refundableMinor, refundedOutsideOutlyMinor, RefundRefused, refundsFrozen, syncRefundedAtProvider } from "../payments/refunds";
import { paymentGateways, paymentGatewaysWired, type GatewayRegistry } from "../payments/registry";
import { travelDeskExternalRefSchema } from "../suppliers/traveldesk/traveldesk.adapter";
import { TravelDeskBookingAdapter } from "../suppliers/traveldesk/traveldesk.booking-adapter";
import { traveldeskConfigFrom } from "../suppliers/traveldesk/traveldesk.config";
import { isSagaBookedOrigin, type Tristate } from "../suppliers/booking-port";
import { capabilityService } from "./capability.service";
import { itemPayableMinor } from "./order.service";
import { askedInTime, askedInTimeSnapshot, cancelMayHaveLanded, CANCELLED_AFTER_END_REASON, CANCELLED_NO_REFUND_REASON, CLIENT_ASK_DEADLINE_PASSED_REASON, CLIENT_ASK_NEAR_DEADLINE_REASON, handedOverSnapshot, lateReadDue, MANUAL_CANCEL_REASON, MANUAL_CLOSED_REASON, MANUAL_REFUSED_REASON, manualLockSnapshot, maxRefundMinor, NOT_MANUAL_SQL, readManualLock, readReturned, REFUND_MISMATCH_REASON, REFUND_OUTSIDE_REASON, REFUND_WAIT_REASONS, REPLACED_REASON, requestRefundMinor, RETURN_NOT_RECORDED_REASON, returnedSnapshot, SHORT_REFUND_REASON, withoutLateReads, type RefundWaitReason } from "./manual-cancellation";
import { bookingAccountId, supplierBookingService, type HandCancelCheck, type HandCancelDeps } from "./supplier-booking.service";
import { currentRefundStep, partialRefundMinor, readRefundSteps, type RefundStep, type RefundSteps } from "@/lib/refund-steps";
import type { CancellationIneligibleReason, CancellationRequestStatus, CancellationView } from "@/lib/customer-status";

/**
 * Customer cancellation and exception requests (doc 22 §23 B5, F15, F51;
 * migration 20261102120000).
 *
 * Eligibility comes from the stored verified policy only, per order item:
 *  - an `instant_checkout` item with a `confirmed` supplier booking (anything
 *    else is `not_supported`, or nothing to offer while not confirmed);
 *  - the activity has not started (`activity_started`);
 *  - the quote line offered a free cancellation and is not
 *    `nonRefundableAfterConfirm` (`non_refundable`), and now is before its
 *    `freeCancellationUntilUtc` (`past_deadline`);
 *  - the booking is not a TicketOnly booking (doc 29 §4.4, Batch 5: a
 *    confirmed ticket is never cancellable through the API; `tickets_issued`,
 *    with the exception request to our team still offered);
 *  - the offer does not issue tickets at confirmation: the mapping's ticket
 *    evidence says `no` (`yes` or unknown is `tickets_issued`; the operator
 *    cannot cancel issued tickets through the API), and the booking itself
 *    has no stored ticket codes and no valid ticket document (R-B5-8: the
 *    booking's own evidence beats the offer's);
 *  - the payment is captured, gateway-verified, refunds are not frozen by a
 *    dispute, and what is still refundable covers the item's payable
 *    allocation (`payment_not_refundable`).
 *
 * A supported request is a row (`kind=supported`) moved to `cancelling`
 * BEFORE the engine is asked (`supplierBookingService.requestCancel`), so a
 * scheduled `paid_only` worker run, which may send a cancel only for a
 * booking an open supported request in `cancelling` names, can send it at
 * once. `advanceOpen` (run from the payments tick) then follows the engine:
 * `cancelled` (status-4 verified) opens a refund of the item's payable
 * allocation through the refund driver (refunds.ts), `cancel_refused` ends
 * the request `refused` (F51: the customer may then ask our team), an
 * unverified or unknown cancel stays processing, and the refund's outcome
 * ends it `refunded` or `refund_failed` (attention). Nothing here writes
 * supplier attempt state or moves money directly.
 *
 * An exception request (`kind=exception`) only asks our team and promises
 * nothing. One open request per item (partial unique index): a repeat
 * returns the open one. The eligibility snapshot stored on a request holds
 * the policy facts the decision used, never money or supplier figures.
 *
 * A booking sold on the staff Desk (`staff_desk`, doc 31 §2.7) follows the
 * same stored policy. In the free period the client cancels it online by
 * themselves, exactly as a website client does (owner, 26 December 2026).
 * After it they ask our team (an exception request). Staff holding
 * `orders.cancel` and `refunds.initiate` cancel it through `staffRequest`:
 * the row says `requested_via = staff`, and its refund names the staff member
 * (`refunds.requested_by`; null for a client's own cancel). Whoever asks, the
 * request and the opened refund are also written on the booking file's own
 * history.
 *
 * A client who asked our team first can still cancel by themselves while that
 * is free: `request` closes their question in the transaction that makes the
 * cancellation, for a website item too.
 *
 * Partial refunds (doc 32): once the free window is over, or when there never
 * was one, a stored refund step may still be open (`partial`). TravelDesk's
 * API cancels at 100% only, so that request is a manual one
 * (manual-cancellation.ts): the most it can pay back is fixed when it is
 * asked, staff are told at once, and no API cancel is ever sent for it. Our
 * team asks TravelDesk operations; `checkManual` reads the booking once and
 * marks it cancelled only when TravelDesk shows it so. `refuseManual` ends the
 * request when TravelDesk says no, after the same read shows it still booked.
 * When it never gives a clear answer, the privileged `close_manual_request`
 * ends the request (ops-queue.service.ts).
 *
 * The client gets back only what TravelDesk returns to us (owner's rule, 26
 * December 2026). So a manual request, also one at 100%, opens no refund until
 * a named staff member recorded that percent (`recordReturned`), and it never
 * pays more than the most fixed above. `openItemRefund` holds this for every
 * way a booking can become cancelled. At 0% the request ends without a refund.
 *
 * While a Desk client's request to our team is open, the step they asked in
 * sets the most they can get, however late staff act (`clientAskedAt`). Asked
 * while cancelling was still free, that is 100%, made by hand. The staff
 * cancel closes the client's request, so it counts once.
 *
 * A full cancellation the API could not make (the call failed and TravelDesk
 * still shows the booking confirmed) is never sent again by itself. It becomes
 * a manual request at 100% (`handToStaff`), so it ends the same ways.
 * That first cancel may still land later, so TravelDesk is read again a few
 * times by itself (`lateReadDue`), also after our team ended the request.
 */

type Db = Tx | typeof prisma;
type Currency = "INR" | "AED";

const OPEN_SUPPORTED: CancellationRequestStatus[] = ["requested", "cancelling", "cancel_unverified", "refund_pending"];
/** Request states in which the customer is waiting on the operator's cancellation. */
const WAITING_ON_OPERATOR: CancellationRequestStatus[] = ["requested", "cancelling", "cancel_unverified"];
/**
 * PROVISIONAL (R-B5-1, F15 "ops if unresolved"): a request still waiting on
 * the operator this long after it was made is flagged for staff.
 */
export const CANCEL_STUCK_AFTER_MS = 30 * 60_000;
/**
 * How long a sent request must have been left alone before `handToStaff` takes it: `sendCancel` writes `cancelling` just
 * before it queues the job, and a run in between must not take that for a cancel nobody will send.
 */
export const CANCEL_HANDOVER_AFTER_MS = 30_000;
/**
 * Manual requests (doc 32) wait for people, for days, and reading one's payment can take a provider's whole timeout. So
 * each run of the progress step visits only this many, for this long, after every other request.
 */
export const MANUAL_ADVANCE_MAX = 10;
export const MANUAL_ADVANCE_MS = 15_000;
/** Requests our team ended whose late read is due (`readEnded`): at most this many a run, inside the same time. */
export const LATE_ENDED_MAX = 5;
/** Clients' own requests looked at for the free deadline (`warnClientAsks`): at most this many a run. */
export const CLIENT_ASK_WARN_MAX = 50;
/** Settings row with the last manual request visited: the next run goes on after it, so each one gets its turn. */
const MANUAL_CURSOR_KEY = "cancellation.manual_cursor";
/**
 * PROVISIONAL (R-B5-1): a request still waiting on the operator this close to
 * the free-cancellation deadline or the activity start is flagged for staff,
 * whatever its age, so a human can act before either passes.
 */
export const CANCEL_DEADLINE_MARGIN_MS = 2 * 3600_000;
/** Asia/Dubai is UTC+4 all year; service dates and slot minutes are local. */
const DUBAI_OFFSET_MS = 4 * 3600_000;

export interface CancellationFacts {
  orderItemId: string;
  rail: "self_serve" | "assisted";
  fulfilmentOrigin: string;
  /** YYYY-MM-DD (Dubai calendar day). */
  serviceDate: string;
  /** Local start minute of the slot when the booking knows it; null = the start of the day (the earliest it could start). */
  startMinutes: number | null;
  /** The item's latest supplier attempt; `bookingKind` absent on facts built before Batch 5 (read as live book). */
  booking: { id: string; state: string; bookingKind?: string } | null;
  /** The stored verified policy (quote line snapshot); null when none was stored. */
  policy: { freeCancellationUntilUtc: string | null; nonRefundableAfterConfirm: boolean; /** Doc 32: absent on orders sold before the steps existed. */ refundSteps?: RefundSteps } | null;
  issuesTicketsAtConfirm: Tristate;
  /** R-B5-8: the booking has stored ticket codes or a valid ticket document, whatever the offer's evidence says. */
  ticketsStored: boolean;
  currency: Currency;
  /** The item's payable allocation, minor units of `currency`; null on rows written before B2. */
  payableMinor: bigint | null;
  /** The saga's payment, when there is one. */
  payment: { id: string; captured: boolean; verified: boolean; refundableMinor: bigint; frozen: boolean } | null;
  /** Whether money was taken for this order at all (for an exception request). */
  orderPaid: boolean;
  /**
   * A multi-item instant order whose payment saga has not reached `fulfilled`:
   * the items are still being confirmed or refunded one by one, so no item may
   * be cancelled yet (lead decision, 3 November 2026). Absent or false for a
   * one-item order.
   */
  orderSettling?: boolean;
  /** Desk items only: when the client asked our team about this very booking, while that request is still open. Once handled or declined it counts no more. */
  clientAskedAt?: string;
}

export type CancellationEvaluation = Exclude<CancellationView, { kind: "requested" }>;

/** When the activity starts: the service day's local start minute (or local midnight) in UTC. */
export function serviceStartUtc(serviceDate: string, startMinutes: number | null): Date {
  // A missing part reads NaN, as before: the result is an invalid Date, never a rolled-over one.
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = serviceDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - DUBAI_OFFSET_MS + (startMinutes ?? 0) * 60_000);
}

function notEligible(reason: CancellationIneligibleReason, exceptionAllowed: boolean): CancellationEvaluation {
  return { kind: "not_eligible", reason, exceptionAllowed };
}

/** Who asks: the client (or guest) on the status page, or staff in the console. */
export type CancellationAsker = "customer" | "staff";

/** An item sold on the staff Desk. Its order is `assisted` but has a live supplier booking and a card payment of its own. */
export function isDeskItem(f: Pick<CancellationFacts, "fulfilmentOrigin">): boolean {
  return f.fulfilmentOrigin === "staff_desk";
}

/** The cancellation offer for one item, from stored facts only. `by` matters for a Desk item alone. Pure. */
export function evaluateCancellation(f: CancellationFacts, now: Date, by: CancellationAsker = "customer"): CancellationEvaluation {
  const offer = evaluatePolicy(f, now, by === "staff" && isDeskItem(f) && f.clientAskedAt ? new Date(f.clientAskedAt) : null);
  // Doc 31 §2.7: a Desk client cancels online only while it is free. In a refund step they ask our team instead.
  if (isDeskItem(f) && by !== "staff" && offer.kind === "partial") return notEligible("not_supported", true);
  return offer;
}

/**
 * The most that can come back once the free window is over. Doc 32, rule 4:
 * the moment the client asks fixes it. So when a Desk client asked our team
 * while a step was open, that step still counts, also after its deadline.
 * Asked while cancelling was still free, it is 100%, with or without steps.
 * TravelDesk's API no longer cancels then, so it is made by hand like a step
 * (`askedInTime`). What is paid is what TravelDesk returns, never more.
 */
function dueStep(policy: NonNullable<CancellationFacts["policy"]>, now: Date, askedAt: Date | null): Pick<RefundStep, "percent" | "untilUtc"> | null {
  const freeUntil = policy.freeCancellationUntilUtc;
  if (askedAt && freeUntil && askedAt.getTime() < Date.parse(freeUntil)) return { percent: 100, untilUtc: freeUntil };
  return (askedAt ? currentRefundStep(policy.refundSteps, askedAt) : null) ?? currentRefundStep(policy.refundSteps, now);
}

function evaluatePolicy(f: CancellationFacts, now: Date, askedAt: Date | null): CancellationEvaluation {
  const started = serviceStartUtc(f.serviceDate, f.startMinutes).getTime() <= now.getTime();
  // A Desk item is skipped here on purpose: its order is `assisted`, but the stored policy below decides.
  if (!isDeskItem(f) && (f.rail === "assisted" || f.fulfilmentOrigin !== "instant_checkout")) {
    if (!f.orderPaid) return { kind: "none" };
    return started ? notEligible("activity_started", false) : notEligible("not_supported", true);
  }
  // Multi-item: nothing is offered until the whole order is settled (the saga's `fulfilled`); the view shows it processing.
  if (f.orderSettling) return { kind: "none" };
  // F51: the operator refused a cancellation under its policy; the booking stays live. Our team may still be asked.
  if (f.booking?.state === "cancel_refused") return started ? notEligible("activity_started", false) : notEligible("non_refundable", true);
  if (!f.booking || f.booking.state !== "confirmed") return { kind: "none" };
  if (started) return notEligible("activity_started", false);
  // Doc 29 Batch 5: tickets are issued at confirmation and cannot be cancelled; only a goodwill request to our team.
  if (f.booking.bookingKind === "ticket_only") return notEligible("tickets_issued", true);
  if (!f.policy || f.policy.nonRefundableAfterConfirm) return notEligible("non_refundable", true);
  const until = f.policy.freeCancellationUntilUtc ? Date.parse(f.policy.freeCancellationUntilUtc) : Number.NaN;
  const free = now.getTime() < until;
  // Doc 32: the step open now, once the free window is over or when there never was one.
  const partial = free ? null : dueStep(f.policy, now, askedAt);
  if (!free && !partial) return notEligible(Number.isFinite(until) || f.policy.refundSteps ? "past_deadline" : "non_refundable", true);
  if (f.issuesTicketsAtConfirm !== "no" || f.ticketsStored) return notEligible("tickets_issued", true);
  const p = f.payment;
  const amount = f.payableMinor === null ? 0n : partial ? partialRefundMinor(f.payableMinor, partial.percent) : f.payableMinor;
  if (!p || !p.verified || !p.captured || p.frozen || amount <= 0n || p.refundableMinor < amount) {
    return notEligible("payment_not_refundable", !p?.frozen);
  }
  const money = { refundMinor: amount.toString(), currency: f.currency };
  if (partial) return { kind: "partial", percent: partial.percent, ...money, untilUtc: new Date(partial.untilUtc).toISOString() };
  return { kind: "eligible", ...money, untilUtc: new Date(until).toISOString() };
}

/** The most an offer pays back: 100, an open step's percent, or null when nothing can be cancelled. */
function offeredPercent(e: CancellationEvaluation): number | null {
  return e.kind === "eligible" ? 100 : e.kind === "partial" ? e.percent : null;
}

/* ---------------------------------------------------------------------------
 * Facts loader
 * ------------------------------------------------------------------------ */

const storedPolicySchema = z.object({
  mappingId: z.string().optional(),
  serviceDate: z.string().optional(),
  freeCancellationUntilUtc: z.string().nullable(),
  nonRefundableAfterConfirm: z.boolean(),
  refundSteps: z.unknown().optional(),
});

type StoredPolicy = z.infer<typeof storedPolicySchema>;

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The policy facts of one stored copy. `refundSteps` only when it is there and readable, so an older snapshot reads as before. */
function policyFacts(p: StoredPolicy): NonNullable<CancellationFacts["policy"]> {
  const refundSteps = readRefundSteps(p.refundSteps);
  return { freeCancellationUntilUtc: p.freeCancellationUntilUtc, nonRefundableAfterConfirm: p.nonRefundableAfterConfirm, ...(refundSteps ? { refundSteps } : {}) };
}

/** The quote line this item was made from: same mapping and day, or the only line. */
function policyFor(item: { mappingId: string | null; serviceDate: Date; cancellationPolicySnapshot: unknown }, lines: unknown): CancellationFacts["policy"] {
  const parsed = (Array.isArray(lines) ? lines : []).map((l) => storedPolicySchema.safeParse(l)).filter((r) => r.success).map((r) => r.data as StoredPolicy);
  const day = isoDay(item.serviceDate);
  const line = parsed.find((l) => l.mappingId === item.mappingId && l.serviceDate === day) ?? (parsed.length === 1 ? parsed[0] : undefined);
  if (line) return policyFacts(line);
  // The order item keeps a copy of the same fields (checkout.service.ts).
  const copy = storedPolicySchema.safeParse(item.cancellationPolicySnapshot);
  return copy.success ? policyFacts(copy.data) : null;
}

async function issuesTicketsAtConfirm(db: Db, mappingId: string | null): Promise<Tristate> {
  if (!mappingId) return "unknown";
  const m = await db.productSupplierMapping.findUnique({ where: { id: mappingId }, select: { externalRef: true } });
  const ref = travelDeskExternalRefSchema.safeParse(m?.externalRef);
  return ref.success ? (ref.data.ticketEvidence?.issuesTicketsAtConfirm ?? "unknown") : "unknown";
}

/** R-B5-8: whether this booking already holds tickets (any stored code, or a valid ticket document). */
async function ticketsStored(db: Db, supplierBookingId: string | null): Promise<boolean> {
  if (!supplierBookingId) return false;
  const [codes, docs] = await Promise.all([
    db.supplierTicketCode.count({ where: { supplierBookingId } }),
    db.supplierDocument.count({ where: { supplierBookingId, kind: { in: ["ticket_codes", "tickets_pdf"] }, status: "valid" } }),
  ]);
  return codes > 0 || docs > 0;
}

/** A client's own request to our team that nobody has handled yet (at most one per item). */
const OPEN_CLIENT_ASK = { kind: "exception", closedAt: null, requestedVia: { in: ["customer", "guest"] } } satisfies Prisma.CancellationRequestWhereInput;

/** Whether this row is such a request, and about this very booking. */
export function isOpenClientAsk(r: { status: string; requestedVia: string; supplierBookingId: string | null }, bookingId: string | null | undefined): boolean {
  return r.status === "exception_open" && r.requestedVia !== "staff" && r.supplierBookingId !== null && r.supplierBookingId === bookingId;
}

/** Cancellation facts for every item of an order, keyed by order item id. */
export async function loadCancellationFacts(orderId: string, db: Db = prisma): Promise<Map<string, CancellationFacts>> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: {
      rail: true,
      currency: true,
      status: true,
      items: { select: { id: true, fulfilmentOrigin: true, serviceDate: true, mappingId: true, quoteId: true, cancellationPolicySnapshot: true, chargedCurrency: true, chargedAmountMinor: true, discountAllocMinor: true, taxAllocMinor: true } },
      supplierBookings: { select: { id: true, orderItemId: true, state: true, bookingKind: true, startMinutes: true, mappingId: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
      paymentSaga: { select: { orderItemId: true, paymentId: true, state: true } },
      payments: { select: { capturedMinor: true } },
    },
  });
  const out = new Map<string, CancellationFacts>();
  if (!order) return out;
  const quoteIds = [...new Set(order.items.map((i) => i.quoteId).filter((q): q is string => Boolean(q)))];
  const quotes = quoteIds.length ? await db.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, lines: true } }) : [];
  const sagaPayment = order.paymentSaga?.paymentId
    ? await db.payment.findUnique({ where: { id: order.paymentSaga.paymentId }, select: { id: true, source: true, provider: true, gatewayPaymentId: true, capturedMinor: true } })
    : null;
  const payment = sagaPayment
    ? {
        id: sagaPayment.id,
        captured: sagaPayment.capturedMinor > 0n,
        verified: sagaPayment.source === "gateway_verified" && Boolean(sagaPayment.provider && sagaPayment.gatewayPaymentId),
        refundableMinor: await refundableMinor(db, sagaPayment.id),
        frozen: sagaPayment.provider ? await refundsFrozen(db, sagaPayment.provider, sagaPayment.gatewayPaymentId) : false,
      }
    : null;
  const orderPaid = order.payments.some((p) => p.capturedMinor > 0n) || ["paid", "supplier_pending", "confirmed", "partially_confirmed", "completed"].includes(order.status);
  const sagaItems = order.items.filter((i) => isSagaBookedOrigin(i.fulfilmentOrigin)).length;
  const orderSettling = Boolean(order.paymentSaga && sagaItems > 1 && order.paymentSaga.state !== "fulfilled");
  const asks = order.items.some(isDeskItem)
    ? await db.cancellationRequest.findMany({ where: { orderId, ...OPEN_CLIENT_ASK }, select: { orderItemId: true, supplierBookingId: true, createdAt: true } })
    : [];

  for (const item of order.items) {
    const booking = order.supplierBookings.find((b) => b.orderItemId === item.id) ?? null;
    const lines = quotes.find((q) => q.id === item.quoteId)?.lines;
    const asked = isDeskItem(item) && booking ? asks.find((a) => a.orderItemId === item.id && a.supplierBookingId === booking.id) : undefined;
    out.set(item.id, {
      orderItemId: item.id,
      rail: order.rail,
      fulfilmentOrigin: item.fulfilmentOrigin,
      serviceDate: isoDay(item.serviceDate),
      startMinutes: booking?.startMinutes ?? null,
      booking: booking ? { id: booking.id, state: booking.state, bookingKind: booking.bookingKind } : null,
      policy: policyFor(item, lines),
      issuesTicketsAtConfirm: await issuesTicketsAtConfirm(db, booking?.mappingId ?? item.mappingId),
      ticketsStored: await ticketsStored(db, booking?.id ?? null),
      currency: (item.chargedCurrency ?? order.currency) as Currency,
      payableMinor: itemPayableMinor(item),
      // The order's saga covers every instant or Desk item of the order (multi-item, lead-approved 3 Nov 2026).
      payment: order.paymentSaga && (order.paymentSaga.orderItemId === item.id || isSagaBookedOrigin(item.fulfilmentOrigin)) ? payment : null,
      orderPaid,
      ...(orderSettling && isSagaBookedOrigin(item.fulfilmentOrigin) ? { orderSettling: true } : {}),
      ...(asked ? { clientAskedAt: asked.createdAt.toISOString() } : {}),
    });
  }
  return out;
}

/**
 * The payment of the saga that covers this order item: the order's one saga,
 * which names the first item and covers every instant or Desk item of the
 * order (multi-item, lead-approved 3 Nov 2026). Null for an assisted item.
 */
async function sagaPaymentForItem(db: Db, orderItemId: string): Promise<{ paymentId: string | null } | null> {
  const item = await db.orderItem.findUnique({ where: { id: orderItemId }, select: { orderId: true, fulfilmentOrigin: true } });
  if (!item) return null;
  const saga = await db.paymentSaga.findUnique({ where: { orderId: item.orderId }, select: { orderItemId: true, paymentId: true } });
  if (!saga || (saga.orderItemId !== orderItemId && !isSagaBookedOrigin(item.fulfilmentOrigin))) return null;
  return { paymentId: saga.paymentId };
}

/* ---------------------------------------------------------------------------
 * Staff close of a failed refund (R-B5-2)
 * ------------------------------------------------------------------------ */

/**
 * Whether money for this request's item is verifiably back with the customer
 * by a way other than the request's own refund: the provider's refunded total
 * beyond every Outly refund (a dashboard refund, `refundedOutsideOutlyMinor`)
 * plus the succeeded Outly refunds of the counted items that no uncounted
 * cancellation request names, covers the payable allocation of this item and
 * of every item of the order already closed as refunded (multi-item: one
 * outside sum is never counted once per item). Only provider-synced figures
 * count; a refund nobody can see at the provider (bank transfer, credit) is
 * not evidence here. A manual request (doc 32) is owed the percent recorded
 * for it, not the whole allocation; one from before that record was kept, its
 * locked percent. One whose lock cannot be read is owed the whole allocation:
 * nobody can tell the percent, and more than that is never due. One recorded as
 * 0 is never settled as refunded: it ends as `cancelled_no_refund` (`recordReturned`, `closeWithNothing`).
 * Used by the privileged `close_refund_failed` resolution, which moves no
 * money. Pure read; pass the caller's transaction.
 */
/**
 * Checkout redesign batch 3 review: once every item of an order is refunded
 * (a `refunded` cancellation request), cancelled with nothing to refund
 * (`cancelled_no_refund`) or rejected, the order is over and its
 * checkout grant (the guest browser's 24-hour download access) is revoked
 * (`order_cancelled`). Emailed links and recovery grants are kept, so the
 * customer can still follow the refund on the status page; the documents of
 * a released booking are hidden by the documents route anyway. Idempotent;
 * returns the number of grants revoked now.
 */
export async function revokeCheckoutAccessIfOrderEnded(db: Db, orderId: string, now: Date = new Date()): Promise<number> {
  const [items, ended] = await Promise.all([
    db.orderItem.findMany({ where: { orderId }, select: { id: true, status: true } }),
    db.cancellationRequest.findMany({ where: { orderId, OR: [{ status: "refunded" }, { status: "refused", reasonCode: CANCELLED_NO_REFUND_REASON }] }, select: { orderItemId: true } }),
  ]);
  const done = new Set(ended.map((r) => r.orderItemId));
  if (!items.length || !items.every((i) => i.status === "rejected" || done.has(i.id))) return 0;
  return capabilityService.revokeAllForOrders(db, [orderId], "order_cancelled", now, { issuedFor: ["checkout"] });
}

export async function refundSettledElsewhere(db: Db, requestId: string): Promise<boolean> {
  const req = await db.cancellationRequest.findUnique({ where: { id: requestId }, select: { id: true, orderId: true, orderItemId: true, eligibility: true } });
  if (!req || readReturned(req.eligibility) === 0) return false;
  const saga = await sagaPaymentForItem(db, req.orderItemId);
  if (!saga?.paymentId) return false;
  const payment = await db.payment.findUnique({ where: { id: saga.paymentId }, select: { currency: true } });
  if (!payment) return false;
  // Multi-item (review P2-2): the money seen at the provider beyond Outly's refunds is one sum for the whole payment.
  // It may settle this item only together with every item already closed as refunded: owed is the sum of their
  // allocations, and what is back is that outside money plus the succeeded refunds of those same items. One-item
  // orders reduce to the earlier rule.
  const closed = await db.cancellationRequest.findMany({
    where: { orderId: req.orderId, kind: "supported", status: "refunded", id: { not: req.id } },
    select: { id: true, orderItemId: true, eligibility: true },
  });
  // Owed once per request (this one and each closed one), so an item cancelled twice is owed twice.
  const owedRequests = [req, ...closed];
  const owedItems = [...new Set(owedRequests.map((r) => r.orderItemId))];
  let owed = 0n;
  for (const { orderItemId: id, eligibility } of owedRequests) {
    const item = await db.orderItem.findUnique({
      where: { id },
      select: { chargedCurrency: true, chargedAmountMinor: true, discountAllocMinor: true, taxAllocMinor: true, order: { select: { currency: true } } },
    });
    const damaged = readManualLock(eligibility)?.percent === null;
    const payable = item && itemPayableMinor(item);
    const amount = requestRefundMinor(eligibility, payable) ?? maxRefundMinor(damaged ? {} : eligibility, payable);
    if (!item || amount === null || payment.currency !== (item.chargedCurrency ?? item.order.currency)) return false;
    owed += amount;
  }
  const outside = await refundedOutsideOutlyMinor(db, saga.paymentId);
  const ours = await db.refund.aggregate({
    where: {
      paymentId: saga.paymentId,
      orderItemId: { in: owedItems },
      status: "succeeded",
      // A refund another, uncounted request names is that request's money, never this one's.
      OR: [{ cancellationRequest: null }, { cancellationRequest: { id: { in: owedRequests.map((r) => r.id) } } }],
    },
    _sum: { amountMinor: true },
  });
  return outside + (ours._sum.amountMinor ?? 0n) >= owed;
}

/* ---------------------------------------------------------------------------
 * Requests
 * ------------------------------------------------------------------------ */

export type CancellationRequestResult =
  | { ok: true; status: CancellationRequestStatus; requestId: string; created: boolean }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_eligible"; ineligible: CancellationIneligibleReason };

/** Why staff may not cancel: the policy's own reason, or something about the row. */
export type StaffCancellationRefusal = CancellationIneligibleReason | "not_desk_booking" | "not_confirmed" | "request_open" | "client_request_open";

/** What staff read when a cancel is refused (doc 31 §2.7). Short and plain: it is shown as it is. */
export const STAFF_CANCELLATION_REFUSAL_TEXT: Record<StaffCancellationRefusal, string> = {
  past_deadline: "Outside free cancellation. Send to a manager.",
  step_passed: "The refund has changed. Check the new amount and try again.",
  non_refundable: "Outside free cancellation. Send to a manager.",
  tickets_issued: "Tickets cannot be cancelled.",
  activity_started: "The activity has already started.",
  payment_not_refundable: "This payment cannot be refunded here. Send to a manager.",
  not_supported: "This booking cannot be cancelled here.",
  not_desk_booking: "Only bookings sold on the Desk can be cancelled here.",
  not_confirmed: "This booking is not confirmed, so there is nothing to cancel.",
  request_open: "A request is already open for this booking.",
  client_request_open: "The client already asked our team about this booking. Close that request first.",
};

export type StaffCancellationResult =
  | {
      ok: true;
      status: CancellationRequestStatus;
      requestId: string;
      created: boolean;
      /** What the client gets back for this request, the most for a manual one; null for a question to a manager, or when the request's lock cannot be read. */
      refundMinor: string | null;
      currency: Currency;
      /** Doc 32: our team has TravelDesk cancel it by hand. */
      manual: boolean;
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "refused"; refusal: StaffCancellationRefusal; message: string };

/** What `checkManual` found; `not_configured`: this deployment has no TravelDesk connection. */
export type ManualCheckOutcome = HandCancelCheck | "not_configured";
/**
 * What a manual request pays back: the percent TravelDesk returns and its amount, both null until a staff member recorded it.
 * `maxPercent`: the most, null when the lock cannot be read. `refund`: absent while the request still waits for it; `started`:
 * it is open or made; `not_here`: the request is past that without one, so none starts by itself.
 */
export type ManualReturn = { maxPercent: number | null; returnedPercent: number | null; refundMinor: string | null; currency: Currency; refund?: "started" | "not_here" };
export type ManualCheckResult = ({ ok: true; outcome: ManualCheckOutcome } & ManualReturn) | { ok: false; reason: "not_found" };

/**
 * What "TravelDesk refused" did. `refused`: the request is ended, now
 * (`created`) or before. `cancelled`: TravelDesk shows the booking cancelled,
 * so it goes on as after a check. `unclear`: TravelDesk did not clearly show
 * it still booked, so nothing changed; `check` says what the read found.
 */
export type ManualRefusalResult =
  | { ok: true; outcome: "refused"; created: boolean }
  | ({ ok: true; outcome: "cancelled" } & ManualReturn)
  | { ok: false; reason: "not_found" | "not_open" }
  | { ok: false; reason: "unclear"; check: Exclude<ManualCheckOutcome, "cancelled" | "still_booked" | "not_open"> };

/**
 * Why a record of 0 did not end its `refund_failed` request by itself. `provider_unread`: the payment provider cannot be read
 * now. `provider_mismatch`: it cannot be matched to this payment, so waiting does not help. `refund_open`: another refund of the
 * payment is under way. `money_back`: money went back on the payment, for this item or another one. With the second and the
 * last a person may end it (`refundCloseProof`).
 */
export type ZeroHeldBy = "provider_unread" | "provider_mismatch" | "refund_open" | "money_back";

/**
 * What `recordReturned` did. `heldBy`: a 0 was recorded, and the request is still open. `started`: the refund is open or made, so
 * the percent is final. `failed_refund`: it was opened and failed, so the percent is final too. `ended`: the request is closed.
 * `too_high`: more than `max`.
 */
export type RecordReturnedResult =
  | { ok: true; returnedPercent: number; refundMinor: string | null; currency: Currency; heldBy?: ZeroHeldBy }
  | { ok: false; reason: "not_found" | "started" | "failed_refund" | "ended" | "lock_unreadable" }
  | { ok: false; reason: "too_high"; max: number };

/** Staff evidence is kept only as this keyed hash, never as text. */
export const evidenceHashOf = (evidence: string): string => hmacFor("lookup", `booking_resolution_evidence:${evidence.trim()}`);

/** The refusal behind an offer staff cannot use. */
export function staffCancellationRefusal(evaluation: CancellationEvaluation): StaffCancellationRefusal | null {
  if (evaluation.kind === "eligible" || evaluation.kind === "partial") return null;
  return evaluation.kind === "not_eligible" ? evaluation.reason : "not_confirmed";
}

export interface CancellationDeps {
  /** The engine's cancel intake (enqueues a cancel job; the worker sends it). */
  requestCancel(supplierBookingId: string): Promise<void>;
  /** Moves one refund as far as the provider allows now (the saga's refund driver); omitted: the payments tick drives it. */
  driveRefund?: (refundId: string) => Promise<string>;
  /** The TravelDesk connection "Check with TravelDesk" reads through; null when this deployment has none. */
  handCancelDeps(): HandCancelDeps | null;
  /** The payment gateways a manual refund reads the payment through before it opens. */
  gateways: Pick<GatewayRegistry, "forProvider">;
  now(): Date;
}

/** The same configuration, environment and account as the scheduled supplier worker (supplier-worker-job.ts). */
function handCancelDepsFromEnv(): HandCancelDeps | null {
  const config = traveldeskConfigFrom(env());
  if (!config) return null;
  return { adapter: TravelDeskBookingAdapter.fromConfig(config), environment: config.environment, accountId: bookingAccountId(config.environment, config.agencyId) };
}

const defaultDeps: CancellationDeps = {
  requestCancel: (id) => supplierBookingService.requestCancel(id),
  handCancelDeps: handCancelDepsFromEnv,
  gateways: paymentGateways,
  now: () => new Date(),
};

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[A-Za-z0-9_.:-]{1,40}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}

function eligibilitySnapshot(f: CancellationFacts, evaluation: CancellationEvaluation, now: Date): Prisma.InputJsonObject {
  // Policy facts only: no amount, no supplier figure, no supplier id.
  return {
    evaluatedAt: now.toISOString(),
    outcome: evaluation.kind === "not_eligible" ? evaluation.reason : evaluation.kind,
    freeCancellationUntilUtc: f.policy?.freeCancellationUntilUtc ?? null,
    nonRefundableAfterConfirm: f.policy?.nonRefundableAfterConfirm ?? null,
    issuesTicketsAtConfirm: f.issuesTicketsAtConfirm,
    ticketsStored: f.ticketsStored,
    serviceStartUtc: serviceStartUtc(f.serviceDate, f.startMinutes).toISOString(),
    bookingState: f.booking?.state ?? null,
    ...(f.clientAskedAt ? { clientAskedAt: f.clientAskedAt } : {}),
  };
}

async function openRequestFor(orderItemId: string, db: Db = prisma) {
  return db.cancellationRequest.findFirst({ where: { orderItemId, closedAt: null }, select: { id: true, status: true, kind: true, requestedVia: true, supplierBookingId: true, eligibility: true } });
}

/** What a supported request made from this offer stores beyond the snapshot: the manual lock and the staff flag for a partial one. */
function supportedFields(evaluation: CancellationEvaluation, now: Date) {
  if (evaluation.kind !== "partial") return { lock: {}, reasonCode: null, attentionRequiredAt: null };
  // A step is always below 100%: by hand at 100% is a client who asked in time (`dueStep`).
  return { lock: { ...manualLockSnapshot(evaluation.percent, evaluation.untilUtc), ...(evaluation.percent === 100 ? askedInTimeSnapshot() : {}) }, reasonCode: MANUAL_CANCEL_REASON, attentionRequiredAt: now };
}

/**
 * Whether the booking is still confirmed, holding its row until the caller's
 * transaction ends. A manual request is written under this lock, and an API
 * cancel checks for one under the same lock just before it is sent
 * (`startSend`), so the two never pass each other.
 */
async function lockConfirmed(tx: Tx, supplierBookingId: string): Promise<boolean> {
  const [b] = await tx.$queryRaw<{ state: string }[]>`SELECT state::text AS state FROM supplier_bookings WHERE id = ${supplierBookingId}::uuid FOR UPDATE`;
  return b?.state === "confirmed";
}

/** How a client's request to our team ends when staff cancel the booking for them, or the client does so online. */
const CLIENT_ASK_HANDLED_REASON = { staff: "handled_by_staff_cancel", client: "handled_by_client_cancel" } as const;

/** Holds the client's own open request until the caller's transaction ends. False: someone handled it meanwhile. */
async function lockClientAsk(tx: Tx, id: string): Promise<boolean> {
  const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "cancellation_requests" WHERE "id" = ${id}::uuid FOR UPDATE`;
  return locked?.status === "exception_open";
}

/** Closes that request because the cancellation `by.requestId` takes its place. The caller holds it (`lockClientAsk`). */
async function closeClientAsk(tx: Tx, actor: Actor, id: string, by: { who: keyof typeof CLIENT_ASK_HANDLED_REASON; requestId: string; orderId: string; orderItemId: string }, now: Date): Promise<void> {
  const reasonCode = CLIENT_ASK_HANDLED_REASON[by.who];
  await tx.cancellationRequest.update({ where: { id }, data: { status: "exception_closed", reasonCode, closedAt: now, attentionRequiredAt: null, updatedAt: now } });
  await auditFieldChanges(
    actor,
    "order.cancel_exception_handled",
    { type: "cancellation_request", id },
    { fields: ["attentionRequiredAt", "closedAt", "reasonCode", "status"], ids: { orderId: by.orderId, orderItemId: by.orderItemId, handledByRequestId: by.requestId }, codes: { reasonCode } },
    tx,
  );
}

const STAFF_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The staff member who asked, kept in the request's snapshot (the table has no column for it); null for a client's request. */
function staffRequester(row: { requestedVia: string; eligibility: unknown }): string | null {
  if (row.requestedVia !== "staff") return null;
  const id = row.eligibility && typeof row.eligibility === "object" ? (row.eligibility as { requestedBy?: unknown }).requestedBy : null;
  return typeof id === "string" && STAFF_ID.test(id) ? id : null;
}

/** A request that pays less than a full cancel sent before it (`flagShortRefund`). */
type ShortRefundRow = { id: string; orderId: string; orderItemId: string; supplierBookingId: string; eligibility: unknown };

type DeskFileAction = "desk.cancel_requested" | "desk.cancel_exception_requested" | "desk.refund_opened" | "desk.supplier_cancelled" | "desk.supplier_refused_cancel" | "desk.cancel_handed_to_staff" | "desk.cancelled_after_end" | "desk.supplier_return_recorded" | "desk.cancel_closed_no_refund";

/**
 * The row on the booking file's history (doc 31 §2.13), next to the one on the
 * request itself. Ids and codes only. Call for a Desk item, in the transaction
 * of the write it describes.
 */
async function auditDeskFile(tx: Tx, actor: Actor, action: DeskFileAction, orderId: string, after: Record<string, string>): Promise<void> {
  const { sourceInquiryId } = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { sourceInquiryId: true } });
  if (!sourceInquiryId) return;
  await audit(actor, action, { type: "desk_file", id: sourceInquiryId }, { after: { orderId, ...after } }, tx);
}

export function createCancellationService(overrides: Partial<CancellationDeps> = {}) {
  const deps: CancellationDeps = { ...defaultDeps, ...overrides };

  /**
   * Asks the engine to cancel; on a refusal the request goes back to
   * `requested` with attention, and `advanceOpen` retries. A manual request
   * (doc 32) is never sent: it stays `requested` until TravelDesk shows the
   * booking cancelled.
   */
  async function sendCancel(requestId: string, supplierBookingId: string, eligibility: unknown): Promise<CancellationRequestStatus> {
    if (readManualLock(eligibility)) return "requested";
    const moved = await prisma.cancellationRequest.updateMany({ where: { id: requestId, status: "requested" }, data: { status: "cancelling" } });
    if (moved.count !== 1) return ((await prisma.cancellationRequest.findUnique({ where: { id: requestId }, select: { status: true } }))?.status ?? "requested") as CancellationRequestStatus;
    try {
      await deps.requestCancel(supplierBookingId);
      emitEvent("cancellation.sent", { requestId });
      return "cancelling";
    } catch (error) {
      await prisma.cancellationRequest.updateMany({ where: { id: requestId, status: "cancelling" }, data: { status: "requested", attentionRequiredAt: deps.now(), reasonCode: "engine_refused" } });
      emitEvent("cancellation.engine_refused", { requestId, reason: errorCode(error) }, "warn");
      return "requested";
    }
  }

  /**
   * A client asks. `expectedPercent` is the refund the page showed; absent (a
   * page opened before doc 32) it means the full one. When another percent is
   * due by now nothing is created (`step_passed`).
   *
   * An open cancellation is the answer to every press, and an open question to
   * our team is the answer to another question. A free cancel takes the place
   * of the client's own question about the same booking: it is locked and
   * closed in the transaction that makes the cancel, so a staff cancel at the
   * same moment ends in one request, and a question is never left closed with
   * nothing in its place. Any other cancel that meets an open question is
   * refused with the reason, because nothing was cancelled, and the question
   * stays open.
   */
  async function request(input: { orderId: string; orderItemId: string; kind: "cancel" | "exception"; via: "customer" | "guest"; expectedPercent?: number }): Promise<CancellationRequestResult> {
    const now = deps.now();
    const item = await prisma.orderItem.findFirst({ where: { id: input.orderItemId, orderId: input.orderId }, select: { id: true } });
    if (!item) return { ok: false, reason: "not_found" };

    const answer = (row: { id: string; status: string }): CancellationRequestResult => ({ ok: true, status: row.status as CancellationRequestStatus, requestId: row.id, created: false });
    const open = await openRequestFor(item.id);
    if (open && (input.kind !== "cancel" || open.kind !== "exception")) return answer(open);

    const facts = (await loadCancellationFacts(input.orderId)).get(item.id);
    if (!facts) return { ok: false, reason: "not_found" };
    const evaluation = evaluateCancellation(facts, now);
    const ask = open && evaluation.kind === "eligible" && isOpenClientAsk(open, facts.booking?.id) ? open : null;
    if (open && !ask) {
      // Staff may have cancelled it since the question was read.
      const latest = await openRequestFor(item.id);
      if (latest?.kind === "supported") return answer(latest);
      return { ok: false, reason: "not_eligible", ineligible: evaluation.kind === "not_eligible" ? evaluation.reason : evaluation.kind === "partial" ? "past_deadline" : "not_supported" };
    }

    if (input.kind === "cancel") {
      const percent = offeredPercent(evaluation);
      if (percent === null) return { ok: false, reason: "not_eligible", ineligible: evaluation.kind === "not_eligible" ? evaluation.reason : "not_supported" };
      if (percent !== (input.expectedPercent ?? 100)) return { ok: false, reason: "not_eligible", ineligible: "step_passed" };
    } else if (!(offeredPercent(evaluation) !== null || (evaluation.kind === "not_eligible" && evaluation.exceptionAllowed))) {
      return { ok: false, reason: "not_eligible", ineligible: evaluation.kind === "not_eligible" ? evaluation.reason : "not_supported" };
    }

    const supported = input.kind === "cancel";
    const manual = supported && evaluation.kind === "partial";
    const { lock, ...flags } = supportedFields(evaluation, now);
    const eligibility = { ...eligibilitySnapshot(facts, evaluation, now), ...(supported ? lock : {}) };
    const id = uuidv7();
    // ON CONFLICT DO NOTHING on the one-open-request-per-item index: a double click or a second tab makes one row.
    const insert = (db: Db) =>
      db.cancellationRequest.createMany({
        data: [
          {
            id,
            orderId: input.orderId,
            orderItemId: item.id,
            supplierBookingId: facts.booking?.id ?? null,
            kind: supported ? "supported" : "exception",
            status: supported ? "requested" : "exception_open",
            requestedVia: input.via,
            eligibility,
            ...(supported ? flags : {}),
            reasonCode: supported ? flags.reasonCode : evaluation.kind === "not_eligible" ? evaluation.reason : "customer_request",
            createdAt: now,
            updatedAt: now,
          },
        ],
        skipDuplicates: true,
      });
    const changed = () => Errors.conflict("This booking just changed. Try again.");
    const inserted = isDeskItem(facts) || manual || ask
      ? await prisma.$transaction(async (tx) => {
          if (ask && !(await lockClientAsk(tx, ask.id))) return { count: 0 };
          if (manual && !(await lockConfirmed(tx, facts.booking!.id))) return null;
          if (ask) await closeClientAsk(tx, customerActor(), ask.id, { who: "client", requestId: id, orderId: input.orderId, orderItemId: item.id }, now);
          const r = await insert(tx);
          // Thrown, so the question is not left closed with nothing in its place.
          if (ask && r.count !== 1) throw changed();
          if (r.count === 1 && isDeskItem(facts)) await auditDeskFile(tx, customerActor(), supported ? "desk.cancel_requested" : "desk.cancel_exception_requested", input.orderId, { orderItemId: item.id, requestId: id, via: input.via });
          return r;
        }, TX_OPTIONS)
      : await insert(prisma);
    if (!inserted) return { ok: false, reason: "not_eligible", ineligible: "not_supported" };
    if (inserted.count !== 1) {
      // The other request won; answer with it.
      const other = await openRequestFor(item.id);
      if (other && (other.kind === "supported" || !supported)) return answer(other);
      // A question was opened or closed just now, and nothing was cancelled.
      if (supported) throw changed();
      throw new Error("cancellation request was neither inserted nor found");
    }
    emitEvent("cancellation.requested", { requestId: id, kind: supported ? "supported" : "exception", via: input.via });
    if (!supported) return { ok: true, status: "exception_open", requestId: id, created: true };
    const status = await sendCancel(id, facts.booking!.id, eligibility);
    return { ok: true, status, requestId: id, created: true };
  }

  /** Checks the permissions a staff cancel needs and returns who asks. The refund names a person, so a job or a client can never come through here. */
  function namedStaff(actor: Actor, refunds: boolean): string {
    requirePermission(actor, "orders.cancel");
    if (refunds) requirePermission(actor, "refunds.initiate");
    const staffId = actor.type === "admin" || actor.type === "agent" ? actor.id : undefined;
    if (!staffId || !STAFF_ID.test(staffId)) throw Errors.forbidden("orders.cancel");
    return staffId;
  }

  /**
   * Staff ask for a Desk booking (doc 31 §2.7). `cancel` needs
   * `orders.cancel` and `refunds.initiate` and the stored policy's yes;
   * `exception` needs `orders.cancel` and only puts the booking in the
   * managers' queue. The request and its audit row commit together, before
   * the engine is asked. A second press answers with the open request.
   * `expectedPercent` is the refund the page showed, as in `request`.
   *
   * A `cancel` handles the client's own open request about this booking: it is
   * closed in the same transaction that makes the staff request. So the step
   * the client asked in (`clientAskedAt`) counts once, and only while they
   * still wait for an answer.
   */
  async function staffRequest(actor: Actor, input: { orderId: string; orderItemId: string; kind: "cancel" | "exception"; expectedPercent?: number }): Promise<StaffCancellationResult> {
    const staffId = namedStaff(actor, input.kind === "cancel");
    const refuse = (refusal: StaffCancellationRefusal): StaffCancellationResult => ({ ok: false, reason: "refused", refusal, message: STAFF_CANCELLATION_REFUSAL_TEXT[refusal] });

    const now = deps.now();
    // Read before the facts: a client's request closed in between then gives no older step.
    const open = await openRequestFor(input.orderItemId);
    const facts = (await loadCancellationFacts(input.orderId)).get(input.orderItemId);
    if (!facts) return { ok: false, reason: "not_found" };
    if (!isDeskItem(facts)) return refuse("not_desk_booking");

    const supported = input.kind === "cancel";
    const answer = (row: { id: string; status: string; eligibility: unknown }, created: boolean): StaffCancellationResult => ({
      ok: true,
      status: row.status as CancellationRequestStatus,
      requestId: row.id,
      created,
      refundMinor: supported ? (maxRefundMinor(row.eligibility, facts.payableMinor)?.toString() ?? null) : null,
      currency: facts.currency,
      manual: readManualLock(row.eligibility) !== null,
    });
    type OpenRequest = NonNullable<Awaited<ReturnType<typeof openRequestFor>>>;
    const answerOpen = (row: OpenRequest): StaffCancellationResult => {
      if (row.kind === (supported ? "supported" : "exception")) return answer(row, false);
      return refuse(row.kind === "exception" && row.requestedVia !== "staff" ? "client_request_open" : "request_open");
    };
    /** The client's own request about this booking, which a staff cancel handles. */
    const isClientAsk = (row: OpenRequest) => supported && isOpenClientAsk(row, facts.booking?.id);
    const clientAsk = open && isClientAsk(open) ? open : null;
    if (open && !clientAsk) return answerOpen(open);

    const evaluation = evaluateCancellation(facts, now, "staff");
    const refusal = staffCancellationRefusal(evaluation);
    const percent = offeredPercent(evaluation);
    if (supported ? refusal !== null : !(percent !== null || (evaluation.kind === "not_eligible" && evaluation.exceptionAllowed))) return refuse(refusal ?? "not_supported");
    if (supported && percent !== (input.expectedPercent ?? 100)) return refuse("step_passed");

    const manual = supported && evaluation.kind === "partial";
    const { lock, ...flags } = supportedFields(evaluation, now);
    const eligibility = { ...eligibilitySnapshot(facts, evaluation, now), requestedBy: staffId, ...(supported ? lock : {}) };
    const outcome = refusal ?? evaluation.kind;
    const inTime = askedInTime(eligibility);
    const id = uuidv7();
    const inserted = await prisma.$transaction(async (tx) => {
      // The request before the booking, the order every other writer takes them in.
      if (clientAsk && !(await lockClientAsk(tx, clientAsk.id))) return false;
      if (manual && !(await lockConfirmed(tx, facts.booking!.id))) return null;
      if (clientAsk) await closeClientAsk(tx, actor, clientAsk.id, { who: "staff", requestId: id, orderId: input.orderId, orderItemId: input.orderItemId }, now);
      const r = await tx.cancellationRequest.createMany({
        data: [
          {
            id,
            orderId: input.orderId,
            orderItemId: input.orderItemId,
            supplierBookingId: facts.booking?.id ?? null,
            kind: supported ? "supported" : "exception",
            status: supported ? "requested" : "exception_open",
            requestedVia: "staff",
            eligibility,
            ...(supported ? flags : {}),
            reasonCode: supported ? flags.reasonCode : (refusal ?? "staff_request"),
            createdAt: now,
            updatedAt: now,
          },
        ],
        skipDuplicates: true,
      });
      if (r.count !== 1) {
        // Thrown, so the client's request is not left closed with nothing in its place.
        if (clientAsk) throw Errors.conflict("This booking just changed. Try again.");
        return false;
      }
      await auditFieldChanges(
        actor,
        supported ? "order.cancel_requested" : "order.cancel_exception_requested",
        { type: "cancellation_request", id },
        { fields: ["status"], ids: { orderId: input.orderId, orderItemId: input.orderItemId, supplierBookingId: facts.booking?.id ?? null }, codes: { via: "staff", outcome, ...(inTime ? { basis: "client_asked_in_time" } : {}) }, counts: { refundPercent: manual ? percent : null } },
        tx,
      );
      await auditDeskFile(tx, actor, supported ? "desk.cancel_requested" : "desk.cancel_exception_requested", input.orderId, { orderItemId: input.orderItemId, requestId: id, via: "staff", outcome, ...(manual ? { refundPercent: String(percent) } : {}) });
      return true;
    }, TX_OPTIONS);
    if (inserted === null) return refuse("not_confirmed");
    if (!inserted) {
      // Another tab or the client won the one open request; answer with it.
      const other = await openRequestFor(input.orderItemId);
      if (other && !isClientAsk(other)) return answerOpen(other);
      // The client asked, or their request was closed, since the page was read: the amount may be another one now.
      if (other || clientAsk) return refuse("step_passed");
      throw new Error("cancellation request was neither inserted nor found");
    }
    emitEvent("cancellation.requested", { requestId: id, kind: supported ? "supported" : "exception", via: "staff" });
    const status = supported ? await sendCancel(id, facts.booking!.id, eligibility) : "exception_open";
    return answer({ id, status, eligibility }, true);
  }

  /** The manual request (doc 32) staff name by its order; null for any other row. */
  async function manualRequest(input: { orderId: string; requestId: string }) {
    const row = await prisma.cancellationRequest.findFirst({ where: { id: input.requestId, orderId: input.orderId, kind: "supported" }, select: { id: true, orderId: true, orderItemId: true, supplierBookingId: true, status: true, eligibility: true } });
    if (!row?.supplierBookingId || !readManualLock(row.eligibility)) return null;
    return { ...row, supplierBookingId: row.supplierBookingId };
  }

  /** Who did what to a manual request: on the request, and on the booking file of a Desk item. Ids and codes only. */
  async function auditManual(tx: Tx, actor: Actor, action: "order.cancel_supplier_cancelled" | "order.cancel_supplier_refused", row: NonNullable<Awaited<ReturnType<typeof manualRequest>>>, fields: string[]): Promise<void> {
    await auditFieldChanges(actor, action, { type: "cancellation_request", id: row.id }, { fields, ids: { orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId } }, tx);
    const item = await tx.orderItem.findUniqueOrThrow({ where: { id: row.orderItemId }, select: { fulfilmentOrigin: true } });
    if (isDeskItem(item)) await auditDeskFile(tx, actor, action === "order.cancel_supplier_refused" ? "desk.supplier_refused_cancel" : "desk.supplier_cancelled", row.orderId, { orderItemId: row.orderItemId, requestId: row.id });
  }

  /**
   * "Check with TravelDesk" (doc 32): one read of the booking of an open
   * manual request, for any order. Only when TravelDesk shows that booking
   * cancelled is it marked so (`checkCancelledByHand`, which holds every
   * rule); the progress step then opens the refund, once what TravelDesk
   * returns is recorded. Any other answer changes nothing. The permissions of
   * a staff cancel.
   */
  async function checkManual(actor: Actor, input: { orderId: string; requestId: string }): Promise<ManualCheckResult> {
    namedStaff(actor, true);
    return readManual(actor, await manualRequest(input));
  }

  /** The read behind both staff answers, with the booking marked and audited when TravelDesk shows it cancelled. */
  async function readManual(actor: Actor, row: Awaited<ReturnType<typeof manualRequest>>): Promise<ManualCheckResult> {
    const facts = row ? (await loadCancellationFacts(row.orderId)).get(row.orderItemId) : undefined;
    if (!row || !facts) return { ok: false, reason: "not_found" };
    const engine = deps.handCancelDeps();
    const outcome = engine
      ? await supplierBookingService.checkCancelledByHand(row.id, { now: deps.now, ...engine }, (tx) => auditManual(tx, actor, "order.cancel_supplier_cancelled", row, ["attentionRequiredAt"]))
      : "not_configured";
    emitEvent("cancellation.manual_checked", { requestId: row.id, outcome });
    return { ok: true, outcome, ...(await manualReturn(row.id, facts)) };
  }

  /** Read after TravelDesk has answered: the share can be recorded, or the refund started, in the meantime. */
  async function manualReturn(requestId: string, facts: { payableMinor: bigint | null; currency: Currency }): Promise<ManualReturn> {
    const { status, eligibility } = await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: requestId }, select: { status: true, eligibility: true } });
    const refund = status === "requested" ? null : ["refund_pending", "refunded"].includes(status) ? "started" : "not_here";
    return { maxPercent: readManualLock(eligibility)?.percent ?? null, returnedPercent: readReturned(eligibility), refundMinor: requestRefundMinor(eligibility, facts.payableMinor)?.toString() ?? null, currency: facts.currency, ...(refund ? { refund } : {}) };
  }

  /**
   * "TravelDesk returns N%" (owner's rule, 26 December 2026): what the client
   * gets back, 0 up to the most this request can pay. For any order, with the
   * permissions of a staff cancel. The refund opens only after this
   * (`openItemRefund`, which locks the same row first, so the two never pass
   * each other), and until then the percent can be changed. It says nothing
   * about whether TravelDesk cancelled: that is `checkManual`.
   *
   * Also when the refund was refused before one was opened (`refund_failed` with
   * no refund): staff then refund at the payment provider, and the record says how
   * much. The status stays and nothing is sent. A 0 there also ends the request
   * as `openItemRefund` does, when the provider, read just now, shows that no
   * money went back on the payment. Otherwise it is recorded all the same, so
   * nobody refunds the earlier share, and `heldBy` says why it is still open.
   */
  async function recordReturned(actor: Actor, input: { orderId: string; requestId: string; percent: number; evidence: string }): Promise<RecordReturnedResult> {
    const staffId = namedStaff(actor, true);
    const { percent } = input;
    if (!Number.isInteger(percent) || percent < 0) throw Errors.validation({ percent: "Enter a whole number, 0 or more" });
    const row = await manualRequest(input);
    const facts = row ? (await loadCancellationFacts(row.orderId)).get(row.orderItemId) : undefined;
    if (!row || !facts) return { ok: false, reason: "not_found" };
    const now = deps.now();
    // Over the network, so before the transaction. A request that fails only after this read was not read for.
    const wait = percent === 0 && row.status === "refund_failed" ? await manualRefundWait(row.orderItemId) : "refund_provider_unreadable";
    let ended = false;
    const result = await prisma.$transaction(async (tx): Promise<RecordReturnedResult> => {
      const [locked] = await tx.$queryRaw<{ status: string; reason_code: string | null; refund_id: string | null; eligibility: Prisma.JsonObject }[]>`SELECT "status", "reason_code", "refund_id", "eligibility" FROM "cancellation_requests" WHERE "id" = ${row.id}::uuid FOR UPDATE`;
      const failed = locked?.status === "refund_failed";
      if (failed && locked.refund_id) return { ok: false, reason: "failed_refund" };
      if (!locked || !(failed || locked.status === "requested")) return { ok: false, reason: locked && ["refund_pending", "refunded"].includes(locked.status) ? "started" : "ended" };
      const max = readManualLock(locked.eligibility)?.percent;
      if (!max) return { ok: false, reason: "lock_unreadable" };
      if (percent > max) return { ok: false, reason: "too_high", max };
      const zero = failed && percent === 0;
      const heldBy = zero ? await zeroHeldBy(tx, row.orderItemId, wait) : null;
      const ends = zero && !heldBy;
      const eligibility = { ...locked.eligibility, ...returnedSnapshot(percent, staffId, now) };
      const recorded: RecordReturnedResult = { ok: true, returnedPercent: percent, refundMinor: requestRefundMinor(eligibility, facts.payableMinor)?.toString() ?? null, currency: facts.currency, ...(heldBy ? { heldBy } : {}) };
      const previous = readReturned(locked.eligibility);
      if (previous === percent && !ends) return recorded;
      // A flag that only asked for this record is over.
      const asked = locked.reason_code === RETURN_NOT_RECORDED_REASON;
      await tx.cancellationRequest.update({ where: { id: row.id }, data: { eligibility, updatedAt: now, ...(asked ? { attentionRequiredAt: null, reasonCode: null } : {}) } });
      await auditFieldChanges(
        actor,
        "order.cancel_supplier_return_recorded",
        { type: "cancellation_request", id: row.id },
        {
          fields: ["eligibility", ...(asked ? ["attentionRequiredAt", "reasonCode"] : [])],
          ids: { orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId },
          counts: { returnedPercent: percent, maxPercent: max, previousPercent: previous },
          hashes: { evidenceHash: evidenceHashOf(input.evidence) },
        },
        tx,
      );
      if (isDeskItem(facts)) await auditDeskFile(tx, actor, "desk.supplier_return_recorded", row.orderId, { orderItemId: row.orderItemId, requestId: row.id, returnedPercent: String(percent) });
      if (ends) {
        await endWithNothing(tx, row, await sentInFullBefore(tx, row, eligibility), now);
        ended = true;
      }
      return recorded;
    }, TX_OPTIONS);
    if (ended) emitEvent("cancellation.closed_no_refund", { requestId: row.id });
    return result;
  }

  /** What keeps a record of 0 from ending its failed request by itself; null: nothing. `wait`: what `manualRefundWait` just said. Locks the payment. */
  async function zeroHeldBy(tx: Tx, orderItemId: string, wait: RefundWaitReason | null): Promise<ZeroHeldBy | null> {
    const saga = await sagaPaymentForItem(tx, orderItemId);
    // No payment to read: trying again does not help either.
    if (!saga?.paymentId) return "provider_mismatch";
    await lockPayment(tx, saga.paymentId);
    if (wait === "refund_waits_for_other" || (await otherRefundOpen(tx, saga.paymentId))) return "refund_open";
    if (wait) return wait === REFUND_MISMATCH_REASON ? "provider_mismatch" : "provider_unread";
    // Also a refund Outly made for this item that no other request names.
    const own = await tx.refund.count({ where: { orderItemId, status: "succeeded", cancellationRequest: null } });
    return own > 0 || (await refundedOutsideOutlyMinor(tx, saga.paymentId)) > 0n ? "money_back" : null;
  }

  /**
   * `close_refund_failed` on a record of 0: the same ending as `recordReturned`, after the privileged approval and
   * `refundCloseProof`. False, and nothing is written, while another refund of the payment is open. Call it with the
   * request locked, in the caller's transaction.
   */
  async function closeWithNothing(tx: Tx, requestId: string, now: Date): Promise<boolean> {
    const row = await tx.cancellationRequest.findUniqueOrThrow({ where: { id: requestId }, select: { id: true, orderId: true, orderItemId: true, supplierBookingId: true, eligibility: true } });
    const saga = await sagaPaymentForItem(tx, row.orderItemId);
    if (saga?.paymentId) {
      await lockPayment(tx, saga.paymentId);
      if (await otherRefundOpen(tx, saga.paymentId)) return false;
    }
    await endWithNothing(tx, row, await sentInFullBefore(tx, row, row.eligibility), now);
    return true;
  }

  /** Ends a manual request whose record is 0: the booking is cancelled and no refund is due. Call with its row locked. `sentInFull`: `sentInFullBefore`. */
  async function endWithNothing(tx: Tx, row: { id: string; orderId: string; orderItemId: string; supplierBookingId: string | null }, sentInFull: ShortRefundRow | null, now: Date): Promise<void> {
    await tx.cancellationRequest.update({ where: { id: row.id }, data: { status: "refused", reasonCode: CANCELLED_NO_REFUND_REASON, closedAt: now, attentionRequiredAt: null, updatedAt: now } });
    await auditFieldChanges(SYSTEM_ACTOR, "order.cancel_closed_no_refund", { type: "cancellation_request", id: row.id }, { fields: ["attentionRequiredAt", "closedAt", "reasonCode", "status"], ids: { orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId }, codes: { reasonCode: CANCELLED_NO_REFUND_REASON } }, tx);
    await auditDeskItem(tx, "desk.cancel_closed_no_refund", row);
    await revokeCheckoutAccessIfOrderEnded(tx, row.orderId, now);
    if (sentInFull) await flagShortRefund(tx, sentInFull, now, { onRequest: false });
  }

  /**
   * The read `close_manual_request` makes right before it is applied: the same as `checkManual`, so a booking TravelDesk
   * shows cancelled is marked and stays with its request. The caller (ops-queue.service.ts) holds the privileged approval.
   */
  async function readForClose(actor: Actor, input: { orderId: string; requestId: string }): Promise<ManualCheckResult> {
    return readManual(actor, await manualRequest(input));
  }

  /**
   * What lets `close_refund_failed` close this request now, or null. `provider`: the provider's total covers it
   * (`refundSettledElsewhere`). `evidence`: it ended because its payment cannot be matched here
   * (`REFUND_MISMATCH_REASON`) and a read just now says the same, so no total will ever show; the staff evidence and
   * the approval stand in for it. Once the payment can be read again, only the total counts.
   *
   * A record of 0 is never `provider`: no refund is due, so no total covers it. It is `evidence` when the read just now
   * does not match, or shows money that went back on the payment: only a person can say what that money was for. With
   * nothing back, recording the 0 again ends it (`recordReturned`).
   *
   * Reads the provider: call it outside a transaction.
   */
  async function refundCloseProof(requestId: string): Promise<"provider" | "evidence" | null> {
    const row = await prisma.cancellationRequest.findUnique({ where: { id: requestId }, select: { orderItemId: true, reasonCode: true, eligibility: true } });
    // A process that never set its gateways up has none for any payment; that says nothing about this one.
    const setUp = deps.gateways !== paymentGateways || paymentGatewaysWired();
    if (row && readReturned(row.eligibility) === 0) {
      if (!setUp) return null;
      const wait = await manualRefundWait(row.orderItemId);
      const heldBy = await prisma.$transaction((tx) => zeroHeldBy(tx, row.orderItemId, wait), TX_OPTIONS);
      return heldBy === "provider_mismatch" || heldBy === "money_back" ? "evidence" : null;
    }
    if (row?.reasonCode === REFUND_MISMATCH_REASON && readManualLock(row.eligibility)) {
      const saga = await sagaPaymentForItem(prisma, row.orderItemId);
      if (saga?.paymentId && setUp && (await syncRefundedAtProvider(deps.gateways, saga.paymentId)).state === "mismatch") return "evidence";
    }
    return (await refundSettledElsewhere(prisma, requestId)) ? "provider" : null;
  }

  /**
   * "TravelDesk refused" (doc 32): ends an open manual request `refused`. The
   * booking stands and no money moves. TravelDesk is read once first, exactly
   * as `checkManual` does: a booking it shows cancelled is handled as there,
   * and only a clear "still booked" ends the request. Then the request and the
   * booking are locked, in the order `checkCancelledByHand` takes them, so a
   * refusal and a check that finds the booking cancelled never both win:
   * whichever commits first, the other sees it. A second press answers ok.
   */
  async function refuseManual(actor: Actor, input: { orderId: string; requestId: string }): Promise<ManualRefusalResult> {
    namedStaff(actor, true);
    const row = await manualRequest(input);
    /** The answer to a repeated press. */
    const already: ManualRefusalResult = { ok: true, outcome: "refused", created: false };
    const refusedBefore = async () => (await prisma.cancellationRequest.count({ where: { id: input.requestId, status: "refused", reasonCode: MANUAL_REFUSED_REASON } })) > 0;
    if (row && (await refusedBefore())) return already;
    const read = await readManual(actor, row);
    if (!row || !read.ok) return { ok: false, reason: "not_found" };
    const goesAhead: ManualRefusalResult = { ...read, outcome: "cancelled" };
    if (read.outcome === "cancelled") return goesAhead;
    // Another press may have ended it while this one was reading.
    if (read.outcome === "not_open") return (await refusedBefore()) ? already : { ok: false, reason: "not_open" };
    if (read.outcome !== "still_booked") return { ok: false, reason: "unclear", check: read.outcome };
    const now = deps.now();
    const result = await prisma.$transaction(async (tx): Promise<ManualRefusalResult> => {
      const [locked] = await tx.$queryRaw<{ status: string; reason_code: string | null }[]>`SELECT "status", "reason_code" FROM "cancellation_requests" WHERE "id" = ${row.id}::uuid FOR UPDATE`;
      if (locked?.status === "refused" && locked.reason_code === MANUAL_REFUSED_REASON) return already;
      if (locked?.status !== "requested") return locked && ["refund_pending", "refund_failed", "refunded"].includes(locked.status) ? goesAhead : { ok: false, reason: "not_open" };
      if (!(await lockConfirmed(tx, row.supplierBookingId))) {
        const booking = await tx.supplierBooking.findUnique({ where: { id: row.supplierBookingId }, select: { state: true } });
        return booking?.state === "cancelled" ? goesAhead : { ok: false, reason: "not_open" };
      }
      await tx.cancellationRequest.update({ where: { id: row.id }, data: { status: "refused", reasonCode: MANUAL_REFUSED_REASON, closedAt: now, attentionRequiredAt: null, updatedAt: now } });
      await auditManual(tx, actor, "order.cancel_supplier_refused", row, ["attentionRequiredAt", "closedAt", "reasonCode", "status"]);
      return { ok: true, outcome: "refused", created: true };
    }, TX_OPTIONS);
    if (result.ok && result.outcome === "refused" && result.created) emitEvent("cancellation.refused", { requestId: row.id });
    // It moved on while this press was reading, so what it pays back is read again.
    const facts = result === goesAhead ? (await loadCancellationFacts(row.orderId)).get(row.orderItemId) : undefined;
    return facts ? { ...goesAhead, ...(await manualReturn(row.id, facts)) } : result;
  }

  type Row = {
    id: string;
    orderId: string;
    orderItemId: string;
    supplierBookingId: string | null;
    status: string;
    refundId: string | null;
    attentionRequiredAt: Date | null;
    reasonCode: string | null;
    createdAt: Date;
    updatedAt: Date;
    eligibility: unknown;
    requestedVia: string;
  };

  /**
   * R-B5-17: whether staff already cleared this very reason. Every automatic
   * flag below writes its reason code together with `attentionRequiredAt`, and
   * nothing but a privileged staff clear (ops-queue.service.ts) sets the flag
   * back to null while keeping the code. So an unflagged open request whose
   * code equals the reason found now was cleared by staff for that reason, and
   * the tick does not raise it again. A different reason (for example the
   * deadline coming close after a `cancel_stuck` clear) flags it again.
   */
  function clearedByStaff(row: Row, reason: string): boolean {
    return row.attentionRequiredAt === null && row.reasonCode === reason;
  }

  /** Flags an open request for staff with a reason code, unless already flagged or staff cleared that reason (R-B5-17). */
  async function flag(row: Row, reason: string, now: Date, where: Prisma.CancellationRequestWhereInput = {}): Promise<boolean> {
    if (row.attentionRequiredAt || clearedByStaff(row, reason)) return false;
    const r = await prisma.cancellationRequest.updateMany({
      where: { id: row.id, closedAt: null, attentionRequiredAt: null, ...where },
      data: { attentionRequiredAt: now, reasonCode: reason },
    });
    return r.count === 1;
  }

  /**
   * Why a request still waiting on the operator needs a human now, or null
   * (R-B5-1): close to the free-cancellation deadline or the activity start,
   * older than `CANCEL_STUCK_AFTER_MS`, or (booking still `confirmed`) no
   * cancel job queued or running for its booking, so nothing will send it
   * (`handToStaff` takes it over a little later).
   *
   * A manual request (doc 32) has no cancel job and is meant to wait for our
   * team, so neither of those two applies: it was flagged when it was made,
   * and is flagged again only near the end of its own step or the start. Its
   * free-cancellation deadline is already over and says nothing here, and nor
   * does a step that was over when the request was made (`dueStep`).
   *
   * The start has its own code, read first: staff who cleared the deadline
   * alert are still told when the activity is about to begin.
   */
  async function stuckReason(row: Row, bookingState: string, now: Date): Promise<string | null> {
    const snap = (row.eligibility && typeof row.eligibility === "object" ? row.eligibility : {}) as { freeCancellationUntilUtc?: unknown; serviceStartUtc?: unknown };
    const lock = readManualLock(row.eligibility);
    const near = (v: unknown) => typeof v === "string" && Date.parse(v) - now.getTime() <= CANCEL_DEADLINE_MARGIN_MS;
    if (near(snap.serviceStartUtc)) return "cancel_near_start";
    const deadline = lock ? lock.stepUntilUtc : snap.freeCancellationUntilUtc;
    const overWhenMade = lock?.stepUntilUtc && Date.parse(lock.stepUntilUtc) <= row.createdAt.getTime();
    if (!overWhenMade && near(deadline)) return "cancel_near_deadline";
    if (lock) return lock.percent === null ? "refund_lock_unreadable" : null;
    if (now.getTime() - row.createdAt.getTime() >= CANCEL_STUCK_AFTER_MS) return "cancel_stuck";
    if (bookingState === "confirmed" && row.supplierBookingId) {
      const job = await prisma.supplierJob.findFirst({ where: { supplierBookingId: row.supplierBookingId, kind: "cancel", status: { in: ["queued", "running"] } }, select: { id: true } });
      if (!job) return "cancel_job_missing";
    }
    return null;
  }

  async function escalateIfStuck(row: Row, bookingState: string): Promise<void> {
    if (row.attentionRequiredAt) return;
    const now = deps.now();
    const reason = await stuckReason(row, bookingState, now);
    if (!reason) return;
    if (await flag(row, reason, now, { status: { in: WAITING_ON_OPERATOR } })) emitEvent("cancellation.stuck", { requestId: row.id, reason }, "warn");
  }

  /**
   * Closes a request `refunded` and, in the same transaction, ends the order's
   * checkout download grant when that was its last open item (batch 3
   * review). A failure rolls both back, so the next tick redoes both. True
   * when this call closed it.
   */
  async function closeRefunded(row: Row, from: "refund_pending" | "refund_failed", now: Date): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const r = await tx.cancellationRequest.updateMany({ where: { id: row.id, status: from }, data: { status: "refunded", closedAt: now, updatedAt: now } });
      if (r.count) await revokeCheckoutAccessIfOrderEnded(tx, row.orderId, now);
      return r.count === 1;
    }, TX_OPTIONS);
  }

  /**
   * R-B5-2 (partial): a `refund_failed` request whose refund later succeeded
   * (the provider settled it after all) is closed `refunded`; otherwise it
   * keeps its attention for staff. No new money path: a refund made another
   * way is closed by the staff resolution `close_refund_failed`
   * (ops-queue.service.ts), which checks the provider's refunded total.
   */
  async function recheckFailed(row: Row): Promise<CancellationRequestStatus> {
    const now = deps.now();
    const refund = row.refundId ? await prisma.refund.findUnique({ where: { id: row.refundId }, select: { status: true } }) : null;
    if (refund?.status === "succeeded") {
      if (await closeRefunded(row, "refund_failed", now)) emitEvent("cancellation.refunded", { requestId: row.id });
      return "refunded";
    }
    // Still not settled. The write moves `updatedAt` past the refund's, so this row is read again only after its
    // refund changes once more (R-B5-18). The flag is raised unless staff cleared it (R-B5-17): attention set at the
    // failure is cleared only by staff, who already know.
    await prisma.cancellationRequest.updateMany({
      where: { id: row.id, status: "refund_failed", closedAt: null },
      data: row.attentionRequiredAt || row.reasonCode ? { updatedAt: now } : { updatedAt: now, attentionRequiredAt: now, reasonCode: "refund_failed" },
    });
    return "refund_failed";
  }

  /**
   * Ends a supported request whose operator cancellation is verified: opens
   * the item's refund in one transaction with the row. The full payable, or
   * for a manual request the percent TravelDesk returns. This is the one place
   * every such refund passes, so the owner's rule is held here, on the locked
   * row: without a record no refund opens, the request waits and staff are
   * told once; a record of 0 ends it with nothing refunded. A lock that cannot
   * be read opens nothing and tells staff.
   *
   * A manual request also opens nothing when money already went back outside
   * Outly (the provider's dashboard, for any item of the payment): at half or
   * less the payment still has room for a second refund, so the cap would not
   * stop it. Staff settle it with `close_refund_failed`.
   *
   * The recorded total alone is not trusted for that, since a webhook can be
   * late or lost: the provider is read first (`manualRefundWait`), outside the
   * transaction. Then everything is checked again with the payment locked, so
   * a webhook that lands after our read still counts. While another refund of
   * the payment is open it waits, because that one could hide an equal refund
   * made outside.
   */
  async function openItemRefund(row: Row): Promise<CancellationRequestStatus> {
    const now = deps.now();
    // Only a refund that will be made needs the provider's answer.
    const toRefund = Boolean(readReturned(row.eligibility));
    if (toRefund) {
      const wait = await manualRefundWait(row.orderItemId);
      if (wait) return refundWaits(row, wait);
    }
    const outcome = await prisma.$transaction(async (tx): Promise<{ refundId: string } | { refusal: string } | { wait: RefundWaitReason } | { unrecorded: boolean } | { nothing: true } | null> => {
      const [locked] = await tx.$queryRaw<{ status: string; reason_code: string | null; eligibility: unknown }[]>`SELECT "status", "reason_code", "eligibility" FROM "cancellation_requests" WHERE "id" = ${row.id}::uuid FOR UPDATE`;
      if (!locked || !["requested", "cancelling", "cancel_unverified"].includes(locked.status)) return null;
      const saga = await sagaPaymentForItem(tx, row.orderItemId);
      const item = await tx.orderItem.findUniqueOrThrow({
        where: { id: row.orderItemId },
        select: { fulfilmentOrigin: true, chargedCurrency: true, chargedAmountMinor: true, discountAllocMinor: true, taxAllocMinor: true, order: { select: { currency: true } } },
      });
      const amount = requestRefundMinor(locked.eligibility, itemPayableMinor(item));
      const staffId = staffRequester(row);
      const lock = readManualLock(locked.eligibility);
      const returned = readReturned(locked.eligibility);
      if (lock?.percent && returned === null) {
        // The same code: told already, also when staff cleared the flag since.
        if (locked.reason_code === RETURN_NOT_RECORDED_REASON) return { unrecorded: false };
        await tx.cancellationRequest.update({ where: { id: row.id }, data: { reasonCode: RETURN_NOT_RECORDED_REASON, attentionRequiredAt: row.attentionRequiredAt ?? now, updatedAt: now } });
        return { unrecorded: true };
      }
      // Recorded after this row was read: the provider was not asked yet, so the next run opens it.
      if (returned && !toRefund) return null;
      const sentInFull = await sentInFullBefore(tx, row, locked.eligibility);
      if (returned === 0) {
        await endWithNothing(tx, row, sentInFull, now);
        return { nothing: true };
      }
      if (lock?.percent && saga?.paymentId) {
        await lockPayment(tx, saga.paymentId);
        if (await otherRefundOpen(tx, saga.paymentId)) return { wait: "refund_waits_for_other" };
      }
      let result: { refundId: string } | { refusal: string };
      if (lock?.percent === null) {
        result = { refusal: "refund_lock_unreadable" };
      } else if (!saga?.paymentId || !amount) {
        result = { refusal: "refund_payment_not_refundable" };
      } else if (lock && (await refundedOutsideOutlyMinor(tx, saga.paymentId)) > 0n) {
        result = { refusal: REFUND_OUTSIDE_REASON };
      } else {
        try {
          const opened = await openRefund(tx, {
            paymentId: saga.paymentId,
            orderId: row.orderId,
            orderItemId: row.orderItemId,
            kind: "refund",
            reason: "customer_cancellation",
            requestedBy: staffId,
            amountMinor: amount,
            currency: item.chargedCurrency ?? item.order.currency,
            supplierBookingId: row.supplierBookingId,
            outlyFunded: false,
          });
          result = { refundId: opened.refundId };
        } catch (e) {
          if (!(e instanceof RefundRefused)) throw e;
          result = { refusal: `refund_${e.reason}` };
        }
      }
      if ("refundId" in result) {
        // A flag that only said this refund was waiting is over, and so is its code: a mismatch seen from here on is a new one.
        const waited = (REFUND_WAIT_REASONS as readonly (string | null)[]).includes(locked.reason_code);
        await tx.cancellationRequest.update({ where: { id: row.id }, data: { status: "refund_pending", refundId: result.refundId, updatedAt: now, ...(waited ? { attentionRequiredAt: null, reasonCode: null } : {}) } });
        // Staff requests only (doc 31 §2.13): the booking tick opens the refund; `requestedBy` says who asked.
        if (staffId) {
          await auditFieldChanges(SYSTEM_ACTOR, "order.cancel_refund_opened", { type: "cancellation_request", id: row.id }, { fields: ["refundId", "status"], ids: { orderId: row.orderId, orderItemId: row.orderItemId, refundId: result.refundId, requestedBy: staffId } }, tx);
        }
        if (isDeskItem(item)) {
          await auditDeskFile(tx, SYSTEM_ACTOR, "desk.refund_opened", row.orderId, { orderItemId: row.orderItemId, requestId: row.id, refundId: result.refundId, ...(staffId ? { requestedBy: staffId } : {}) });
        }
      } else {
        await tx.cancellationRequest.update({ where: { id: row.id }, data: { status: "refund_failed", reasonCode: result.refusal, attentionRequiredAt: row.attentionRequiredAt ?? now, updatedAt: now } });
      }
      // Staff found it cancelled before a late read did: the first, full cancel may be the one that landed. Also when the
      // refund was refused, since staff can then close the request at its lower percent.
      if (sentInFull) await flagShortRefund(tx, sentInFull, now);
      return result;
    }, TX_OPTIONS);
    if (!outcome) return ((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } })).status as CancellationRequestStatus);
    if ("wait" in outcome) return refundWaits(row, outcome.wait);
    if ("unrecorded" in outcome) {
      if (outcome.unrecorded) emitEvent("cancellation.stuck", { requestId: row.id, reason: RETURN_NOT_RECORDED_REASON }, "warn");
      return row.status as CancellationRequestStatus;
    }
    if ("nothing" in outcome) {
      emitEvent("cancellation.closed_no_refund", { requestId: row.id });
      return "refused";
    }
    if ("refusal" in outcome) {
      emitEvent("cancellation.refund_refused", { requestId: row.id, reason: outcome.refusal }, "error");
      return "refund_failed";
    }
    emitEvent("cancellation.refund_opened", { requestId: row.id, refundId: outcome.refundId });
    return followRefund({ ...row, status: "refund_pending", refundId: outcome.refundId });
  }

  /** Whether a refund on this payment is still under way. The asking request has none of its own yet. */
  async function otherRefundOpen(db: Db, paymentId: string): Promise<boolean> {
    return (await db.refund.count({ where: { paymentId, status: { in: ["requested", "accepted", "unknown"] } } })) > 0;
  }

  /** What a manual refund must wait for before it may open; null: nothing, and the provider's refunded total is recorded. */
  async function manualRefundWait(orderItemId: string): Promise<RefundWaitReason | null> {
    const saga = await sagaPaymentForItem(prisma, orderItemId);
    if (!saga?.paymentId) return null;
    if (await otherRefundOpen(prisma, saga.paymentId)) return "refund_waits_for_other";
    const read = await syncRefundedAtProvider(deps.gateways, saga.paymentId);
    return read.state === "ok" ? null : read.state === "mismatch" ? REFUND_MISMATCH_REASON : "refund_provider_unreadable";
  }

  /**
   * Leaves the request as it is for the next tick, and tells staff once the client has waited `CANCEL_STUCK_AFTER_MS`
   * since the cancellation. The booking is cancelled, so an older code on the row (why it waited for TravelDesk) is
   * replaced. A payment that still does not match a day after that was first written on the row ends the request
   * `refund_failed`, where staff can settle it. An outage in between proves nothing either way and does not restart the day.
   */
  async function refundWaits(row: Row, reason: RefundWaitReason): Promise<CancellationRequestStatus> {
    const now = deps.now();
    const booking = row.supplierBookingId ? await prisma.supplierBooking.findUnique({ where: { id: row.supplierBookingId }, select: { cancelledAt: true } }) : null;
    const since = booking?.cancelledAt ?? row.createdAt;
    const waited = now.getTime() - since.getTime();
    const waiting = { id: row.id, closedAt: null, status: { in: WAITING_ON_OPERATOR } } satisfies Prisma.CancellationRequestWhereInput;
    if (reason === REFUND_MISMATCH_REASON && row.reasonCode === reason && now.getTime() - row.updatedAt.getTime() >= REFUND_MISMATCH_ENDS_AFTER_MS) {
      const ended = await prisma.$transaction(async (tx) => {
        // Only the row as it was read: a new record of what TravelDesk returns starts the day again, and a 0 must end it as nothing refunded.
        // The column keeps microseconds and a Date does not, so its millisecond is matched.
        const asRead = { ...waiting, reasonCode: row.reasonCode, updatedAt: { gte: row.updatedAt, lt: new Date(row.updatedAt.getTime() + 1) } };
        const done = await tx.cancellationRequest.updateMany({ where: asRead, data: { status: "refund_failed", attentionRequiredAt: row.attentionRequiredAt ?? now, updatedAt: now } });
        // Staff can now close it at its lower percent, so they learn of a full cancel sent before it, as in `openItemRefund`.
        // Only the booking says so: the request keeps the mismatch code, which is what lets it be closed (`refundCloseProof`).
        const percent = readManualLock(row.eligibility)?.percent;
        if (done.count && percent && percent < 100 && row.supplierBookingId && (await fullCancelSentBefore(tx, row.supplierBookingId))) {
          await flagShortRefund(tx, { ...row, supplierBookingId: row.supplierBookingId }, now, { onRequest: false });
        }
        return done.count > 0;
      }, TX_OPTIONS);
      if (ended) emitEvent("cancellation.refund_refused", { requestId: row.id, reason }, "error");
      return ended ? "refund_failed" : (row.status as CancellationRequestStatus);
    }
    // The same code: raised already, or raised and cleared by staff.
    const known = row.reasonCode === reason || (row.reasonCode === REFUND_MISMATCH_REASON && reason === "refund_provider_unreadable");
    if (waited >= CANCEL_STUCK_AFTER_MS && !known) {
      const raised = await prisma.cancellationRequest.updateMany({ where: waiting, data: { attentionRequiredAt: row.attentionRequiredAt ?? now, reasonCode: reason, updatedAt: now } });
      if (raised.count) emitEvent("cancellation.stuck", { requestId: row.id, reason }, "warn");
    }
    return row.status as CancellationRequestStatus;
  }

  async function followRefund(row: Row): Promise<CancellationRequestStatus> {
    if (!row.refundId) return row.status as CancellationRequestStatus;
    let status = (await prisma.refund.findUnique({ where: { id: row.refundId }, select: { status: true } }))?.status ?? "missing";
    if (deps.driveRefund && status !== "succeeded" && status !== "failed") status = await deps.driveRefund(row.refundId);
    const now = deps.now();
    if (status === "succeeded") {
      if (await closeRefunded(row, "refund_pending", now)) emitEvent("cancellation.refunded", { requestId: row.id });
      return "refunded";
    }
    if (status === "failed" || status === "missing") {
      const reasonCode = readManualLock(row.eligibility) ? await manualRefundFailure(row.refundId) : "refund_failed";
      const r = await prisma.cancellationRequest.updateMany({ where: { id: row.id, status: "refund_pending" }, data: { status: "refund_failed", reasonCode, attentionRequiredAt: row.attentionRequiredAt ?? now, updatedAt: now } });
      if (r.count) emitEvent("cancellation.refund_failed", { requestId: row.id }, "error");
      return "refund_failed";
    }
    return "refund_pending";
  }

  /** Why a manual request's refund failed: `drive` ends one it never sent when money already went back, or when the payment does not match here. */
  async function manualRefundFailure(refundId: string): Promise<string> {
    const refund = await prisma.refund.findUnique({ where: { id: refundId }, select: { paymentId: true, providerRefundId: true } });
    if (!refund || refund.providerRefundId) return "refund_failed";
    const read = await syncRefundedAtProvider(deps.gateways, refund.paymentId);
    if (read.state === "mismatch") return REFUND_MISMATCH_REASON;
    return (await refundedOutsideOutlyMinor(prisma, refund.paymentId)) > 0n ? REFUND_OUTSIDE_REASON : "refund_failed";
  }

  /** Moves one open supported request as far as the engine and the refund allow now; flags it when it is stuck. */
  async function advance(row: Row): Promise<CancellationRequestStatus> {
    if (row.status === "refund_pending") return followRefund(row);
    if (row.status === "refund_failed") return recheckFailed(row);
    if (!row.supplierBookingId) return row.status as CancellationRequestStatus;
    const booking = await prisma.supplierBooking.findUnique({ where: { id: row.supplierBookingId }, select: { state: true } });
    const state = booking?.state ?? "missing";
    const to = await step(row, state);
    // Once the booking is cancelled only its refund can wait, and `refundWaits` tells staff about that.
    if (state !== "cancelled" && WAITING_ON_OPERATOR.includes(to)) await escalateIfStuck(row, state);
    return to;
  }

  /**
   * An ordinary request whose booking is still `confirmed` with no cancel job
   * left: the call failed and a read shows it still booked, or the job died.
   * Nothing would ever move it again, and no second cancel is sent by itself.
   * So it becomes a manual request (doc 32) at 100%, flagged for staff:
   * "Check with TravelDesk", "TravelDesk refused" or the privileged close ends
   * it. Once it shows cancelled nobody can tell which cancel TravelDesk made,
   * so it too pays only what staff record. Null when it is not that case. The
   * booking is locked as for any manual request, so no API cancel passes it
   * (`startSend`).
   */
  async function handToStaff(row: Row, now: Date): Promise<CancellationRequestStatus | null> {
    if (now.getTime() - row.updatedAt.getTime() < CANCEL_HANDOVER_AFTER_MS) return null;
    const handed = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string; eligibility: Prisma.JsonObject }[]>`SELECT "status", "eligibility" FROM "cancellation_requests" WHERE "id" = ${row.id}::uuid FOR UPDATE`;
      if (locked?.status !== row.status || !(await lockConfirmed(tx, row.supplierBookingId!))) return false;
      if (await tx.supplierJob.count({ where: { supplierBookingId: row.supplierBookingId!, kind: "cancel", status: { in: ["queued", "running"] } } })) return false;
      const until = locked.eligibility.freeCancellationUntilUtc;
      const lock = manualLockSnapshot(100, typeof until === "string" ? until : null);
      await tx.cancellationRequest.update({
        where: { id: row.id },
        data: { status: "requested", eligibility: { ...locked.eligibility, ...lock, ...handedOverSnapshot(now) }, reasonCode: MANUAL_CANCEL_REASON, attentionRequiredAt: now, updatedAt: now },
      });
      await auditFieldChanges(SYSTEM_ACTOR, "order.cancel_handed_to_staff", { type: "cancellation_request", id: row.id }, { fields: ["attentionRequiredAt", "eligibility", "reasonCode", "status"], ids: { orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId }, counts: { refundPercent: 100 } }, tx);
      await auditDeskItem(tx, "desk.cancel_handed_to_staff", row);
      return true;
    }, TX_OPTIONS);
    if (!handed) return null;
    emitEvent("cancellation.stuck", { requestId: row.id, reason: MANUAL_CANCEL_REASON }, "warn");
    return "requested";
  }

  /** What the system did to a request, on the booking file of a Desk item. */
  async function auditDeskItem(tx: Tx, action: DeskFileAction, row: { id: string; orderId: string; orderItemId: string }): Promise<void> {
    const item = await tx.orderItem.findUniqueOrThrow({ where: { id: row.orderItemId }, select: { fulfilmentOrigin: true } });
    if (isDeskItem(item)) await auditDeskFile(tx, SYSTEM_ACTOR, action, row.orderId, { orderItemId: row.orderItemId, requestId: row.id });
  }

  /** One late read (`lateReadDue`), kept so that it is not made twice. Null when none is due or TravelDesk cannot be asked now. */
  async function lateRead(row: { id: string; supplierBookingId: string | null; eligibility: unknown; closedAt: Date | null }, now: Date, read: (engine: HandCancelDeps) => Promise<HandCancelCheck>): Promise<HandCancelCheck | null> {
    // Most requests never have one: no query for those.
    if (!row.supplierBookingId || !lateReadDue(row.eligibility, row.closedAt, [], now)) return null;
    if (!lateReadDue(row.eligibility, row.closedAt, await supplierBookingService.lateCancelReads(row.supplierBookingId), now)) return null;
    const engine = deps.handCancelDeps();
    let outcome: HandCancelCheck;
    try {
      outcome = engine ? await read({ now: deps.now, ...engine }) : "busy";
    } catch (error) {
      // Kept too, so a row that always fails waits its turn and does not use up every run.
      await supplierBookingService.recordLateCancelRead(row.supplierBookingId, "error", now);
      throw error;
    }
    if (outcome === "busy") return null;
    await supplierBookingService.recordLateCancelRead(row.supplierBookingId, outcome, now);
    emitEvent("cancellation.manual_checked", { requestId: row.id, outcome });
    return outcome;
  }

  /**
   * The late reads of the requests our team ended (refused or closed) while the
   * booking stood. When TravelDesk shows one cancelled, the first cancel landed
   * after all: our team gets a new request (`openAfterEnd`). A later cancel
   * TravelDesk refused under its policy does not end these reads.
   */
  async function readEnded(stop: () => boolean): Promise<void> {
    const now = deps.now();
    const rows = await prisma.$queryRaw<{ id: string; order_id: string; order_item_id: string; supplier_booking_id: string; eligibility: unknown; closed_at: Date }[]>`
      SELECT cr."id", cr."order_id", cr."order_item_id", cr."supplier_booking_id", cr."eligibility", cr."closed_at"
      FROM "cancellation_requests" cr JOIN "supplier_bookings" b ON b."id" = cr."supplier_booking_id" AND b."state" IN ('confirmed', 'cancel_refused')
      WHERE cr."kind" = 'supported' AND cr."status" = 'refused' AND cr."reason_code" IN (${MANUAL_REFUSED_REASON}, ${MANUAL_CLOSED_REASON})
        AND (cr."eligibility"->'handedOverAtUtc') IS NOT NULL
        AND (cr."closed_at" > ${new Date(now.getTime() - 3 * 86_400_000)} OR cr."eligibility"->>'serviceStartUtc' > ${now.toISOString()})
      ORDER BY cr."closed_at" ASC`;
    let made = 0;
    for (const r of rows) {
      if (made >= LATE_ENDED_MAX || stop()) return;
      const row = { id: r.id, orderId: r.order_id, orderItemId: r.order_item_id, supplierBookingId: r.supplier_booking_id, eligibility: r.eligibility, closedAt: r.closed_at };
      try {
        const outcome = await lateRead(row, now, async (engine) => {
          const seen = await supplierBookingService.cancelledSinceEnd(row.supplierBookingId, engine);
          // Before the read is kept: if this fails, the read is made again. Opens nothing for a booking no longer confirmed.
          if (seen === "cancelled") await openAfterEnd(row, now);
          return seen;
        });
        if (outcome) made++;
      } catch (error) {
        made++;
        emitEvent("cancellation.advance_failed", { requestId: row.id, reason: errorCode(error) }, "error");
      }
    }
  }

  /**
   * TravelDesk cancelled a booking after our team ended its request. The client
   * may have been told that it stands, so no refund starts by itself. A closed
   * request stays closed (the database refuses any change), so a new one is
   * opened with the same locked percent, flagged: staff record what TravelDesk
   * returns, and "Check with TravelDesk" marks the booking and lets the refund
   * go. It has no late reads, or they would mark it for staff, and it does not
   * take over what was recorded on the ended one (`withoutLateReads`).
   *
   * An item has one open request at a time, and TravelDesk made the full
   * cancel. So another open one (a question to our team, a later refund step)
   * is closed in the same transaction and gives way to the new one. Two stay:
   * one that waits at 100% as well is only flagged, and one with a refund
   * already opened, which `openItemRefund` flagged when it pays less.
   */
  async function openAfterEnd(row: { id: string; orderId: string; orderItemId: string; supplierBookingId: string }, now: Date): Promise<void> {
    const told = await prisma.$transaction(async (tx) => {
      // The request before the booking, the order every other writer takes them in.
      const [other] = await tx.$queryRaw<{ id: string; kind: string; refund_id: string | null; eligibility: unknown }[]>`
        SELECT "id", "kind", "refund_id", "eligibility" FROM "cancellation_requests" WHERE "order_item_id" = ${row.orderItemId}::uuid AND "closed_at" IS NULL FOR UPDATE`;
      if (other?.refund_id) return null;
      if (other && cancelMayHaveLanded(other.eligibility)) {
        await tx.cancellationRequest.updateMany({ where: { id: other.id, closedAt: null }, data: { attentionRequiredAt: now, reasonCode: CANCELLED_AFTER_END_REASON, updatedAt: now } });
        return other.id;
      }
      if (!(await lockConfirmed(tx, row.supplierBookingId))) return null;
      const ended = await tx.cancellationRequest.findUniqueOrThrow({ where: { id: row.id }, select: { requestedVia: true, eligibility: true } });
      const id = uuidv7();
      if (other) {
        await tx.cancellationRequest.update({ where: { id: other.id }, data: { status: other.kind === "exception" ? "exception_closed" : "refused", reasonCode: REPLACED_REASON, closedAt: now, attentionRequiredAt: null, updatedAt: now } });
        await auditFieldChanges(
          SYSTEM_ACTOR,
          "order.cancel_replaced",
          { type: "cancellation_request", id: other.id },
          { fields: ["attentionRequiredAt", "closedAt", "reasonCode", "status"], ids: { orderId: row.orderId, orderItemId: row.orderItemId, replacedByRequestId: id }, codes: { reasonCode: REPLACED_REASON } },
          tx,
        );
      }
      await tx.cancellationRequest.create({
        data: {
          id,
          orderId: row.orderId,
          orderItemId: row.orderItemId,
          supplierBookingId: row.supplierBookingId,
          kind: "supported",
          status: "requested",
          requestedVia: ended.requestedVia,
          eligibility: withoutLateReads(ended.eligibility as Prisma.InputJsonObject),
          reasonCode: CANCELLED_AFTER_END_REASON,
          attentionRequiredAt: now,
        },
      });
      await auditFieldChanges(SYSTEM_ACTOR, "order.cancel_opened_after_end", { type: "cancellation_request", id }, { fields: ["status"], ids: { orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId, endedRequestId: row.id } }, tx);
      await auditDeskItem(tx, "desk.cancelled_after_end", { ...row, id });
      return id;
    }, TX_OPTIONS);
    if (told) emitEvent("cancellation.stuck", { requestId: told, reason: CANCELLED_AFTER_END_REASON }, "warn");
  }

  /**
   * The request can pay less than 100%, but a full cancel of the same booking
   * had been sent before it and may be the one TravelDesk made. Nothing more
   * is paid by itself: staff ask TravelDesk what it returned in all. The
   * request says so, and the flag is on the booking: the request closes with
   * its refund, and then nobody could clear it there.
   */
  async function flagShortRefund(tx: Tx, row: ShortRefundRow, now: Date, { onRequest = true } = {}): Promise<void> {
    if (onRequest) await tx.cancellationRequest.updateMany({ where: { id: row.id, closedAt: null }, data: { reasonCode: SHORT_REFUND_REASON } });
    await supplierBookingService.flagShortRefund(tx, row.supplierBookingId, now);
    await auditFieldChanges(
      SYSTEM_ACTOR,
      "order.cancel_refund_short",
      { type: "cancellation_request", id: row.id },
      { fields: onRequest ? ["reasonCode"] : ["attentionRequiredAt"], ids: { orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId }, counts: { refundPercent: readReturned(row.eligibility) ?? 0, fullPercent: 100 } },
      tx,
    );
  }

  /** The request as `flagShortRefund` takes it, when it can pay less than 100% and a full cancel was sent before it; null otherwise. */
  async function sentInFullBefore(tx: Tx, row: { id: string; orderId: string; orderItemId: string; supplierBookingId: string | null }, eligibility: unknown): Promise<ShortRefundRow | null> {
    const percent = readManualLock(eligibility)?.percent;
    if (!percent || percent >= 100 || !row.supplierBookingId || !(await fullCancelSentBefore(tx, row.supplierBookingId))) return null;
    return { id: row.id, orderId: row.orderId, orderItemId: row.orderItemId, supplierBookingId: row.supplierBookingId, eligibility };
  }

  /** Whether our team ended an earlier request of this booking whose full cancel had been sent to TravelDesk. */
  async function fullCancelSentBefore(tx: Tx, supplierBookingId: string): Promise<boolean> {
    const ended = await tx.cancellationRequest.findMany({ where: { supplierBookingId, kind: "supported", status: "refused", reasonCode: { in: [MANUAL_REFUSED_REASON, MANUAL_CLOSED_REASON] } }, select: { eligibility: true } });
    return ended.some((r) => cancelMayHaveLanded(r.eligibility));
  }

  async function step(row: Row, state: string): Promise<CancellationRequestStatus> {
    const now = deps.now();
    const set = async (to: CancellationRequestStatus, extra: Prisma.CancellationRequestUpdateManyMutationInput = {}) => {
      if (to === row.status && !Object.keys(extra).length) return to;
      await prisma.cancellationRequest.updateMany({ where: { id: row.id, status: row.status }, data: { status: to, updatedAt: now, ...extra } });
      return to;
    };

    if (state === "cancelled") return openItemRefund(row);
    if (state === "cancel_refused") {
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.cancellationRequest.updateMany({ where: { id: row.id, status: row.status, closedAt: null }, data: { status: "refused", reasonCode: "cancel_refused", closedAt: now, updatedAt: now } });
        if (count !== 1) return;
        const item = await tx.orderItem.findUniqueOrThrow({ where: { id: row.orderItemId }, select: { fulfilmentOrigin: true } });
        if (isDeskItem(item)) await auditDeskFile(tx, SYSTEM_ACTOR, "desk.supplier_refused_cancel", row.orderId, { orderItemId: row.orderItemId, requestId: row.id });
      }, TX_OPTIONS);
      emitEvent("cancellation.refused", { requestId: row.id });
      return "refused";
    }
    if (readManualLock(row.eligibility)) {
      // Doc 32: never sent through the API. It waits for our team while the booking is live; any other state is for a human.
      if (state !== "confirmed") await flag(row, "cancel_needs_review", now, { status: row.status });
      // One that had an API cancel sent before: found cancelled now, it goes on as after a staff check.
      else
        await lateRead({ ...row, closedAt: null }, now, async (engine) => {
          const manual = await manualRequest({ orderId: row.orderId, requestId: row.id });
          return manual ? supplierBookingService.checkCancelledByHand(row.id, engine, (tx) => auditManual(tx, SYSTEM_ACTOR, "order.cancel_supplier_cancelled", manual, ["attentionRequiredAt"])) : "not_open";
        });
      return row.status as CancellationRequestStatus;
    }
    if (row.status === "requested") {
      // Not sent yet (the engine refused the first intake): try again while the booking can still be cancelled.
      if (state === "confirmed") return sendCancel(row.id, row.supplierBookingId!, row.eligibility);
      if (state === "cancelling" || state === "cancel_unverified") return set(state);
      return row.status as CancellationRequestStatus;
    }
    if (state === "cancel_unverified") return set("cancel_unverified");
    if (state === "outcome_unknown" || state === "not_found_unresolved") {
      // The engine is recovering an unknown cancel; staff are told (unless they cleared it, R-B5-17), the customer sees processing.
      const to = await set("cancel_unverified");
      await flag({ ...row, status: to }, "cancel_outcome_unknown", now);
      return to;
    }
    if (state === "cancelling") return set("cancelling");
    // The cancel job has not run yet, or was not sent and is queued again. Without a job it is for our team.
    if (state === "confirmed") return (await handToStaff(row, now)) ?? (row.status as CancellationRequestStatus);
    // Any other state (manual review, a vanished row) is for a human.
    await flag(row, "cancel_needs_review", now, { status: row.status });
    return row.status as CancellationRequestStatus;
  }

  /**
   * The progress step, run from the payments tick: the oldest open supported
   * requests first, then (in their own budget, so they never crowd out live
   * requests) the `refund_failed` ones that name a refund (R-B5-2) whose
   * refund changed since the request was last written (R-B5-18). A refund
   * that stays failed is not read again, so permanently failed rows never
   * use the budget or hide newer ones; a refund the provider later settles
   * (or any other change to it) brings its request back.
   *
   * Open manual requests (doc 32) come last, with a budget of their own in
   * rows and time (`manual`), so they never hold up the others. They take
   * turns by id from a stored cursor. Their `updatedAt` cannot give the turns:
   * a staff approval waiting on the row is void once it changes. Late reads of
   * requests our team ended (`readEnded`) use what is left of that time.
   */
  async function advanceOpen(opts: { max?: number; stop?: () => boolean; manual?: { max?: number; ms?: number } } = {}): Promise<{ visited: number; refunded: number; refused: number; failed: number }> {
    const select = { id: true, orderId: true, orderItemId: true, supplierBookingId: true, status: true, refundId: true, attentionRequiredAt: true, reasonCode: true, createdAt: true, updatedAt: true, eligibility: true, requestedVia: true } as const;
    const take = opts.max ?? 50;
    // First, because it is short and a run may stop early: a late cancel costs the client money.
    await warnClientAsks(() => Boolean(opts.stop?.()));
    const oldest = await prisma.$queryRaw<{ id: string }[]>`
      SELECT cr."id" FROM "cancellation_requests" cr
      WHERE cr."kind" = 'supported' AND cr."status" = ANY(${OPEN_SUPPORTED}::text[]) AND (${NOT_MANUAL_SQL})
      ORDER BY cr."updated_at" ASC, cr."id" ASC LIMIT ${take}`;
    const live = oldest.length
      ? await prisma.cancellationRequest.findMany({ where: { id: { in: oldest.map((c) => c.id) }, status: { in: OPEN_SUPPORTED } }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], select })
      : [];
    const changed = await prisma.$queryRaw<{ id: string }[]>`
      SELECT c."id" FROM "cancellation_requests" c JOIN "refunds" r ON r."id" = c."refund_id"
      WHERE c."kind" = 'supported' AND c."status" = 'refund_failed' AND c."closed_at" IS NULL AND r."updated_at" > c."updated_at"
      ORDER BY c."updated_at" ASC, c."id" ASC LIMIT ${take}`;
    const failed = changed.length
      ? await prisma.cancellationRequest.findMany({ where: { id: { in: changed.map((c) => c.id) }, status: "refund_failed" }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], select })
      : [];
    // `visited` counts the requests actually started (a time cap can stop early).
    const summary = { visited: 0, refunded: 0, refused: 0, failed: 0 };
    const visit = async (row: (typeof live)[number]) => {
      summary.visited++;
      try {
        const to = await advance(row);
        if (to === "refunded") summary.refunded++;
        else if (to === "refused") summary.refused++;
        else if (to === "refund_failed") summary.failed++;
      } catch (error) {
        // A code only: a database error message can quote row values (PRV-6).
        emitEvent("cancellation.advance_failed", { requestId: row.id, reason: errorCode(error) }, "error");
      }
    };
    for (const row of [...live, ...failed]) {
      // A time cap (the booking tick, review fix 1): no new request is started once it says so.
      if (opts.stop?.()) return summary;
      await visit(row);
    }
    if (opts.stop?.()) return summary;
    const until = performance.now() + (opts.manual?.ms ?? MANUAL_ADVANCE_MS);
    for (const id of await manualTurn(opts.manual?.max ?? MANUAL_ADVANCE_MAX)) {
      if (opts.stop?.() || performance.now() >= until) break;
      // Kept before the visit, so one that takes the whole run (or ends it) does not come first again.
      await prisma.setting.upsert({ where: { key: MANUAL_CURSOR_KEY }, create: { key: MANUAL_CURSOR_KEY, value: { after: id } }, update: { value: { after: id } } });
      const row = await prisma.cancellationRequest.findFirst({ where: { id, status: { in: OPEN_SUPPORTED } }, select });
      if (row) await visit(row);
    }
    await readEnded(() => Boolean(opts.stop?.()) || performance.now() >= until);
    return summary;
  }

  /**
   * A Desk client who asked our team waits for us, although they can cancel
   * online while it is free. Acting after that time costs the client money:
   * they then get only what TravelDesk returns, which may be nothing. Staff
   * are told `CANCEL_DEADLINE_MARGIN_MS` before the free time ends, and once
   * more when it has ended, also when the first flag was never cleared. Each is raised once: a staff clear keeps the reason code
   * (R-B5-17). Also raised when the system itself can no longer cancel
   * (`tickets_issued`, `payment_not_refundable`): then a manager must act by
   * hand, and time matters more. It cancels nothing and tells the client
   * nothing: `updated_at` stays, because the client's page shows it and the
   * refunds queue sorts by it.
   *
   * The latest deadlines come first, so old requests nobody can act on never
   * keep a new one waiting.
   */
  async function warnClientAsks(stop: () => boolean): Promise<void> {
    const now = deps.now();
    const at = now.toISOString();
    // An error here never holds up the cancellations themselves, nor one request the others; the next run warns again.
    const rows = await prisma.$queryRaw<{ id: string; order_id: string; order_item_id: string }[]>`
      SELECT cr."id", cr."order_id", cr."order_item_id"
      FROM "cancellation_requests" cr JOIN "order_items" i ON i."id" = cr."order_item_id" AND i."fulfilment_origin" = 'staff_desk'
      WHERE cr."kind" = 'exception' AND cr."status" = 'exception_open' AND cr."requested_via" IN ('customer', 'guest')
        AND cr."eligibility"->>'freeCancellationUntilUtc' <= ${new Date(now.getTime() + CANCEL_DEADLINE_MARGIN_MS).toISOString()}
        AND to_char(cr."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') < cr."eligibility"->>'freeCancellationUntilUtc'
        AND cr."eligibility"->>'serviceStartUtc' > ${at}
        AND cr."reason_code" IS DISTINCT FROM ${CLIENT_ASK_DEADLINE_PASSED_REASON}
        AND (cr."reason_code" IS DISTINCT FROM ${CLIENT_ASK_NEAR_DEADLINE_REASON} OR cr."eligibility"->>'freeCancellationUntilUtc' <= ${at})
      ORDER BY cr."eligibility"->>'freeCancellationUntilUtc' DESC, cr."id" ASC LIMIT ${CLIENT_ASK_WARN_MAX}`.catch((error: unknown) => {
      emitEvent("cancellation.advance_failed", { reason: errorCode(error) }, "error");
      return [];
    });
    for (const r of rows) {
      if (stop()) return;
      try {
        const facts = (await loadCancellationFacts(r.order_id)).get(r.order_item_id);
        // The request may be about an earlier booking of the item; then the staff cancel is not for it.
        if (!facts?.clientAskedAt) continue;
        const offer = evaluateCancellation(facts, now, "staff");
        const byHand = offer.kind === "not_eligible" && ["tickets_issued", "payment_not_refundable"].includes(offer.reason) && facts.booking?.bookingKind !== "ticket_only";
        if (offer.kind !== "eligible" && !(offer.kind === "partial" && offer.percent === 100) && !byHand) continue;
        const reason = now.getTime() < Date.parse(facts.policy?.freeCancellationUntilUtc ?? "") ? CLIENT_ASK_NEAR_DEADLINE_REASON : CLIENT_ASK_DEADLINE_PASSED_REASON;
        // Raw, because Prisma would move `updated_at`.
        const raised = await prisma.$executeRaw`
          UPDATE "cancellation_requests" SET "attention_required_at" = ${now}, "reason_code" = ${reason}
          WHERE "id" = ${r.id}::uuid AND "status" = 'exception_open'
            AND ("reason_code" IS NULL OR "reason_code" NOT IN (${reason}, ${CLIENT_ASK_DEADLINE_PASSED_REASON}))`;
        if (raised) emitEvent("cancellation.stuck", { requestId: r.id, reason }, "warn");
      } catch (error) {
        emitEvent("cancellation.advance_failed", { requestId: r.id, reason: errorCode(error) }, "error");
      }
    }
  }

  /** The next open manual requests by id after the last one visited, going round to the first again. */
  async function manualTurn(max: number): Promise<string[]> {
    const stored = (await prisma.setting.findUnique({ where: { key: MANUAL_CURSOR_KEY }, select: { value: true } }))?.value;
    const cursor = z.object({ after: z.uuid() }).safeParse(stored);
    const after = cursor.success ? cursor.data.after : "00000000-0000-0000-0000-000000000000";
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT cr."id" FROM "cancellation_requests" cr
      WHERE cr."kind" = 'supported' AND cr."status" = ANY(${OPEN_SUPPORTED}::text[]) AND NOT (${NOT_MANUAL_SQL})
      ORDER BY (cr."id" <= ${after}::uuid) ASC, cr."id" ASC LIMIT ${max}`;
    return rows.map((r) => r.id);
  }

  return { request, staffRequest, checkManual, recordReturned, refuseManual, readForClose, refundCloseProof, closeWithNothing, advance, advanceOpen };
}

export type CancellationService = ReturnType<typeof createCancellationService>;

export const cancellationService: CancellationService = createCancellationService();
