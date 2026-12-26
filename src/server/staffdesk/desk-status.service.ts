import "server-only";
import type { DeskFile, DeskPayLink, DeskSaleApproval, Prisma } from "@prisma/client";
import { supplierGuestName } from "@/lib/guest-name";
import { maskPhone } from "@/lib/phone";
import type { Currency } from "@/lib/types";
import { crmOutboxScope } from "../crm/crm.outbox";
import { hasPermission, requirePermission } from "../lib/actor";
import { sha256Hex } from "../lib/crypto";
import { prisma } from "../lib/db";
import { env } from "../lib/env";
import type { TemplateContext } from "../notifications/templates";
import { PAYMENT_CANCELLED } from "../payments/staff-authorisation";
import { bookingStands } from "../services/booking-stands";
import { cancelMayHaveLanded, CANCELLED_AFTER_REFUSAL_REASON, CANCELLED_NO_REFUND_REASON, maxRefundMinor, readManualLock, readReturned, requestRefundMinor, SHORT_REFUND_REASON } from "../services/manual-cancellation";
import { deskEmailCodes } from "../services/contact-verification.service";
import { notificationService } from "../services/notification.service";
import { DESK_ALERT_AFTER_MS } from "../services/ops-alert.kinds";
import { itemPayableMinor } from "../services/order.service";
import { createOpsAlertService, type OpsIncident } from "../services/ops-alert.service";
import { readinessService } from "../services/readiness.service";
import { currentHolder, deskApprovalState, deskDraftOf, deskEmailChecked, isFileId, loadDeskFile, type DeskApprovalState, type DeskDb } from "./desk-access";
import { changeRequestService } from "./change-request.service";
import { deskEventIncidents } from "./desk-alerts";
import { deskTermsOf, diffDeskTerms, needsApproval, paidOrderRefusal, readDeskQuote, type DeskTerms } from "./desk-commit";
import { deskDeliveryService } from "./desk-delivery.service";
import { readDeskLimits } from "./desk-limits";
import { CANCEL_WAITING, deskPayLinkService } from "./desk-pay-link.service";
import { historyFor } from "./desk-history";
import { notesOf } from "./desk-notes.service";
import { deskOfferVerdict, unitNeedsAges } from "./desk-search.service";
import {
  cancelledByHand, cancelWaiting,
  dubaiDayTime,
  historyText,
  isUnsettled,
  isWaiting,
  labelOf,
  lastWasLink,
  linkMessage,
  linkOpen,
  pollAfterMs,
  serviceDay,
  stageOf,
  ticketWaits,
  UNSETTLED_ORDER_STATUSES,
  type DeskCancelFacts,
  type DeskFacts,
  type DeskItemFacts,
  type DeskLabelContext,
  type DeskLinkFacts,
  type DeskOrderFacts,
  type DeskStage,
  type DeskTicketFacts,
} from "./desk-labels";
import {
  APPROVAL_FROM_MAX_AED_MINOR,
  type CrmChip,
  type DeskActor,
  type DeskApprovalView,
  type DeskCheck,
  type DeskCost,
  type DeskDraft,
  type DeskFileView,
  type DeskLabel,
  type DeskLimits,
  type DeskLineDraft,
  type DeskListRow,
  type DeskPayment,
  type DeskPhase,
  type DeskRefusalCode,
  type DeskSellStop,
  type DeskStatus,
  type DeskStatusService,
  type PayLinkCloseReason,
} from "./contracts";
import { must } from "@/lib/invariant";

/**
 * The read side of the staff Desk (plan 2.5, 2.7, 2.14, 2.26): the list, one booking, the
 * light poll and the badge.
 *
 *  - Every state comes from stored rows: order, saga, payment, supplier booking, documents,
 *    link and approval. What they mean, and the words, are in desk-labels.ts.
 *  - Who may see what is part of the query. One file goes through `loadDeskFile`; the list
 *    and the badge ask the database for the caller's files only, and filter nothing after.
 *  - Facts are read for all files at once (`loadDeskFacts`): the number of queries does not
 *    grow with the number of rows.
 *  - Supplier cost is selected only for a holder of `desk.costs.view`. The poll answers no
 *    personal data. Full phone and link address leave only after `loadDeskFile` passed.
 */

const DESK_ORIGIN = "staff_desk";
/** Newest files in the list. A file with money still moving is shown however old it is. */
const LIST_LIMIT = 200;
/** The badge looks at files where something happened in this time. */
const UNREAD_BACK_MS = 7 * 24 * 60 * 60_000;
const UNREAD_LIMIT = 100;
const LOG_LIMIT = 200;
/** The phases in which a client can ask for a change. */
const BOOKED: ReadonlySet<DeskPhase> = new Set(["confirmed", "ticket_ready"]);
/** Cancelled, for example to book again: a request that is still open has to be closed. */
const CANCELLED: ReadonlySet<DeskPhase> = new Set(["not_booked_released", "not_booked_refunding", "not_booked_refunded"]);
/** Ready tickets older than this no longer raise an alert. */
const TICKET_ALERT_BACK_MS = 24 * 60 * 60_000;

const iso = (d: Date | null | undefined): string | null => d?.toISOString() ?? null;
const newestOf = (dates: (Date | null | undefined)[]): Date | null => dates.reduce<Date | null>((a, b) => (b && (!a || b > a) ? b : a), null);

/* ------------------------------------------------------------------- scope */

/** The caller's files, as a query. The same rule as `loadDeskFile` (desk-access.ts), which guards each single file. */
export function visibleTo(actor: DeskActor): Prisma.DeskFileWhereInput {
  if (hasPermission(actor, "desk.approve")) return {};
  return {
    OR: [
      { createdBy: actor.id },
      { approvalRequestedBy: actor.id },
      { inquiry: { deskHandlers: { some: { staffUserId: actor.id, removedAt: null } } } },
      { inquiry: { sourcedOrders: { some: { staffAuthorisations: { some: { authorisedBy: actor.id } } } } } },
    ],
  };
}

/* ------------------------------------------------------------------- facts */

export const DESK_ORDER_SELECT = {
  id: true,
  reference: true,
  status: true,
  placedAt: true,
  currency: true,
  sourceInquiryId: true,
  quote: { select: { id: true } },
  paymentSaga: {
    select: {
      id: true,
      state: true,
      deadlineAt: true,
      attentionRequiredAt: true,
      payment: {
        select: { quoteId: true, amountMinor: true, capturedMinor: true, refundedMinor: true, authorizedAt: true, capturedAt: true, paymentLinkUrl: true, refunds: { orderBy: { createdAt: "asc" }, select: { status: true, amountMinor: true } } },
      },
    },
  },
  items: {
    where: { fulfilmentOrigin: DESK_ORIGIN },
    orderBy: { id: "asc" },
    select: {
      titleSnapshot: true,
      chargedAmountMinor: true,
      discountAllocMinor: true,
      taxAllocMinor: true,
      cancellationRequests: {
        // At most one is open, and it is newer than the one that ended with the booking cancelled: the money back, or nothing to give back.
        where: { OR: [{ closedAt: null }, { status: "refunded" }, { status: "refused", reasonCode: CANCELLED_NO_REFUND_REASON }] },
        orderBy: { createdAt: "desc" },
        take: 2,
        select: { kind: true, status: true, requestedVia: true, supplierBookingId: true, eligibility: true, attentionRequiredAt: true, createdAt: true },
      },
      supplierBookings: {
        orderBy: { attempt: "desc" },
        take: 1,
        select: {
          id: true,
          state: true,
          bookingKind: true,
          attentionRequiredAt: true,
          errorCode: true,
          confirmedAt: true,
          // The first move into `confirmed`, for its time.
          events: { where: { kind: "state_change", toState: "confirmed" }, orderBy: { at: "asc" }, take: 1, select: { at: true } },
          documents: { select: { id: true, kind: true, status: true, validatedAt: true } },
        },
      },
    },
  },
  staffAuthorisations: { select: { payLinkId: true, revokeReason: true } },
  remedies: { orderBy: { createdAt: "desc" }, take: 1, select: { reason: true } },
} satisfies Prisma.OrderSelect;
export type DeskOrderRow = Prisma.OrderGetPayload<{ select: typeof DESK_ORDER_SELECT }>;

