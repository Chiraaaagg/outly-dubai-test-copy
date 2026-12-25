import "server-only";
import type { Prisma } from "@prisma/client";
import { maskPhone } from "@/lib/phone";
import { dubaiToday } from "@/lib/utils";
import { hasPermission, requireAnyPermission, requirePermission, type Actor } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { Errors, isAppError } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { cleanText } from "../domain/spam";
import { bookingStands, WAS_CONFIRMED } from "../services/booking-stands";
import {
  CHANGE_DETAILS_MAX,
  CHANGE_DETAILS_MIN,
  CHANGE_EVIDENCE_MAX,
  CHANGE_KINDS,
  CHANGE_OUTCOMES,
  CHANGE_PAGE_SIZE,
  CHANGE_REASON_MAX,
  CHANGE_REFERENCE_MAX,
  OPERATOR_CHANGES_OFFERED,
  type ChangeKind,
  type ChangeOutcome,
  type ChangeRequestService,
  type ChangeRequestView,
  type ChangeSlot,
} from "./after-sale-contracts";
import { activityStart, changeAnswerBy } from "./change-answer-time";
import { isFileId, loadDeskFile, lockDeskFile, type DeskDb } from "./desk-access";
import { serviceDay } from "./desk-labels";

/**
 * Change requests (doc 34 section 3.3): what a client asks to change on a booked activity, with a time by which a
 * manager answers. It is a record only. Nothing here cancels, books, refunds or writes to anyone, and no code that
 * does may read this table (change-request.unit.test.ts).
 *
 * Who may do what:
 *  - see: whoever may open the booking, on the Bookings page (`orders.view_all`) or as a Desk file (desk-access.ts);
 *  - read its words: the same people, but on the Bookings page not without `customers.view_pii`, as they often name the client;
 *  - record: on a Desk order whoever may act on the file, on any other order `orders.view_all` and `orders.amend`;
 *  - close: someone who may see it and holds `desk.approve`, or both rights a staff cancellation needs.
 */

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const isKind = (k: string): k is ChangeKind => Object.hasOwn(CHANGE_KINDS, k);
const isOutcome = (o: string): o is ChangeOutcome => Object.hasOwn(CHANGE_OUTCOMES, o);

const seesAll = (actor: Actor): boolean => hasPermission(actor, "orders.view_all");
/** On an order that is no Desk sale. Reading orders alone, as Read-only and Finance do, writes nothing. */
const mayAmend = (actor: Actor): boolean => seesAll(actor) && hasPermission(actor, "orders.amend");
const mayAnswer = (actor: Actor): boolean => hasPermission(actor, "desk.approve") || (hasPermission(actor, "orders.cancel") && hasPermission(actor, "refunds.initiate"));
/** Someone who has to answer reads what was asked. */
const seesWords = (actor: Actor): boolean => hasPermission(actor, "customers.view_pii") || mayAnswer(actor);
/** The answer form is at the top of the page, not at the activity (change-panel.tsx). */
const bookingPage = (reference: string, itemId: string): string => `/admin/bookings/${encodeURIComponent(reference)}#change-${itemId}`;

/* ------------------------------------------------------------------- reads */

const PERSON = { select: { fullName: true, whatsappDisplayName: true } } satisfies Prisma.AdminUserDefaultArgs;
const REQUEST_SELECT = {
  id: true,
  orderItemId: true,
  kind: true,
  details: true,
  wantedDate: true,
  status: true,
  requestedBy: true,
  requestedAt: true,
  dueAt: true,
  resolvedBy: true,
  resolvedAt: true,
  outcomeNote: true,
  newOrderReference: true,
  requester: PERSON,
  resolver: PERSON,
} satisfies Prisma.BookingChangeRequestSelect;
type RequestRow = Prisma.BookingChangeRequestGetPayload<{ select: typeof REQUEST_SELECT }>;

