import "server-only";
import type { Prisma } from "@prisma/client";
import { maskPhone } from "@/lib/phone";
import { customerTimeslot } from "@/lib/timeslot";
import { dubaiToday } from "@/lib/utils";
import { hasPermission, requirePermission, type Actor } from "../lib/actor";
import { prisma } from "../lib/db";
import { env } from "../lib/env";
import { Errors } from "../lib/errors";
import { log } from "../lib/logger";
import { enforceRateLimit } from "../lib/rate-limit";
import { bookingStands } from "../services/booking-stands";
import { chargedTotal, itemPayableMinor } from "../services/order.service";
import { paxLabel } from "../services/order-status.service";
import {
  BOOKINGS_EXPORT_MAX,
  BOOKINGS_MAX_PAGES,
  BOOKINGS_PAGE_SIZE,
  type BookingExportRow,
  type BookingFilters,
  type BookingListService,
  type BookingRow,
  type BookingSource,
} from "./after-sale-contracts";
import { ITEM_STATE_SELECT, ORDER_STATE_SELECT, needsPerson, pickupTimeMissing, pickupTimeMissingWhere, stateOf, stateWhere } from "./booking-list-state";
import { SEARCH_MIN, isDayView } from "./booking-list-query";
import type { DeskActor } from "./contracts";
import { isFileId } from "./desk-access";
import { NOT_ERASED } from "./desk-notes.service";
import { visibleTo } from "./desk-status.service";

/**
 * "All bookings" (doc 34 §3.1): one row per booked activity, over Desk, website and manual orders.
 * Who sees what is decided in the query, never on loaded rows. No supplier cost or margin is selected.
 */

const ORIGIN: Record<BookingSource, string> = { desk: "staff_desk", website: "instant_checkout", manual: "assisted_conversion" };
const sourceOf = (origin: string): BookingSource => (origin === ORIGIN.desk ? "desk" : origin === ORIGIN.website ? "website" : "manual");

/* ------------------------------------------------------------------- scope */

function scopeOf(actor: Actor): "all" | "own" {
  if (hasPermission(actor, "desk.approve") || hasPermission(actor, "tickets.view")) return "all";
  requirePermission(actor, "desk.use");
  return "own";
}

/** Own: the Desk orders of the files this person may open, by the same rule as the Desk's list. */
function scopeWhere(actor: Actor): Prisma.OrderItemWhereInput {
  if (scopeOf(actor) === "all") return {};
  // An actor without an id would make the rule below empty, and an empty rule matches everything.
  if (!actor.id) throw Errors.unauthorized();
  return { fulfilmentOrigin: ORIGIN.desk, order: { sourceInquiry: { is: { deskFile: { is: visibleTo(actor as DeskActor) } } } } };
}

/* ------------------------------------------------------------------ search */

type SearchKind = "email" | "phone" | "reference" | "name";
const SEARCHES_PER_MINUTE = 60;
/** Typed `%`, `_` and `\` are letters, not wildcards. */
const literal = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/**
 * A phone only by its last four digits or as a whole number, and an email only as a whole address, so a
 * masked contact cannot be guessed piece by piece. A leading zero belongs to the last four, not to a number typed the local way.
 */
function searchOf(q: string): { kinds: SearchKind[]; where: Prisma.OrderItemWhereInput } {
  if (q.includes("@")) return { kinds: ["email"], where: { order: { leadEmail: { in: [q, q.toLowerCase()] } } } };
  const any: Prisma.OrderItemWhereInput[] = [];
  const kinds: SearchKind[] = [];
  const phoneShaped = /^[+\d][\d\s()-]*$/.test(q);
  const typed = q.replace(/\D/g, "");
  const digits = typed.length === 4 ? typed : typed.replace(/^0+/, "");
  if (phoneShaped && (typed.length === 4 || digits.length >= 8)) {
    kinds.push("phone");
    any.push({ order: { leadPhone: { endsWith: digits } } });
  }
  if (/^out-/i.test(q) || (!/\s/.test(q) && /\d/.test(q))) {
    kinds.push("reference");
    any.push({ order: { reference: { contains: literal(q.toUpperCase()) } } }, { supplierBookings: { some: { OR: [{ supplierBookingId: q }, { clientRef: q.toUpperCase() }] } } });
  } else if (!phoneShaped) {
    kinds.push("name");
    any.push({ order: { leadName: { contains: literal(q), mode: "insensitive" } } });
  }
  return { kinds, where: { OR: any } };
}