type DocumentRow = DeskOrderRow["items"][number]["supplierBookings"][number]["documents"][number];

/**
 * When the ticket passed our checks: codes and ticket file, or the voucher when no code set
 * is short. The same rule as `fulfilmentOf` (document.service.ts), on rows already read.
 */
export function ticketReady(documents: readonly Pick<DocumentRow, "kind" | "status" | "validatedAt">[]): { ready: boolean; at: Date | null } {
  const valid = (kind: string) => documents.filter((d) => d.kind === kind && d.status === "valid");
  const codes = valid("ticket_codes");
  const pdf = valid("tickets_pdf");
  if (codes.length && pdf.length) return { ready: true, at: newestOf([...codes, ...pdf].map((d) => d.validatedAt)) };
  const voucher = valid("voucher_pdf");
  if (voucher.length && !documents.some((d) => d.kind === "ticket_codes" && d.status === "incomplete")) return { ready: true, at: newestOf(voucher.map((d) => d.validatedAt)) };
  return { ready: false, at: null };
}

/**
 * The free time the client asked our team in, from the facts stored with the request: the ones the staff flag
 * reads (`warnClientAsks`). Null when they asked later, when the ticket could never be cancelled, or when the
 * request is about an earlier booking of the item.
 */
function askedFree(r: DeskOrderRow["items"][number]["cancellationRequests"][number], b: DeskOrderRow["items"][number]["supplierBookings"][number] | undefined): DeskCancelFacts["free"] {
  if (!b || r.supplierBookingId !== b.id || b.bookingKind === "ticket_only") return null;
  const { freeCancellationUntilUtc: until, serviceStartUtc: start, nonRefundableAfterConfirm } = (r.eligibility ?? {}) as Record<string, unknown>;
  if (typeof until !== "string" || typeof start !== "string" || nonRefundableAfterConfirm === true) return null;
  return r.createdAt.getTime() < Date.parse(until) && Number.isFinite(Date.parse(start)) ? { until, start } : null;
}

/** The item's open request, as far as the Desk tells it: one TravelDesk has to answer, or the client's question to our team. */
function cancelOf(i: DeskOrderRow["items"][number]): DeskCancelFacts | null {
  const r = i.cancellationRequests[0];
  if (!r) return null;
  const at = r.createdAt.toISOString();
  if (r.kind === "exception") return r.requestedVia === "staff" ? null : { kind: "asked", manual: false, checking: false, late: false, percent: null, refundMinor: null, upTo: false, free: askedFree(r, i.supplierBookings[0]), at };
  if (!CANCEL_WAITING.includes(r.status)) return null;
  const lock = readManualLock(r.eligibility);
  const returned = readReturned(r.eligibility);
  const refund = lock && (returned === null ? maxRefundMinor : requestRefundMinor)(r.eligibility, itemPayableMinor(i));
  // A manual request is flagged for our team from the start, so its flag says nothing about time.
  return { kind: "waiting", manual: lock !== null, checking: cancelMayHaveLanded(r.eligibility), late: lock === null && r.attentionRequiredAt !== null, percent: returned ?? lock?.percent ?? null, refundMinor: refund === null ? null : Number(refund), upTo: lock !== null && returned === null, free: null, at };
}

const REFUND_MOVING: ReadonlySet<string> = new Set(["requested", "accepted", "unknown"]);

/** A flag that says a person still has to say what the client is owed. The flag alone is not enough: one set while the cancel was unclear stays on the cancelled booking. */
const owedUnclear = (items: DeskOrderRow["items"]): boolean =>
  items.some(({ supplierBookings: [b] }) => b?.attentionRequiredAt && (b.errorCode === SHORT_REFUND_REASON || b.errorCode === CANCELLED_AFTER_REFUSAL_REASON));
const cancelsOf = (items: DeskOrderRow["items"]) => items.flatMap((i) => i.cancellationRequests.filter((r) => r.kind === "supported"));
/** Read with `closedAt` null, `refunded`, or this one (`DESK_ORDER_SELECT`). */
const nothingReturned = (r: { status: string }) => r.status === "refused";

/**
 * The client has all the money owed. A cancellation closes as `refunded` only then, whoever sent the money and even when we
 * cannot read the payment, so it decides, unless a person still has to say what more is owed. Without a cancellation the
 * refunds decide: the newest one arrived, or the money was sent at the provider after ours failed.
 */
function refundArrived(p: { capturedMinor: bigint; refundedMinor: bigint; refunds: { status: string }[] }, items: DeskOrderRow["items"]): boolean {
  if (owedUnclear(items)) return false;
  const requests = cancelsOf(items);
  if (requests.length > 0) return requests.some((r) => r.status === "refunded") && requests.every((r) => r.status === "refunded" || nothingReturned(r));
  if (p.refunds.some((r) => REFUND_MOVING.has(r.status))) return false;
  const last = p.refunds.at(-1);
  if (!last) return p.capturedMinor > 0n && p.refundedMinor >= p.capturedMinor;
  return last.status === "succeeded" || (p.refundedMinor > 0n && p.refunds.every((r) => r.status === "failed"));
}

export function orderFactsOf(o: DeskOrderRow): DeskOrderFacts {
  const saga = o.paymentSaga;
  const payment = saga?.payment ?? null;
  const items = o.items.map((i): DeskItemFacts => {
    const b = i.supplierBookings[0];
    const ticket = b && bookingStands(b) ? ticketReady(b.documents) : { ready: false, at: null };
    // `confirmedAt` keeps the time a booking began to wait for an external supplier, so the event comes first.
    const confirmedAt = iso(b?.events[0]?.at ?? b?.confirmedAt);
    return { booking: b?.state ?? null, flagged: Boolean(b?.attentionRequiredAt), confirmedAt, wasConfirmed: Boolean(b?.events.length), ticketIssued: ticket.ready, ticketReadyAt: iso(ticket.at), cancel: cancelOf(i) };
  });
  const changed = newestOf([o.placedAt, payment?.authorizedAt, payment?.capturedAt, ...items.flatMap((i) => [i.confirmedAt, i.ticketReadyAt, i.cancel?.at]).map((t) => (t ? new Date(t) : null))]);
  return {
    id: o.id,
    quoteId: o.quote?.id ?? payment?.quoteId ?? null,
    placedAt: o.placedAt.toISOString(),
    status: o.status,
    viaLink: o.staffAuthorisations.some((a) => a.payLinkId !== null),
    cancelRequested: o.staffAuthorisations.some((a) => a.revokeReason === PAYMENT_CANCELLED),
    pageReady: Boolean(payment?.paymentLinkUrl),
    payUntil: iso(saga?.deadlineAt),
    saga: saga?.state ?? null,
    sagaFlagged: Boolean(saga?.attentionRequiredAt),
    captured: payment !== null && payment.capturedMinor > 0n && payment.capturedMinor >= payment.amountMinor,
    refundStarted: payment !== null && (payment.refundedMinor > 0n || payment.refunds.some((r) => r.status !== "failed")),
    refundDone: payment !== null && refundArrived(payment, o.items),
    noRefund: !owedUnclear(o.items) && cancelsOf(o.items).length > 0 && cancelsOf(o.items).every(nothingReturned),
    remedy: o.remedies[0]?.reason ?? null,
    items,
    changedAt: (changed ?? o.placedAt).toISOString(),
  };
}