const ITEM_SELECT = {
  id: true,
  titleSnapshot: true,
  serviceDate: true,
  timeslot: true,
  status: true,
  fulfilmentOrigin: true,
  supplierBookings: { orderBy: { attempt: "desc" }, take: 1, select: { state: true, startMinutes: true, events: WAS_CONFIRMED } },
  // One that is made or waited for. A question to our team ("exception") cancels nothing yet.
  cancellationRequests: { where: { kind: "supported", closedAt: null }, take: 1, select: { id: true } },
} satisfies Prisma.OrderItemSelect;
const ORDER_SELECT = {
  id: true,
  reference: true,
  status: true,
  sourceInquiryId: true,
  items: { orderBy: [{ serviceDate: "asc" }, { id: "asc" }], select: ITEM_SELECT },
} satisfies Prisma.OrderSelect;
type OrderRow = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;
type ItemState = Pick<OrderRow["items"][number], "status"> & { supplierBookings: { state: string }[] };

function viewOf(actor: Actor, r: RequestRow): ChangeRequestView {
  const nameOf = (p: RequestRow["requester"] | null): string => p?.whatsappDisplayName ?? p?.fullName ?? "Unknown";
  return {
    id: r.id,
    orderItemId: r.orderItemId,
    kind: r.kind as ChangeKind,
    details: r.details,
    wantedDate: r.wantedDate ? isoDay(r.wantedDate) : null,
    askedBy: nameOf(r.requester),
    mine: r.requestedBy === actor.id,
    askedAt: r.requestedAt.toISOString(),
    answerBy: r.dueAt.toISOString(),
    closed: r.resolvedAt
      ? { outcome: r.status as ChangeOutcome, by: nameOf(r.resolver), mine: r.resolvedBy === actor.id, at: r.resolvedAt.toISOString(), reason: r.outcomeNote, newReference: r.newOrderReference }
      : null,
  };
}

/** The request for someone who may not see client details: that there is one, its kind, times and outcome. */
const withoutWords = (v: ChangeRequestView): ChangeRequestView => ({
  ...v,
  details: "Hidden for your role",
  closed: v.closed && { ...v.closed, reason: v.closed.reason && "Hidden for your role", newReference: null },
});

/** The Desk file of an order sold on the Desk, else null. */
const deskFileOf = (order: { sourceInquiryId: string | null; items: { fulfilmentOrigin: string }[] }): string | null =>
  order.items.some((i) => i.fulfilmentOrigin === "staff_desk") ? order.sourceInquiryId : null;

const ORDER_ENDED: ReadonlySet<string> = new Set(["cancelled", "refunded"]);
/** Booked and confirmed. A sale made by hand has no supplier booking; there the item itself says so. */
function isBooked(item: OrderRow["items"][number], orderStatus: string): boolean {
  if (item.cancellationRequests.length) return false;
  const newest = item.supplierBookings[0];
  return newest ? bookingStands(newest) : item.status === "confirmed" && !ORDER_ENDED.has(orderStatus);
}
function isCancelled(item: ItemState, orderStatus: string): boolean {
  const newest = item.supplierBookings[0];
  return newest ? newest.state === "cancelled" : item.status === "cancelled" || ORDER_ENDED.has(orderStatus);
}

/** Desk access as the Desk decides it. It reads the id and the permissions only. */
const deskFileFor = (db: DeskDb, actor: Actor, fileId: string, need: "see" | "act") => loadDeskFile(db, { ...actor, id: actor.id ?? "", sessionId: "" }, fileId, need);

/** Throws unless this person may open the booking. */
async function mustSee(db: DeskDb, actor: Actor, fileId: string | null): Promise<void> {
  if (seesAll(actor)) return;
  if (!fileId) throw Errors.forbidden("orders.view_all");
  await deskFileFor(db, actor, fileId, "see");
}

/** Whether `open` would take a request from this person for this order. */
async function mayRecord(actor: Actor, fileId: string | null): Promise<boolean> {
  if (!actor.id) return false;
  if (!fileId) return mayAmend(actor);
  if (!hasPermission(actor, "desk.use")) return false;
  return deskFileFor(prisma, actor, fileId, "act").then(
    () => true,
    (e: unknown) => {
      if (isAppError(e)) return false;
      throw e;
    },
  );
}