/* ------------------------------------------------------------------- query */

const dateOf = (key: string) => new Date(`${key}T00:00:00Z`);

/** Null: no row can match. */
function whereOf(actor: Actor, f: BookingFilters, today: string): { where: Prisma.OrderItemWhereInput; kinds: SearchKind[] } | null {
  const and: Prisma.OrderItemWhereInput[] = [scopeWhere(actor)];
  if (f.from && f.to) and.push({ serviceDate: { gte: dateOf(f.from), lte: dateOf(f.to) } });
  if (f.state !== "all") and.push(stateWhere(f.state, today));
  if (f.noPickupTime) and.push(pickupTimeMissingWhere(today));
  if (scopeOf(actor) === "all") {
    if (f.source !== "all") and.push({ fulfilmentOrigin: ORIGIN[f.source] });
    if (f.soldBy !== null) {
      if (!isFileId(f.soldBy)) return null;
      and.push({ staffAuthorisations: { some: { authorisedBy: f.soldBy } } });
    }
  }
  let kinds: SearchKind[] = [];
  if (f.q) {
    if (f.q.length < SEARCH_MIN) return null;
    const search = searchOf(f.q);
    kinds = search.kinds;
    if (!kinds.length) return null;
    and.push(search.where);
  }
  return { where: { AND: and }, kinds };
}

async function limitSearches(actor: Actor, f: BookingFilters): Promise<void> {
  if (f.q) await enforceRateLimit({ key: `bookings.search:${actor.id}`, limit: SEARCHES_PER_MINUTE, windowSeconds: 60 });
}

/** The kind and the number of rows only: what was typed may be a person's name or number. */
function logSearch(kinds: SearchKind[], rows: number): void {
  if (kinds.length) log.info("bookings.searched", { kind: kinds.join("+"), rows });
}

/* ------------------------------------------------------------------- times */