const NO_TICKET: DeskTicketFacts = { openedAt: null, chatOpenedAt: null, emailedAt: null };
/** Audit rows of a staff member who opened the ticket itself. An invoice does not count. */
const TICKET_OPENED = ["tickets.view_document", "tickets.view_generated_document"];

/** The audit rows about these orders' ticket files, by document id. */
async function ticketFileIds(orders: readonly DeskOrderRow[]): Promise<Map<string, string>> {
  const byDocument = new Map<string, string>();
  for (const o of orders) for (const i of o.items) for (const b of i.supplierBookings) for (const d of b.documents) byDocument.set(d.id, o.id);
  const made = await prisma.generatedDocument.findMany({ where: { orderId: { in: orders.map((o) => o.id) }, kind: "entry_pdf" }, select: { id: true, orderId: true } });
  for (const g of made) byDocument.set(g.id, g.orderId);
  return byDocument;
}

/** What is known about handing the ticket over, per order. Asked only for orders whose ticket is ready. */
export async function ticketFactsFor(orders: readonly DeskOrderRow[]): Promise<Map<string, DeskTicketFacts>> {
  const out = new Map<string, DeskTicketFacts>();
  const ready = orders.filter((o) => o.items.some(({ supplierBookings: [b] }) => b && bookingStands(b) && ticketReady(b.documents).ready));
  if (!ready.length) return out;
  const orderIds = ready.map((o) => o.id);
  const files = await ticketFileIds(ready);
  const [rows, emails] = await Promise.all([
    prisma.auditLog.findMany({
      where: {
        OR: [
          { entityType: "desk_file", entityId: { in: ready.map((o) => o.sourceInquiryId ?? "") }, action: "desk.whatsapp_opened" },
          { entityType: { in: ["supplier_document", "generated_document"] }, entityId: { in: [...files.keys()] }, action: { in: TICKET_OPENED } },
        ],
      },
      orderBy: { createdAt: "asc" },
      select: { action: true, entityId: true, after: true, createdAt: true },
    }),
    prisma.notification.findMany({ where: { orderId: { in: orderIds }, event: "TICKETS_READY", status: { in: ["sent", "delivered", "read"] } }, orderBy: { createdAt: "asc" }, select: { orderId: true, sentAt: true, createdAt: true } }),
  ]);
  for (const o of ready) {
    const facts = { ...NO_TICKET };
    for (const r of rows) {
      if (r.action === "desk.whatsapp_opened") {
        if ((r.after as { orderId?: unknown } | null)?.orderId === o.id) facts.chatOpenedAt = r.createdAt.toISOString();
      } else if (files.get(r.entityId) === o.id) facts.openedAt = r.createdAt.toISOString();
    }
    for (const e of emails) if (e.orderId === o.id) facts.emailedAt = (e.sentAt ?? e.createdAt).toISOString();
    out.set(o.id, facts);
  }
  return out;
}

interface StoredCheck {
  check: DeskCheck | null;
  refusal: { code: DeskRefusalCode; text: string; at: string } | null;
}

/** `desk_files.last_check` (part 7 writes it). The supplier cut-off stored beside the check stays on the server. */
function storedCheckOf(file: Pick<DeskFile, "lastCheck">): StoredCheck {
  const raw = file.lastCheck as { AED?: DeskCheck & { cutoffUtc?: string | null }; refusal?: { code: DeskRefusalCode; text: string; at: string } } | null;
  if (raw?.refusal) return { check: null, refusal: raw.refusal };
  if (!raw?.AED) return { check: null, refusal: null };
  const { cutoffUtc: _cutoff, ...check } = raw.AED;
  return { check, refusal: null };
}

type LinkRow = Pick<DeskPayLink, "id" | "inquiryId" | "issuedAt" | "expiresAt" | "firstPressedAt" | "closedAt" | "closeReason" | "changedTo" | "totalMinor" | "currency">;
const LINK_SELECT = { id: true, inquiryId: true, issuedAt: true, expiresAt: true, firstPressedAt: true, closedAt: true, closeReason: true, changedTo: true, totalMinor: true, currency: true } satisfies Prisma.DeskPayLinkSelect;

const changedTotal = (link: Pick<LinkRow, "changedTo">): number | null => {
  const total = (link.changedTo as { totalMinor?: unknown } | null)?.totalMinor;
  return typeof total === "number" ? total : null;
};

function linkFactsOf(l: LinkRow): DeskLinkFacts {
  return {
    id: l.id,
    issuedAt: l.issuedAt.toISOString(),
    expiresAt: l.expiresAt.toISOString(),
    pressedAt: iso(l.firstPressedAt),
    closedAt: iso(l.closedAt),
    closeReason: l.closeReason as PayLinkCloseReason | null,
    noSeats: l.closeReason === "changed" && changedTotal(l) === null,
  };
}

/** `deskApprovalState` for a row already read, so a list of files does not ask once per file. */
function approvalStateFrom(file: DeskFile, latest: DeskSaleApproval | null, now: Date): Promise<DeskApprovalState> {
  const read = { deskSaleApproval: { findFirst: async () => latest } } as unknown as DeskDb;
  return deskApprovalState(read, file, now);
}

interface LoadedFile {
  file: DeskFile;
  facts: DeskFacts;
  stored: StoredCheck;
  approval: DeskApprovalState;
  order: DeskOrderRow | null;
  link: LinkRow | null;
}

/** The facts of all these files, in a fixed number of queries. */
async function loadDeskFacts(files: readonly DeskFile[], now: Date): Promise<LoadedFile[]> {
  if (!files.length) return [];
  const ids = files.map((f) => f.inquiryId);
  const [orders, links, approvals] = await Promise.all([
    prisma.order.findMany({
      where: { sourceInquiryId: { in: ids }, items: { some: { fulfilmentOrigin: DESK_ORIGIN } } },
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      distinct: ["sourceInquiryId"],
      select: DESK_ORDER_SELECT,
    }),
    prisma.deskPayLink.findMany({ where: { inquiryId: { in: ids } }, orderBy: [{ issuedAt: "desc" }, { id: "desc" }], distinct: ["inquiryId"], select: LINK_SELECT }),
    prisma.deskSaleApproval.findMany({ where: { inquiryId: { in: ids } }, orderBy: [{ approvedAt: "desc" }, { id: "desc" }], distinct: ["inquiryId"] }),
  ]);
  const tickets = await ticketFactsFor(orders);
  const orderOf = new Map(orders.map((o) => [o.sourceInquiryId, o]));
  const linkOf = new Map(links.map((l) => [l.inquiryId, l]));
  const approvalOf = new Map(approvals.map((a) => [a.inquiryId, a]));

  return Promise.all(
    files.map(async (file): Promise<LoadedFile> => {
      const order = orderOf.get(file.inquiryId) ?? null;
      const link = linkOf.get(file.inquiryId) ?? null;
      const stored = storedCheckOf(file);
      const approval = await approvalStateFrom(file, approvalOf.get(file.inquiryId) ?? null, now);
      const facts: DeskFacts = {
        movedToManual: file.movedToManualAt !== null,
        refusal: stored.refusal,
        check: stored.check,
        requestedAt: approval.requestOpen ? iso(file.approvalRequestedAt) : null,
        approval: approval.live && { approvedAt: approval.live.approvedAt.toISOString(), expiresAt: approval.live.expiresAt.toISOString(), totalMinor: Number(approval.live.totalMinor) },
        link: link && linkFactsOf(link),
        order: order && orderFactsOf(order),
        ticket: (order && tickets.get(order.id)) ?? NO_TICKET,
      };
      return { file, facts, stored, approval, order, link };
    }),
  );
}