const auditTo = (orderId: string, fileId: string | null) => (fileId ? { type: "desk_file", id: fileId } : { type: "order", id: orderId });

/** A real calendar day, "YYYY-MM-DD". */
function dayOf(value: string): Date | null {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  return d && !Number.isNaN(d.getTime()) && isoDay(d) === value ? d : null;
}

/* ----------------------------------------------------------------- service */

export const changeRequestService: ChangeRequestService = {
  async open(actor, input) {
    requireAnyPermission(actor, ["desk.use", "orders.view_all"]);
    const askedBy = actor.id;
    if (!askedBy) throw Errors.forbidden();
    if (!isFileId(input.orderItemId)) throw Errors.notFound("Booking");
    if (!isKind(input.kind)) throw Errors.validation({ kind: "Choose what should change." });
    const kind = input.kind;
    // One character over a limit is kept, so a long text is refused and never cut.
    const details = cleanText(input.details, CHANGE_DETAILS_MAX + 1) ?? "";
    if (details.length < CHANGE_DETAILS_MIN) throw Errors.validation({ details: `Write at least ${CHANGE_DETAILS_MIN} characters.` });
    if (details.length > CHANGE_DETAILS_MAX) throw Errors.validation({ details: `Write at most ${CHANGE_DETAILS_MAX} characters.` });
    const now = new Date();
    const wantedDate = kind === "date" && input.wantedDate ? dayOf(input.wantedDate) : null;
    if (kind === "date" && input.wantedDate && (!wantedDate || isoDay(wantedDate) < dubaiToday(now))) throw Errors.validation({ wantedDate: "Choose today or a later day." });

    return prisma.$transaction(async (tx) => {
      const found = await tx.orderItem.findUnique({ where: { id: input.orderItemId }, select: { fulfilmentOrigin: true, order: { select: { id: true, sourceInquiryId: true } } } });
      if (!found) throw Errors.notFound("Booking");
      const fileId = deskFileOf({ sourceInquiryId: found.order.sourceInquiryId, items: [found] });
      if (fileId) {
        await lockDeskFile(tx, fileId);
        await deskFileFor(tx, actor, fileId, "act");
      } else {
        requirePermission(actor, "orders.view_all");
        requirePermission(actor, "orders.amend");
      }

      const already = await openOf(tx, input.orderItemId);
      if (already) return viewOf(actor, already);

      const order = await tx.order.findUniqueOrThrow({ where: { id: found.order.id }, select: { status: true } });
      const item = await tx.orderItem.findUniqueOrThrow({ where: { id: input.orderItemId }, select: ITEM_SELECT });
      if (!isBooked(item, order.status)) throw Errors.conflict("This booking is cancelled or not confirmed, so no change can be recorded.");
      const day = isoDay(item.serviceDate);
      if (day < dubaiToday(now)) throw Errors.conflict("The travel day is over, so no change can be recorded.");

      const id = uuidv7();
      // Outside the Desk no lock is held: the unique index decides between two presses, and the loser waits here for the winner.
      const written = await tx.bookingChangeRequest.createMany({
        data: [
          {
            id,
            orderId: found.order.id,
            orderItemId: item.id,
            inquiryId: fileId,
            kind,
            details,
            wantedDate,
            requestedBy: askedBy,
            requestedAt: now,
            dueAt: changeAnswerBy(now, activityStart(day, item.supplierBookings[0]?.startMinutes, item.timeslot)),
          },
        ],
        skipDuplicates: true,
      });
      if (written.count) await audit(actor, fileId ? "desk.change_requested" : "booking.change_requested", auditTo(found.order.id, fileId), { after: { kind, detailsLength: details.length } }, tx);
      const row = await openOf(tx, item.id);
      if (!row) throw Errors.conflict("Someone else just closed a request for this booking. Reload the page.");
      return viewOf(actor, row);
    }, TX_OPTIONS);
  },

  async close(actor, input) {
    if (!mayAnswer(actor) || !actor.id) throw Errors.forbidden("desk.approve");
    if (!isFileId(input.id)) throw Errors.notFound("Change request");
    const outcome = input.outcome;
    if (!isOutcome(outcome) || (outcome === "changed" && !OPERATOR_CHANGES_OFFERED)) throw Errors.validation({ outcome: "Choose the outcome." });
    // Only what belongs to the outcome is stored.
    const reason = (outcome === "refused" || outcome === "changed" ? cleanText(input.reason, CHANGE_REASON_MAX + 1) : null) ?? null;
    const newReference = (outcome === "rebooked" ? cleanText(input.newReference, CHANGE_REFERENCE_MAX + 1) : null) ?? null;
    const evidenceRef = (outcome === "changed" ? cleanText(input.evidenceRef, CHANGE_EVIDENCE_MAX + 1) : null) ?? null;
    if (outcome === "refused" && !reason) throw Errors.validation({ reason: "Write the reason." });
    if (reason && reason.length > CHANGE_REASON_MAX) throw Errors.validation({ reason: `Write at most ${CHANGE_REASON_MAX} characters.` });
    if (newReference && newReference.length > CHANGE_REFERENCE_MAX) throw Errors.validation({ newReference: `Write at most ${CHANGE_REFERENCE_MAX} characters.` });
    if (evidenceRef && evidenceRef.length > CHANGE_EVIDENCE_MAX) throw Errors.validation({ evidenceRef: `Write at most ${CHANGE_EVIDENCE_MAX} characters.` });

    return prisma.$transaction(async (tx) => {
      const request = await tx.bookingChangeRequest.findUnique({
        where: { id: input.id },
        select: { orderId: true, order: { select: { sourceInquiryId: true, items: { select: { fulfilmentOrigin: true } } } } },
      });
      if (!request) throw Errors.notFound("Change request");
      const fileId = deskFileOf(request.order);
      await mustSee(tx, actor, fileId);
      const written = await tx.bookingChangeRequest.updateMany({
        where: { id: input.id, status: "open" },
        data: { status: outcome, resolvedBy: actor.id, resolvedAt: new Date(), outcomeNote: reason, evidenceRef, newOrderReference: newReference },
      });
      const row = viewOf(actor, await tx.bookingChangeRequest.findUniqueOrThrow({ where: { id: input.id }, select: REQUEST_SELECT }));
      if (written.count) {
        const lengths = { reasonLength: reason?.length ?? 0, newReferenceLength: newReference?.length ?? 0, evidenceRefLength: evidenceRef?.length ?? 0 };
        await audit(actor, fileId ? "desk.change_closed" : "booking.change_closed", auditTo(request.orderId, fileId), { after: { kind: row.kind, outcome, ...lengths } }, tx);
        return row;
      }
      // The same person's second press answers what the first one stored.
      if (row.closed?.mine && row.closed.outcome === outcome) return row;
      throw Errors.conflict(`${row.closed?.mine ? "You" : (row.closed?.by ?? "Someone else")} already closed this request: ${CHANGE_OUTCOMES[row.closed?.outcome ?? outcome]}. Reload the page.`);
    }, TX_OPTIONS);
  },

  async listOpen(actor, page) {
    requireAnyPermission(actor, ["desk.approve", "tickets.view"]);
    const total = await prisma.bookingChangeRequest.count({ where: { status: "open" } });
    // A page that ran empty meanwhile shows the last one.
    const shown = Math.min(Math.max(1, Math.trunc(page) || 1), Math.max(1, Math.ceil(total / CHANGE_PAGE_SIZE)));
    const rows = await prisma.bookingChangeRequest.findMany({
      where: { status: "open" },
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      skip: (shown - 1) * CHANGE_PAGE_SIZE,
      take: CHANGE_PAGE_SIZE,
      select: {
        ...REQUEST_SELECT,
        inquiryId: true,
        order: { select: { reference: true, status: true, leadName: true, leadPhone: true } },
        orderItem: { select: { titleSnapshot: true, serviceDate: true, status: true, supplierBookings: { orderBy: { attempt: "desc" }, take: 1, select: { state: true } } } },
      },
    });
    const deskManager = hasPermission(actor, "desk.approve") && hasPermission(actor, "desk.use");
    return {
      rows: rows.map((r) => ({
        request: viewOf(actor, r),
        reference: r.order.reference,
        href: seesAll(actor) ? bookingPage(r.order.reference, r.orderItemId) : deskManager && r.inquiryId ? `/admin/desk/${r.inquiryId}` : null,
        clientName: r.order.leadName,
        phoneMasked: maskPhone(r.order.leadPhone),
        title: r.orderItem.titleSnapshot,
        travelDate: isoDay(r.orderItem.serviceDate),
        cancelledSince: isCancelled(r.orderItem, r.order.status),
      })),
      total,
      page: shown,
      pageSize: CHANGE_PAGE_SIZE,
    };
  },

  async countOpen(actor) {
    requireAnyPermission(actor, ["desk.approve", "tickets.view"]);
    return prisma.bookingChangeRequest.count({ where: { status: "open" } });
  },

  async forOrder(actor, orderId) {
    requireAnyPermission(actor, ["desk.use", "orders.view_all"]);
    if (!isFileId(orderId)) throw Errors.notFound("Booking");
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: ORDER_SELECT });
    if (!order) throw Errors.notFound("Booking");
    const fileId = deskFileOf(order);
    await mustSee(prisma, actor, fileId);
    const [requests, mayAsk] = await Promise.all([
      prisma.bookingChangeRequest.findMany({ where: { orderId }, orderBy: [{ requestedAt: "desc" }, { id: "desc" }], select: REQUEST_SELECT }),
      mayRecord(actor, fileId),
    ]);
    const today = dubaiToday(new Date());
    const canAnswer = mayAnswer(actor);
    // Whoever got here without `orders.view_all`, or may act on the Desk file, sees the client there.
    const readsWords = !seesAll(actor) || mayAsk || seesWords(actor);
    return order.items.map((item): ChangeSlot => {
      const own = requests.filter((r) => r.orderItemId === item.id).map((r) => (readsWords ? viewOf(actor, r) : withoutWords(viewOf(actor, r))));
      const open = own.find((r) => !r.closed) ?? null;
      const day = isoDay(item.serviceDate);
      return {
        orderItemId: item.id,
        what: `${item.titleSnapshot}, ${serviceDay(day)}`,
        open,
        // One item has one request at a time, so the newest asked is also the newest closed.
        last: own.find((r) => r.closed) ?? null,
        canAsk: mayAsk && !open && day >= today && isBooked(item, order.status),
        canAnswer,
        cancelledSince: open !== null && isCancelled(item, order.status),
        answerHref: open && canAnswer && seesAll(actor) ? bookingPage(order.reference, item.id) : null,
      };
    });
  },

  async ofOrders(orderIds) {
    const found = new Map<string, { mark: string; answerBy: string | null }>();
    if (!orderIds.length) return found;
    const rows = await prisma.bookingChangeRequest.findMany({ where: { orderId: { in: [...orderIds] } }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], select: { id: true, orderId: true, status: true, dueAt: true } });
    for (const r of rows) {
      const own = found.get(r.orderId);
      // The earliest time of the open ones comes first.
      found.set(r.orderId, { mark: `${own?.mark ?? ""}${r.id}:${r.status};`, answerBy: own?.answerBy ?? (r.status === "open" ? r.dueAt.toISOString() : null) });
    }
    return found;
  },
};

/** The item's open request. */
function openOf(tx: Tx, orderItemId: string): Promise<RequestRow | null> {
  return tx.bookingChangeRequest.findFirst({ where: { orderItemId, status: "open" }, select: REQUEST_SELECT });
}