const clock = (minutes: number | null | undefined): string | null =>
  minutes == null ? null : `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const startOf = (i: { timeslot: string | null; supplierBookings: { startMinutes: number | null }[] }): string | null => clock(i.supplierBookings[0]?.startMinutes) ?? customerTimeslot(i.timeslot);

const SORT_SELECT = {
  id: true,
  serviceDate: true,
  timeslot: true,
  order: { select: { leadName: true } },
  supplierBookings: { orderBy: { attempt: "desc" }, take: 1, select: { startMinutes: true, pickupTimeMinutes: true } },
} satisfies Prisma.OrderItemSelect;

/**
 * The item ids of one page, in the order of the list; the id decides between equals, so pages never overlap.
 *
 * With dates: day, start, pickup, client. The start is a number on the supplier booking or a text on the item,
 * which the database cannot sort as one, so light rows of the asked days are sorted here. They are bounded by
 * the 92 days and by the cap; a list above the cap is in date order only.
 */
async function orderedIds(where: Prisma.OrderItemWhereInput, dated: boolean, total: number, skip: number, take: number): Promise<string[]> {
  if (dated && total <= BOOKINGS_EXPORT_MAX) {
    const rows = await prisma.orderItem.findMany({ where, take: BOOKINGS_EXPORT_MAX, orderBy: [{ serviceDate: "asc" }, { id: "asc" }], select: SORT_SELECT });
    const keyed = rows.map((r) => ({ id: r.id, day: r.serviceDate.getTime(), at: `${startOf(r) ?? "~"} ${clock(r.supplierBookings[0]?.pickupTimeMinutes) ?? "~"}`, name: r.order.leadName.toLowerCase() }));
    const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    keyed.sort((a, b) => a.day - b.day || text(a.at, b.at) || text(a.name, b.name) || text(a.id, b.id));
    return keyed.slice(skip, skip + take).map((r) => r.id);
  }
  const orderBy: Prisma.OrderItemOrderByWithRelationInput[] = dated ? [{ serviceDate: "asc" }, { id: "asc" }] : [{ order: { placedAt: "desc" } }, { id: "desc" }];
  return (await prisma.orderItem.findMany({ where, skip, take, orderBy, select: { id: true } })).map((r) => r.id);
}

/* -------------------------------------------------------------------- rows */

export const BOOKING_ROW_SELECT = {
  id: true,
  ...ITEM_STATE_SELECT,
  titleSnapshot: true,
  variantNameSnapshot: true,
  timeslot: true,
  pax: true,
  supplierBookings: { ...ITEM_STATE_SELECT.supplierBookings, select: { ...ITEM_STATE_SELECT.supplierBookings.select, startMinutes: true, bookingKind: true } },
  staffAuthorisations: { orderBy: { authorisedAt: "desc" }, take: 1, select: { authoriser: { select: { fullName: true, whatsappDisplayName: true } } } },
  order: { select: { ...ORDER_STATE_SELECT, id: true, reference: true, leadName: true, leadPhone: true, specialRequests: true, sourceInquiryId: true } },
} satisfies Prisma.OrderItemSelect;
type ItemRow = Prisma.OrderItemGetPayload<{ select: typeof BOOKING_ROW_SELECT }>;

/** For the file: what the client paid for the activity, when, and the operator's own number. */
export const BOOKING_EXPORT_SELECT = {
  ...BOOKING_ROW_SELECT,
  chargedCurrency: true,
  chargedAmountMinor: true,
  discountAllocMinor: true,
  taxAllocMinor: true,
  totalInr: true,
  totalAed: true,
  supplierBookings: { ...BOOKING_ROW_SELECT.supplierBookings, select: { ...BOOKING_ROW_SELECT.supplierBookings.select, supplierBookingId: true } },
  order: { select: { ...BOOKING_ROW_SELECT.order.select, currency: true, paidAt: true } },
} satisfies Prisma.OrderItemSelect;

/** What the list and the file both show. */
function sharedOf(i: ItemRow, today: string) {
  const newest = i.supplierBookings[0];
  const seller = i.staffAuthorisations[0]?.authoriser;
  const start = startOf(i);
  const { text, tone } = stateOf(i, today);
  // A pickup time counts only for a booking that stands.
  const pickupAt = clock(i.supplierBookings.find(bookingStands)?.pickupTimeMinutes);
  return {
    orderId: i.order.id,
    orderItemId: i.id,
    reference: i.order.reference,
    source: sourceOf(i.fulfilmentOrigin),
    soldBy: seller ? (seller.whatsappDisplayName ?? seller.fullName) : null,
    travelDate: i.serviceDate.toISOString().slice(0, 10),
    startTime: start,
    openDated: start === null && newest?.bookingKind === "ticket_only",
    pickup: i.pickupHotelNameSnapshot === null ? null : { hotel: i.pickupHotelNameSnapshot, time: pickupAt },
    clientName: i.order.leadName,
    title: i.titleSnapshot,
    option: i.variantNameSnapshot,
    guests: paxLabel(i.pax),
    state: { text, tone },
  };
}

function inOrder<T extends { id: string }>(ids: string[], rows: T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** The page behind a reference, for this person. */
async function linksFor(actor: Actor, items: ItemRow[]): Promise<(i: ItemRow) => string | null> {
  const fileIds = [...new Set(items.filter((i) => i.fulfilmentOrigin === ORIGIN.desk).flatMap((i) => i.order.sourceInquiryId ?? []))];
  const opensDesk = env().STAFF_DESK_ENABLED && hasPermission(actor, "desk.use") && Boolean(actor.id);
  const files = opensDesk && fileIds.length ? await prisma.deskFile.findMany({ where: { AND: [{ inquiryId: { in: fileIds } }, visibleTo(actor as DeskActor)] }, select: { inquiryId: true } }) : [];
  const mine = new Set(files.map((f) => f.inquiryId));
  const opensBookings = hasPermission(actor, "orders.view_all");
  return (i) => {
    const file = i.order.sourceInquiryId;
    if (i.fulfilmentOrigin === ORIGIN.desk && file && mine.has(file)) return `/admin/desk/${file}`;
    return opensBookings ? `/admin/bookings/${i.order.reference}` : null;
  };
}

/** The newest note our team wrote on each Desk file of the page. */
async function newestNotes(items: ItemRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(items.filter((i) => i.fulfilmentOrigin === ORIGIN.desk).flatMap((i) => i.order.sourceInquiryId ?? []))];
  if (!ids.length) return new Map();
  const rows = await prisma.inquiryEvent.findMany({
    where: { inquiryId: { in: ids }, kind: "note", actorType: { in: ["agent", "admin"] }, note: { not: null }, inquiry: { is: NOT_ERASED } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["inquiryId"],
    select: { inquiryId: true, note: true },
  });
  return new Map(rows.map((r) => [r.inquiryId, r.note ?? ""]));
}

/* ----------------------------------------------------------------- service */

export const bookingListService: BookingListService = {
  scope: scopeOf,

  async list(actor, filters) {
    const today = dubaiToday();
    const asked = whereOf(actor, filters, today);
    const none = { rows: [], total: 0, page: 1, pageSize: BOOKINGS_PAGE_SIZE };
    await limitSearches(actor, filters);
    if (!asked) return none;
    const total = await prisma.orderItem.count({ where: asked.where });
    logSearch(asked.kinds, total);
    if (!total) return none;

    const page = Math.min(Math.max(1, filters.page), BOOKINGS_MAX_PAGES, Math.ceil(total / BOOKINGS_PAGE_SIZE));
    const ids = await orderedIds(asked.where, filters.from !== null, total, (page - 1) * BOOKINGS_PAGE_SIZE, BOOKINGS_PAGE_SIZE);
    const items = inOrder(ids, await prisma.orderItem.findMany({ where: { id: { in: ids } }, select: BOOKING_ROW_SELECT }));
    const day = isDayView(filters);
    const [href, notes] = await Promise.all([linksFor(actor, items), day ? newestNotes(items) : new Map<string, string>()]);
    const rows = items.map(
      (i): BookingRow => ({
        ...sharedOf(i, today),
        href: href(i),
        pickupTimeMissing: pickupTimeMissing(i, today),
        phoneMasked: maskPhone(i.order.leadPhone),
        needsPerson: needsPerson(i),
        specialRequest: day ? i.order.specialRequests?.trim() || null : null,
        teamNote: (i.order.sourceInquiryId && notes.get(i.order.sourceInquiryId)) || null,
      }),
    );
    return { rows, total, page, pageSize: BOOKINGS_PAGE_SIZE };
  },

  async counts(actor) {
    if (scopeOf(actor) !== "all") return null;
    const today = dubaiToday();
    const tomorrow = new Date(dateOf(today).getTime() + 86_400_000);
    const [refunds, remedies, requests, changeRequests, tomorrowWithoutPickupTime] = await Promise.all([
      // The same three as the queue "Refunds and exceptions" the count links to (ops-queue.service.ts).
      prisma.refund.count({ where: { status: "failed" } }),
      prisma.customerRemedy.count({ where: { status: "failed" } }),
      prisma.cancellationRequest.count({ where: { status: { in: ["refund_failed", "exception_open"] } } }),
      prisma.bookingChangeRequest.count({ where: { status: "open" } }),
      prisma.orderItem.count({ where: { AND: [{ serviceDate: tomorrow }, pickupTimeMissingWhere(today)] } }),
    ]);
    return { refundsWaiting: refunds + remedies + requests, changeRequests, tomorrowWithoutPickupTime };
  },

  async sellers(actor) {
    if (scopeOf(actor) !== "all") throw Errors.forbidden("desk.approve | tickets.view");
    const rows = await prisma.adminUser.findMany({ where: { staffAuthorisations: { some: {} } }, select: { id: true, fullName: true, whatsappDisplayName: true } });
    return rows.map((r) => ({ id: r.id, name: r.whatsappDisplayName ?? r.fullName })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  },

  async exportRows(actor, filters) {
    requirePermission(actor, "desk.approve");
    const today = dubaiToday();
    const asked = whereOf(actor, filters, today);
    await limitSearches(actor, filters);
    if (!asked) return { rows: [], total: 0 };
    const total = await prisma.orderItem.count({ where: asked.where });
    logSearch(asked.kinds, total);
    if (!total) return { rows: [], total };
    const ids = await orderedIds(asked.where, filters.from !== null, total, 0, BOOKINGS_EXPORT_MAX);
    const items = inOrder(ids, await prisma.orderItem.findMany({ where: { id: { in: ids } }, select: BOOKING_EXPORT_SELECT }));
    const rows = items.map((i): BookingExportRow => {
      const currency = i.chargedCurrency ?? i.order.currency;
      return {
        ...sharedOf(i, today),
        phoneLast4: i.order.leadPhone.replace(/\D/g, "").slice(-4),
        // Rows written before amounts were kept per item have their total only.
        saleMinor: Number(itemPayableMinor(i) ?? chargedTotal({ currency, totalInr: i.totalInr, totalAed: i.totalAed })),
        currency,
        paidAt: i.order.paidAt?.toISOString() ?? null,
        operatorReference: i.supplierBookings[0]?.supplierBookingId ?? null,
      };
    });
    return { rows, total };
  },
};