/* ------------------------------------------------------------------ status */

/** From the approval limit up. With no limits stored nothing can be sold, and the owner's own figure is used for the words. */
function overLimit(check: DeskCheck | null, limits: DeskLimits | null): boolean {
  return check !== null && needsApproval(check.totalAedMinor, { approvalFromTotalAedMinor: limits?.approvalFromTotalAedMinor ?? APPROVAL_FROM_MAX_AED_MINOR });
}

/** The first gates of every sale (desk-commit.ts) that depend on the person alone. */
function sellStopOf(actor: DeskActor, limits: DeskLimits | null): DeskSellStop | null {
  if (!limits) return "limits_missing";
  return hasPermission(actor, "desk.commit") && limits.pilotStaffIds.includes(actor.id) ? null : "not_pilot_user";
}

interface Read {
  stage: DeskStage;
  ctx: DeskLabelContext;
  status: DeskStatus;
}

function readStatus(actor: DeskActor, l: LoadedFile, limits: DeskLimits | null, now: Date, changeMark = ""): Read {
  const at = now.getTime();
  const stage = stageOf(l.facts, at);
  const ctx: DeskLabelContext = {
    manager: hasPermission(actor, "desk.approve"),
    needsApproval: overLimit(l.stored.check, limits),
    byLink: lastWasLink(l.facts),
    links: env().STAFF_DESK_LINKS_ENABLED === true,
    stop: sellStopOf(actor, limits),
    refusal: l.stored.refusal?.code ?? null,
    ticket: l.facts.ticket,
    now: at,
  };
  const label = labelOf(stage, ctx);
  const o = l.facts.order;
  // Everything the booking screen draws from. The saga's own clock is left out: it moves without anything to show.
  const token = sha256Hex(
    JSON.stringify([
      stage,
      label,
      l.file.updatedAt.toISOString(),
      l.facts.check?.quoteId ?? null,
      l.facts.requestedAt,
      l.facts.approval,
      l.facts.link,
      o && [o.id, o.status, o.saga, o.captured, o.refundStarted, o.refundDone, o.noRefund, o.pageReady, o.cancelRequested, o.items],
      l.facts.ticket,
      ctx.links,
      ctx.stop,
      changeMark,
    ]),
  ).slice(0, 20);
  return { stage, ctx, status: { fileId: l.file.inquiryId, phase: stage.phase, label, token, waiting: isWaiting(stage, o) } };
}

/** A change request or its answer moves nothing else on the file, so an open screen learns of it here. */
const changeMarkOf = async (l: LoadedFile): Promise<string> => (l.order ? ((await changeRequestService.ofOrders([l.order.id])).get(l.order.id)?.mark ?? "") : "");

function lastChange(l: LoadedFile): number {
  const { order, link, check, requestedAt, approval } = l.facts;
  const times = [order?.changedAt, link?.issuedAt, link?.pressedAt, link?.closedAt, check?.checkedAt, requestedAt, approval?.approvedAt].filter((t): t is string => Boolean(t)).map(Date.parse);
  return Math.max(l.file.createdAt.getTime(), ...times);
}

/* ------------------------------------------------------------------- words */

/** Names staff know each other by. */
export async function staffNames(ids: Iterable<string | null | undefined>): Promise<(id: string | null | undefined) => string> {
  const wanted = [...new Set([...ids].filter((i): i is string => Boolean(i)))];
  const rows = wanted.length ? await prisma.adminUser.findMany({ where: { id: { in: wanted } }, select: { id: true, fullName: true, whatsappDisplayName: true } }) : [];
  const names = new Map(rows.map((r) => [r.id, r.whatsappDisplayName ?? r.fullName]));
  return (id) => (id && names.get(id)) || "Unknown";
}

/** "15:00" from a stored start: the time itself, or the supplier's `<id>@HH:mm`. */
const startOf = (line: DeskLineDraft): string | null => /(?:^|@)(\d{2}:\d{2})$/.exec(line.slotRef ?? "")?.[1] ?? null;

function whenOf(line: DeskLineDraft | undefined): string {
  if (!line?.serviceDate) return "No date yet";
  const start = startOf(line);
  return `${serviceDay(line.serviceDate)}${start ? `, ${start}` : ""}`;
}

const PLURALS: Record<string, [string, string]> = { adult: ["adult", "adults"], child: ["child", "children"], infant: ["infant", "infants"] };

/** "2 adults, 1 child". Units of another kind keep their own label. */
export function guestsText(units: Record<string, number>, definitions: readonly { unitId: string; label: string }[]): string {
  const parts = Object.entries(units)
    .filter(([, n]) => n > 0)
    .map(([unitId, n]) => {
      const d = definitions.find((u) => u.unitId === unitId);
      const words = PLURALS[unitId];
      return words ? `${n} ${words[n === 1 ? 0 : 1]}` : `${n} x ${d?.label ?? unitId}`;
    });
  return parts.join(", ") || "No guests yet";
}

interface DescribedDraft {
  lines: DeskFileView["lines"];
  missing: string[];
}

/** Form order. The words name what the person has to fill in. */
const FORM_ORDER = ["Client's name in English letters", "activity", "option", "date", "time", "guests", "children's ages", "pickup hotel"] as const;

/** Titles and what is missing. The rules are those of the price check (desk-quote.service.ts), so nothing "complete" is refused there as unfinished. */
async function describeDraft(draft: DeskDraft, clientName: string): Promise<DescribedDraft> {
  const missing = new Set<(typeof FORM_ORDER)[number]>();
  if (supplierGuestName(clientName) === null) missing.add("Client's name in English letters");
  if (!draft.lines.length) missing.add("activity");
  const lines = await Promise.all(
    draft.lines.map(async (line) => {
      const assessed = isFileId(line.productId) ? await readinessService.assess(line.productId) : null;
      const activity = assessed?.activity ?? null;
      const when = whenOf(line);
      if (!assessed || !activity) {
        missing.add("activity");
        return { title: "No activity yet", option: "", when, guests: guestsText(line.units, []), pickupRequired: false };
      }
      const { variant, mapping } = deskOfferVerdict(assessed, line.variantId);
      const openDated = mapping?.openDatedSellable === true;
      const pickupRequired = activity.pickupIncluded || mapping?.pickupOffered === true;
      if (!variant) missing.add("option");
      if (!line.serviceDate) missing.add("date");
      if (activity.timeSlots.length > 0 && !openDated && !line.slotRef) missing.add("time");
      if (!Object.values(line.units).some((n) => n > 0)) missing.add("guests");
      if (variant && Object.entries(line.units).some(([unitId, n]) => n > 0 && unitNeedsAges(variant, unitId) && (line.ages?.[unitId]?.length ?? 0) !== n)) missing.add("children's ages");
      if (pickupRequired && !line.pickup) missing.add("pickup hotel");
      return { title: activity.title, option: variant?.name ?? "", when, guests: guestsText(line.units, variant?.units ?? []), pickupRequired };
    }),
  );
  return { lines, missing: FORM_ORDER.filter((m) => missing.has(m)) };
}

/* -------------------------------------------------------------------- cost */

interface CostLine {
  chargedMinor?: string;
  supplierNetAedMinor?: string;
  margin?: { grossMarginBps?: number; floorBps?: number };
}

/** Net and margin over the lines of a stored quote. The caller holds `desk.costs.view`: nobody else's query selects the lines. */
export function costOf(lines: unknown): DeskCost | null {
  if (!Array.isArray(lines) || !lines.length) return null;
  let net = 0;
  let sold = 0;
  let margin = 0;
  let floorBps = 0;
  for (const l of lines as CostLine[]) {
    if (!l.supplierNetAedMinor || !l.chargedMinor || l.margin?.grossMarginBps === undefined || l.margin.floorBps === undefined) return null;
    net += Number(l.supplierNetAedMinor);
    sold += Number(l.chargedMinor);
    margin += Number(l.chargedMinor) * l.margin.grossMarginBps;
    floorBps = Math.max(floorBps, l.margin.floorBps);
  }
  return sold > 0 ? { netAedMinor: net, marginBps: Math.round(margin / sold), floorBps } : null;
}

/* --------------------------------------------------------------- one file */

/** Whether the lead reached Bitrix. The order has its own copy once there is one, and that is the one that matters then. */
async function crmChipFor(fileId: string, orderId: string | null): Promise<CrmChip> {
  const scope = crmOutboxScope();
  if (!scope) return "not_sent";
  const entityId = { in: orderId ? [fileId, orderId] : [fileId] };
  const where = { environment: scope.environment, portal: scope.portal, entityType: { in: ["inquiry", "order"] }, entityId };
  const [links, open] = await Promise.all([
    prisma.crmLink.findMany({ where, select: { entityId: true, state: true, localVersion: true, pushedVersion: true, pushedAt: true } }),
    prisma.crmOutbox.findMany({ where: { ...where, status: { in: ["queued", "running"] } }, select: { entityId: true } }),
  ]);
  const link = links.find((l) => l.entityId === orderId) ?? links.find((l) => l.entityId === fileId);
  if (!link || link.state === "deleted") return "not_sent";
  if (open.some((r) => r.entityId === link.entityId)) return "waiting";
  return link.pushedAt && link.pushedVersion >= link.localVersion ? "saved" : "not_sent";
}

interface AuditRow {
  action: string;
  actorType: string;
  actorId: string | null;
  after: unknown;
  createdAt: Date;
}

/** The stored history of the file, oldest first: the Desk's own rows and who opened the ticket. */
async function historyRows(fileId: string, order: DeskOrderRow | null): Promise<AuditRow[]> {
  const documentIds = order ? [...(await ticketFileIds([order])).keys()] : [];
  const rows = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entityType: "desk_file", entityId: fileId },
        ...(documentIds.length ? [{ entityType: { in: ["supplier_document", "generated_document"] }, entityId: { in: documentIds }, action: { in: TICKET_OPENED } }] : []),
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: LOG_LIMIT,
    select: { action: true, actorType: true, actorId: true, after: true, createdAt: true },
  });
  return rows.reverse();
}

/** The total of the check before this one, when the same booking cost something else then. A client's press on a link does not count. */
export function previousTotal(rows: readonly Pick<AuditRow, "action" | "after">[], check: DeskCheck | null): number | null {
  if (!check) return null;
  const checks = rows
    .filter((r) => r.action === "desk.price_checked")
    .map((r) => r.after as { draftHash?: string; via?: string; quotes?: { quoteId: string; currency: string; totalMinor: number }[] } | null)
    .filter((c) => c !== null && !c.via && Array.isArray(c.quotes));
  const at = checks.findLastIndex((c) => c?.quotes?.some((q) => q.quoteId === check.quoteId));
  const before = at > 0 ? checks[at - 1] : null;
  if (!before || before.draftHash !== check.draftHash) return null;
  const total = before.quotes?.find((q) => q.currency === check.currency)?.totalMinor;
  return total !== undefined && total !== check.totalMinor ? total : null;
}

/** The approval as the screen shows it: asked for, given, or the one the present payment was made on. */
function shownApproval(l: LoadedFile): { state: "requested" | "approved"; row: DeskSaleApproval | null } | null {
  const { requestOpen, live, latest } = l.approval;
  if (requestOpen) return { state: "requested", row: null };
  if (live) return { state: "approved", row: live };
  const used = latest && ((latest.usedOrderId && latest.usedOrderId === l.order?.id) || (latest.usedPayLinkId && latest.usedPayLinkId === l.link?.id));
  return used ? { state: "approved", row: latest } : null;
}

async function approvalView(l: LoadedFile, name: (id: string | null | undefined) => string): Promise<DeskApprovalView | null> {
  const shown = shownApproval(l);
  if (!shown) return null;
  const { file } = l;
  const check = l.stored.check;
  let changes: DeskApprovalView["changes"] = [];
  if (shown.state === "requested" && check && file.approvalBaseline) {
    const quote = await readDeskQuote(prisma, check.quoteId);
    if (quote) changes = diffDeskTerms(file.approvalBaseline as unknown as DeskTerms, deskTermsOf(quote));
  }
  const { row } = shown;
  // A manager who approved their own sale never sent a request.
  const own = row !== null && (row.selfApproved || !file.approvalRequestedAt || !file.approvalRequestedBy);
  return {
    state: shown.state,
    requestedBy: name(own ? row.approvedBy : file.approvalRequestedBy),
    requestedAt: (own ? row.approvedAt : (file.approvalRequestedAt ?? file.createdAt)).toISOString(),
    openedBy: file.approvalOpenedBy ? name(file.approvalOpenedBy) : null,
    changes,
    changeReviewed: check !== null && file.changeReviewedQuoteId === check.quoteId,
    approvedBy: row ? name(row.approvedBy) : null,
    approvedAt: iso(row?.approvedAt),
    expiresAt: iso(row?.expiresAt),
    self: row?.selfApproved ?? false,
  };
}

/** Phases in which the file is a booking being made: what was paid or ended before is over. */
const BEFORE_PAYMENT = new Set(["draft", "refused", "priced", "approval_requested", "approved", "manual"]);

/**
 * The money going back on this order. A partial refund is less than the payment, so the
 * payment never stands in for it. The provider's total counts a refund made outside our rows.
 */
export function refundMinorOf(order: Pick<DeskOrderRow, "paymentSaga"> | null): number | null {
  const payment = order?.paymentSaga?.payment;
  if (!payment) return null;
  const ours = payment.refunds.reduce((sum, r) => (r.status === "failed" ? sum : sum + r.amountMinor), 0n);
  const refund = ours > payment.refundedMinor ? ours : payment.refundedMinor;
  return refund > 0n ? Number(refund) : null;
}

async function paymentView(actor: DeskActor, l: LoadedFile, stage: DeskStage, now: Date): Promise<DeskPayment | null> {
  if (BEFORE_PAYMENT.has(stage.phase)) return null;
  const { order, link } = l;
  if (link && lastWasLink(l.facts)) {
    return {
      kind: "link",
      linkId: link.id,
      reference: l.facts.order?.viaLink ? (order?.reference ?? null) : null,
      totalMinor: Number(link.totalMinor),
      currency: link.currency as Currency,
      refundMinor: l.facts.order?.viaLink ? refundMinorOf(order) : null,
      url: linkOpen(l.facts.link, now.getTime()) ? await deskPayLinkService.urlFor(actor, l.file.inquiryId) : null,
      openedAt: link.issuedAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      firstPressedAt: iso(link.firstPressedAt),
      closeReason: link.closeReason as PayLinkCloseReason | null,
    };
  }
  if (!order) return null;
  const payment = order.paymentSaga?.payment ?? null;
  return {
    kind: "qr",
    orderId: order.id,
    reference: order.reference,
    totalMinor: Number(payment?.amountMinor ?? 0n),
    currency: order.currency as Currency,
    refundMinor: refundMinorOf(order),
    // The page of a payment that is over, or being closed, must not be scanned.
    url: stage.phase === "awaiting" ? (payment?.paymentLinkUrl ?? null) : null,
    openedAt: order.placedAt.toISOString(),
    expiresAt: (order.paymentSaga?.deadlineAt ?? order.placedAt).toISOString(),
  };
}

/** Phases after the charge in which the client's address may be added or corrected. While the card is only approved, `changeEmail` refuses. */
const EMAIL_AFTER_PAYMENT = new Set(["captured", "external_wait", "confirmed", "ticket_ready"]);
/** `OPS_QUEUE_PERMISSION` (ops-queue.service.ts): the guard of /admin/bookings/[reference]. */
const BOOKING_PAGE_PERMISSION = "orders.view_all";

/** Phases in which the booking itself may still be changed, once nothing is open. */
const EDITABLE = new Set(["draft", "refused", "priced", "approval_requested", "approved", "link_ended", "link_changed", "payment_ended", "not_booked_released", "not_booked_refunded"]);

function abilities(actor: DeskActor, l: LoadedFile, r: Read, holderId: string, now: Date): DeskFileView["can"] {
  const { phase, twist } = r.stage;
  const manager = r.ctx.manager;
  const sells = r.ctx.stop === null;
  const liveLink = linkOpen(l.facts.link, now.getTime());
  const unsettled = isUnsettled(l.facts.order);
  // A cancelled booking was sold on this file: the next one gets its own, as every change here is refused.
  const wasSold = l.facts.order !== null && phase === "not_booked_refunded" && paidOrderRefusal(l.facts.order.status) === "already_sold";
  const edit = !liveLink && !unsettled && !wasSold && EDITABLE.has(phase);
  // A checked price that needs no other person: below the limit, approved, or a manager's own sale.
  const cleared = phase === "approved" || (phase === "priced" && (!r.ctx.needsApproval || manager));
  const pageOpen = unsettled && l.facts.order?.saga === "session_created" && !l.facts.order.cancelRequested;
  return {
    edit,
    // With no address yet, the same press asks the provider again for the same payment.
    takePayment: sells && ((cleared && !unsettled) || twist === "no_page"),
    // An ended, changed or open link is replaced by a new one.
    sendLink: sells && r.ctx.links && ((cleared && !unsettled) || ((phase === "link_ended" || phase === "link_changed") && !unsettled) || (liveLink && phase === "awaiting")),
    // Whether this person may approve at all: the screen also words "Approve and take payment" with it.
    approve: manager,
    // `payment.kind` says which one: a live link is cancelled as a link, never as a payment.
    cancelPayment: liveLink || pageOpen,
    handOver: phase !== "manual" && (manager || holderId === actor.id),
    moveToManual: edit,
    changeEmail: hasPermission(actor, "desk.tickets.own") && EMAIL_AFTER_PAYMENT.has(phase) && l.facts.order !== null && l.facts.order.status !== "pending_payment",
    seeCosts: hasPermission(actor, "desk.costs.view"),
  };
}

/** Whether our team makes the open cancellation by hand, also once TravelDesk has cancelled it, and what it then pays back, or the most it can be. */
function handCancel(l: LoadedFile, stage: DeskStage): Pick<DeskFileView, "promisedRefund" | "cancelByHand"> {
  const o = l.facts.order;
  const cancelled = stage.phase === "attention" && stage.twist !== null && stage.twist !== "stopped";
  const cancel = !o ? null : stage.phase === "cancel_waiting" ? cancelWaiting(o) : cancelled ? cancelledByHand(o) : null;
  return {
    promisedRefund: cancel && cancel.percent !== null && l.order ? { percent: cancel.percent, refundMinor: cancel.refundMinor, currency: l.order.currency as Currency, upTo: cancel.upTo } : null,
    cancelByHand: cancel?.manual === true,
  };
}

function eventsOf(l: LoadedFile, stage: DeskStage): DeskFileView["steps"] {
  const o = l.facts.order;
  if (!o || BEFORE_PAYMENT.has(stage.phase)) return { paidAt: null, confirmedAt: null, ticketReadyAt: null };
  const booked = stage.phase === "confirmed" || stage.phase === "ticket_ready" || stage.phase === "cancel_waiting";
  const last = (times: (string | null)[]) => times.filter((t): t is string => t !== null).sort().at(-1) ?? null;
  return {
    paidAt: o.captured ? iso(l.order?.paymentSaga?.payment?.capturedAt) : null,
    confirmedAt: booked ? last(o.items.map((i) => i.confirmedAt)) : null,
    ticketReadyAt: stage.phase === "ticket_ready" ? stage.at : stage.phase === "cancel_waiting" ? last(o.items.map((i) => i.ticketReadyAt)) : null,
  };
}

/* ------------------------------------------------------------------- lists */

/** The person each file is with now, and who gave it to them. */
async function holders(files: readonly Pick<DeskFile, "inquiryId" | "createdBy">[]): Promise<Map<string, { id: string; from: string | null }>> {
  const rows = await prisma.deskFileHandler.findMany({
    where: { inquiryId: { in: files.map((f) => f.inquiryId) }, removedAt: null },
    orderBy: { addedAt: "asc" },
    select: { inquiryId: true, staffUserId: true, addedBy: true },
  });
  const out = new Map<string, { id: string; from: string | null }>(files.map((f) => [f.inquiryId, { id: f.createdBy, from: null }]));
  // Oldest first, so the newest one stays: the same answer as `currentHolder`.
  for (const r of rows) out.set(r.inquiryId, { id: r.staffUserId, from: r.addedBy });
  return out;
}

const unsettledFile: Prisma.DeskFileWhereInput = {
  inquiry: { sourcedOrders: { some: { status: { in: [...UNSETTLED_ORDER_STATUSES] }, items: { some: { fulfilmentOrigin: DESK_ORIGIN } } } } },
};

/* ------------------------------------------------------------------ alerts */

/** The two alerts that are only about time passing (ruling G13), from committed rows. Ids and references only. At most `limit` of each, so one kind cannot crowd out the other. */
async function timedIncidents(now: Date, limit: number): Promise<OpsIncident[]> {
  const desk = { sourceInquiryId: { not: null }, items: { some: { fulfilmentOrigin: DESK_ORIGIN } } } satisfies Prisma.OrderWhereInput;
  const t = now.getTime();
  const [stuck, sold] = await Promise.all([
    prisma.order.findMany({
      where: { ...desk, status: { in: [...UNSETTLED_ORDER_STATUSES] }, placedAt: { lte: new Date(t - DESK_ALERT_AFTER_MS.desk_payment_unsettled) } },
      orderBy: { placedAt: "desc" },
      take: limit,
      select: { id: true, reference: true, sourceInquiryId: true, placedAt: true, paymentSaga: { select: { id: true } } },
    }),
    prisma.order.findMany({
      where: { ...desk, status: { in: ["confirmed", "partially_confirmed"] }, confirmedAt: { gte: new Date(t - TICKET_ALERT_BACK_MS) } },
      orderBy: { confirmedAt: "desc" },
      take: LIST_LIMIT,
      select: DESK_ORDER_SELECT,
    }),
  ]);
  const incident = (kind: OpsIncident["kind"], o: { id: string; reference: string; sourceInquiryId: string | null }, sagaId: string, raisedAt: number): OpsIncident => ({
    kind,
    entityKind: "payment_saga",
    entityId: sagaId,
    reason: kind,
    raisedAt: new Date(raisedAt),
    orderId: o.id,
    orderReference: o.reference,
    bookingId: null,
    supplierBookingRef: null,
    adminPath: `/admin/desk/${o.sourceInquiryId}`,
  });
  const unsettled = stuck.flatMap((o) => (o.paymentSaga ? [incident("desk_payment_unsettled", o, o.paymentSaga.id, o.placedAt.getTime() + DESK_ALERT_AFTER_MS.desk_payment_unsettled)] : []));

  const tickets = await ticketFactsFor(sold);
  const unopened: OpsIncident[] = [];
  for (const o of sold) {
    // Nobody hands over a ticket that is being cancelled.
    if (cancelWaiting(orderFactsOf(o))) continue;
    const seen = tickets.get(o.id);
    const readyAt = newestOf(o.items.map((i) => ticketReady(i.supplierBookings[0]?.documents ?? []).at));
    if (!seen || !readyAt || !o.paymentSaga || seen.openedAt || seen.chatOpenedAt || seen.emailedAt) continue;
    const raisedAt = readyAt.getTime() + DESK_ALERT_AFTER_MS.desk_ticket_unopened;
    if (raisedAt <= t) unopened.push(incident("desk_ticket_unopened", o, o.paymentSaga.id, raisedAt));
  }
  return [...unsettled, ...unopened.slice(0, limit)];
}

/** A row with an open change request. When the client also asked to cancel, that has a time of its own, so both are said. */
function changeAsked(answerBy: string, now: number, cancel: DeskLabel | null): DeskLabel {
  const answer = Date.parse(answerBy) < now ? `Late: an answer was due by ${dubaiDayTime(answerBy)}` : `A manager answers by ${dubaiDayTime(answerBy)}`;
  return { text: "Change asked", tone: "warning", next: cancel ? `${answer}. ${cancel.text}. ${cancel.next}` : answer, rank: 0 };
}

/* ----------------------------------------------------------------- service */

export const deskStatusService: DeskStatusService = {
  async list(actor) {
    requirePermission(actor, "desk.use");
    const now = new Date();
    const mine = visibleTo(actor);
    const include = { inquiry: { select: { leadName: true } } } satisfies Prisma.DeskFileInclude;
    const [newest, moving, limits] = await Promise.all([
      prisma.deskFile.findMany({ where: mine, orderBy: { createdAt: "desc" }, take: LIST_LIMIT, include }),
      prisma.deskFile.findMany({ where: { AND: [mine, unsettledFile] }, orderBy: { createdAt: "desc" }, take: LIST_LIMIT, include }),
      readDeskLimits(),
    ]);
    const files = [...new Map([...newest, ...moving].map((f) => [f.inquiryId, f])).values()];
    const leadNames = new Map(files.map((f) => [f.inquiryId, f.inquiry.leadName]));
    const firstLine = new Map(files.map((f) => [f.inquiryId, deskDraftOf(f).lines[0]]));
    const productIds = [...new Set([...firstLine.values()].map((l) => l?.productId ?? "").filter(isFileId))];
    const [loaded, held, products] = await Promise.all([
      loadDeskFacts(files, now),
      holders(files),
      productIds.length ? prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, title: true } }) : [],
    ]);
    const [name, changes] = await Promise.all([staffNames([...held.values()].flatMap((h) => [h.id, h.from])), changeRequestService.ofOrders(loaded.flatMap((l) => (l.order ? [l.order.id] : [])))]);
    const titles = new Map(products.map((p) => [p.id, p.title]));

    const rows = loaded.map((l) => {
      const id = l.file.inquiryId;
      const { stage, status } = readStatus(actor, l, limits, now);
      const line = firstLine.get(id);
      const owner = held.get(id)!;
      // The open request is what a person acts on next, also after the booking was cancelled for it.
      const asked = l.order && (BOOKED.has(stage.phase) || CANCELLED.has(stage.phase)) ? changes.get(l.order.id)?.answerBy : null;
      const row: DeskListRow = {
        id,
        clientName: leadNames.get(id) ?? "",
        ownerId: owner.id,
        ownerName: name(owner.id),
        handedOverBy: owner.from ? name(owner.from) : null,
        activity: (line && titles.get(line.productId)) ?? "No activity yet",
        when: whenOf(line),
        label: asked ? changeAsked(asked, now.getTime(), stage.twist === "client_asked" ? status.label : null) : status.label,
        waiting: status.waiting,
        createdAt: l.file.createdAt.toISOString(),
      };
      // Among payments that wait, the one that ends first comes first.
      const ends = stage.phase === "awaiting" ? Date.parse((stage.twist === "page_opened" ? l.facts.link?.expiresAt : stage.at) ?? row.createdAt) : 0;
      return { row, ends };
    });
    rows.sort((a, b) => a.row.label.rank - b.row.label.rank || a.ends - b.ends || b.row.createdAt.localeCompare(a.row.createdAt));
    return rows.map((r) => r.row);
  },

  async view(actor, fileId) {
    const file = await loadDeskFile(prisma, actor, fileId, "see");
    const now = new Date();
    const seeCosts = hasPermission(actor, "desk.costs.view");
    const draft = deskDraftOf(file);
    const [loaded, limits, inquiry, handler, holderId] = await Promise.all([
      loadDeskFacts([file], now),
      readDeskLimits(),
      prisma.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { leadName: true, leadPhone: true, leadEmail: true, hotel: true } }),
      prisma.deskFileHandler.findFirst({ where: { inquiryId: fileId, removedAt: null }, orderBy: { addedAt: "desc" }, select: { staffUserId: true, addedBy: true, addedAt: true } }),
      currentHolder(prisma, file),
    ]);
    const l = must(loaded[0], "Desk status: the booking file was not loaded");
    const r = readStatus(actor, l, limits, now, await changeMarkOf(l));
    const { stage } = r;
    const email = inquiry.leadEmail?.trim().toLowerCase() || null;
    const paid = !BEFORE_PAYMENT.has(stage.phase);
    // After payment the cost is that of the quote that was sold, not of a later check.
    const quoteId = (paid ? l.facts.order?.quoteId : null) ?? l.stored.check?.quoteId ?? null;
    const [rows, crm, ticket, payment, priced, sold, codeSentAt, described, notes, client, changes] = await Promise.all([
      historyRows(fileId, l.order),
      crmChipFor(fileId, l.order?.id ?? null),
      stage.phase === "ticket_ready" && hasPermission(actor, "desk.tickets.own") ? deskDeliveryService.ticket(actor, fileId) : null,
      paymentView(actor, l, stage, now),
      seeCosts && quoteId ? prisma.quote.findUnique({ where: { id: quoteId }, select: { lines: true } }) : null,
      l.order ? prisma.order.findUnique({ where: { id: l.order.id }, select: { leadEmail: true } }) : null,
      email ? deskEmailCodes.lastSentAt(fileId, email) : null,
      describeDraft(draft, inquiry.leadName),
      notesOf(fileId),
      historyFor(actor, { fileId, phone: inquiry.leadPhone, lines: paid ? [] : draft.lines }),
      l.order && paid ? changeRequestService.forOrder(actor, l.order.id) : [],
    ]);
    const name = await staffNames([holderId, file.createdBy, file.approvalRequestedBy, file.approvalOpenedBy, l.approval.latest?.approvedBy, handler?.staffUserId, handler?.addedBy, ...rows.map((a) => a.actorId)]);

    const steps = eventsOf(l, stage);
    const log = rows.map((a) => ({ at: a.createdAt.toISOString(), who: a.actorType === "customer" ? "Client" : a.actorType === "system" ? "System" : name(a.actorId), text: historyText(a.action, a.after) }));
    for (const [at, text] of [
      [steps.paidAt, "Payment received"],
      [steps.confirmedAt, "TravelDesk confirmed the booking"],
      [steps.ticketReadyAt, "Ticket ready"],
    ] as const) {
      if (at) log.push({ at, who: "System", text });
    }
    log.sort((a, b) => a.at.localeCompare(b.at));

    const link = l.link;
    const openLink = payment?.kind === "link" && payment.url !== null;
    const line = draft.lines[0];
    return {
      id: fileId,
      client: { name: inquiry.leadName, phoneMasked: maskPhone(inquiry.leadPhone), phoneFull: inquiry.leadPhone, email: inquiry.leadEmail },
      owner: { id: holderId, name: name(holderId) },
      preparedBy: { id: file.createdBy, name: name(file.createdBy) },
      handover: handler ? { from: name(handler.addedBy), to: name(handler.staffUserId), at: handler.addedAt.toISOString() } : null,
      createdAt: file.createdAt.toISOString(),
      draft,
      lines: described.lines,
      missing: described.missing,
      check: l.stored.check,
      previousTotalMinor: previousTotal(rows, l.stored.check),
      refusal: l.stored.refusal && { code: l.stored.refusal.code, text: l.stored.refusal.text },
      cost: priced ? costOf(priced.lines) : null,
      needsApproval: r.ctx.needsApproval,
      approval: await approvalView(l, name),
      delivery: {
        choice: file.deliveryChoice as DeskFileView["delivery"]["choice"],
        // The check on the file lasts some hours; after payment the order keeps the checked address.
        emailChecked: deskEmailChecked(file, email, now) || (email !== null && sold?.leadEmail?.trim().toLowerCase() === email),
        codeSentAt: iso(codeSentAt),
      },
      payment,
      ...handCancel(l, stage),
      linkFirst: lastWasLink(l.facts),
      linkChange: link && stage.phase === "link_changed" ? { fromMinor: Number(link.totalMinor), toMinor: changedTotal(link) } : null,
      linkMessage:
        openLink && link && line
          ? linkMessage({
              clientName: inquiry.leadName,
              activity: described.lines.map((d) => d.title).join(" and "),
              // One date for all, or none: the message never names the day of only one of them.
              serviceDate: draft.lines.every((d) => d.serviceDate === line.serviceDate) ? line.serviceDate : null,
              start: draft.lines.length === 1 ? startOf(line) : null,
              guests: must(described.lines[0], "Desk status: the booking has no line").guests,
              totalMinor: Number(link.totalMinor),
              currency: link.currency as Currency,
              expiresAt: link.expiresAt.toISOString(),
            })
          : null,
      ticket,
      crm,
      status: r.status,
      steps,
      notes,
      history: client.history,
      sameActivity: client.same,
      // One activity per order in release 1.
      change: changes[0] && (BOOKED.has(stage.phase) || changes[0].open || changes[0].last) ? changes[0] : null,
      log,
      websiteHotel: inquiry.hotel?.trim() || null,
      sellStop: r.ctx.stop,
      bookingHref: (stage.phase === "attention" || stage.phase === "cancel_waiting") && l.order && r.ctx.manager && hasPermission(actor, BOOKING_PAGE_PERMISSION) ? `/admin/bookings/${encodeURIComponent(l.order.reference)}` : null,
      can: abilities(actor, l, r, holderId, now),
      pollAfterMs: pollAfterMs(lastChange(l), now.getTime()),
    };
  },

  async status(actor, fileId) {
    const file = await loadDeskFile(prisma, actor, fileId, "see");
    const now = new Date();
    const [loaded, limits] = await Promise.all([loadDeskFacts([file], now), readDeskLimits()]);
    const l = must(loaded[0], "Desk status: the booking file was not loaded");
    return readStatus(actor, l, limits, now, await changeMarkOf(l)).status;
  },

  async sellStop(actor) {
    requirePermission(actor, "desk.use");
    return sellStopOf(actor, await readDeskLimits());
  },

  async sold(actor, fileId) {
    requirePermission(actor, "desk.use");
    const order = await prisma.order.findFirst({
      where: { sourceInquiryId: fileId, items: { some: { fulfilmentOrigin: DESK_ORIGIN } } },
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      select: { status: true },
    });
    // The same rule as the refusal a second sale on this file gets.
    return order !== null && paidOrderRefusal(order.status) === "already_sold";
  },

  async unread(actor) {
    requirePermission(actor, "desk.use");
    const now = new Date();
    const since = new Date(now.getTime() - UNREAD_BACK_MS);
    // Only files that can count at all: a request, an unused approval, or a confirmed sale.
    const candidates: Prisma.DeskFileWhereInput = {
      OR: [
        { approvalRequestedAt: { gte: since } },
        { inquiry: { deskApprovals: { some: { usedOrderId: null, usedPayLinkId: null, withdrawnAt: null, expiresAt: { gt: now } } } } },
        { inquiry: { sourcedOrders: { some: { status: { in: ["confirmed", "partially_confirmed"] }, confirmedAt: { gte: since }, items: { some: { fulfilmentOrigin: DESK_ORIGIN } } } } } },
      ],
    };
    const [files, limits] = await Promise.all([prisma.deskFile.findMany({ where: { AND: [visibleTo(actor), candidates] }, orderBy: { createdAt: "desc" }, take: UNREAD_LIMIT }), readDeskLimits()]);
    const [loaded, held] = await Promise.all([loadDeskFacts(files, now), holders(files)]);
    return loaded.filter((l) => {
      const { stage, ctx, status } = readStatus(actor, l, limits, now);
      // For a manager: requests, and tickets nobody opened for 15 minutes.
      if (ctx.manager && status.label.rank === 0) return true;
      const own = held.get(l.file.inquiryId)?.id === actor.id || l.file.approvalRequestedBy === actor.id;
      return own && (stage.phase === "approved" || ticketWaits(stage, ctx));
    }).length;
  },

  async sweepAlerts(limit) {
    // Without an address there is nobody to tell. The website's own sweep already warns about that.
    if (!env().opsAlertEmails.length) return 0;
    // The shared alert outbox keeps its rules: one email per incident and an hourly cap.
    const summary = await createOpsAlertService({
      collect: async (since, now) => [...(await timedIncidents(now, limit)), ...(await deskEventIncidents(since, now, limit))],
      recipients: () => env().opsAlertEmails,
      siteUrl: () => env().NEXT_PUBLIC_SITE_URL,
      dispatch: (i) => notificationService.dispatch({ event: i.event, channel: "email", recipient: i.recipient, orderId: i.orderId ?? undefined, context: i.context as unknown as TemplateContext, once: i.once }),
      now: () => new Date(),
    }).sweep();
    return summary.claimed;
  },
};
