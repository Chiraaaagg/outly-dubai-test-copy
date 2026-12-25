import "server-only";
import type { OrderItemStatus, OrderStatus, Prisma, SupplierBookingState } from "@prisma/client";
import { hasPermission } from "../lib/actor";
import { prisma } from "../lib/db";
import { log } from "../lib/logger";
import type { ClientHistoryView, SameActivityView } from "./after-sale-contracts";
import type { DeskActor, DeskLineDraft } from "./contracts";
import { isFileId, loadDeskFile } from "./desk-access";
import { isDeskRefusal } from "./desk-refusal";

/**
 * What this client booked before, and whether they already hold the drafted activity on that
 * date (doc 34 §3.2, §4.2). Orders are found by the phone number, wherever they were sold.
 *
 * It leaves the server as a count, one title and one date. A reference or a link goes only to
 * someone who may open that booking. No price, seller, phone or email is read.
 */

/** Paid orders. One that was booked and cancelled later keeps its `confirmed`, so it counts; one that was never booked ends as `refunded`. */
const BOOKED: OrderStatus[] = ["paid", "supplier_pending", "confirmed", "partially_confirmed", "completed"];
/** Orders under which the client holds nothing. An open payment is not one of them: the client may be paying it now. */
const NOTHING_HELD: OrderStatus[] = ["payment_failed", "cancelled", "refunded"];
/** Activities the client did not get, on an order that may hold others. */
const NOT_GOT: OrderItemStatus[] = ["cancelled", "rejected"];
/** Supplier attempts that ended without a booking. Order and item keep `confirmed` when a booking is cancelled later: only this row says so. */
const ENDED: SupplierBookingState[] = ["rejected", "not_created", "expired", "cancelled"];
/** Counted up to here: 99 is exact, 100 reads "99 or more". */
const COUNT_LIMIT = 100;

/** Some orders have no phone, and an erased client's phone is a marker: neither may match anything. */
const E164 = /^\+[1-9]\d{6,14}$/;

const REFERENCE = {
  reference: true,
  sourceInquiryId: true,
} satisfies Prisma.OrderSelect;

/** Orders of this phone, this file's own aside. An order without a lead has no `sourceInquiryId`, and `not` alone would drop it. */
const othersOf = (phone: string, fileId: string) => ({ leadPhone: phone, OR: [{ sourceInquiryId: null }, { sourceInquiryId: { not: fileId } }] }) satisfies Prisma.OrderWhereInput;

/** Where this person may open the booking: the Desk file it was sold on, else the booking page. Null when neither. */
async function hrefFor(actor: DeskActor, order: { reference: string; sourceInquiryId: string | null }, soldOnDesk: boolean): Promise<string | null> {
  if (soldOnDesk && order.sourceInquiryId) {
    try {
      await loadDeskFile(prisma, actor, order.sourceInquiryId, "see");
      return `/admin/desk/${order.sourceInquiryId}`;
    } catch (err) {
      if (!isDeskRefusal(err)) throw err;
    }
  }
  return hasPermission(actor, "orders.view_all") ? `/admin/bookings/${encodeURIComponent(order.reference)}` : null;
}

async function earlier(actor: DeskActor, fileId: string, phone: string, sold: boolean): Promise<ClientHistoryView | null> {
  // On a sold file "before" means before its own sale.
  const own = sold ? await prisma.order.findFirst({ where: { sourceInquiryId: fileId, status: { in: BOOKED } }, orderBy: { placedAt: "asc" }, select: { placedAt: true } }) : null;
  const where = { ...othersOf(phone, fileId), status: { in: BOOKED }, items: { some: { status: { notIn: NOT_GOT } } }, ...(own ? { placedAt: { lt: own.placedAt } } : {}) } satisfies Prisma.OrderWhereInput;
  const [count, last] = await Promise.all([
    prisma.order.count({ where, take: COUNT_LIMIT }),
    prisma.order.findFirst({
      where,
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      select: { ...REFERENCE, items: { where: { status: { notIn: NOT_GOT } }, orderBy: { id: "asc" }, take: 1, select: { titleSnapshot: true, serviceDate: true, fulfilmentOrigin: true } } },
    }),
  ]);
  const item = last?.items[0];
  if (!last || !item) return null;
  return { count, last: { title: item.titleSnapshot, date: item.serviceDate.toISOString().slice(0, 10), href: await hrefFor(actor, last, item.fulfilmentOrigin === "staff_desk") } };
}

async function sameActivity(actor: DeskActor, fileId: string, phone: string, lines: readonly DeskLineDraft[]): Promise<SameActivityView | null> {
  const wanted = lines.flatMap((l) => (l.serviceDate && isFileId(l.productId) ? [{ productId: l.productId, serviceDate: new Date(`${l.serviceDate}T00:00:00.000Z`) }] : []));
  if (!wanted.length) return null;
  const item = await prisma.orderItem.findFirst({
    where: {
      OR: wanted,
      status: { notIn: NOT_GOT },
      order: { ...othersOf(phone, fileId), status: { notIn: NOTHING_HELD } },
      NOT: { supplierBookings: { some: {}, every: { state: { in: ENDED } } } },
      cancellationRequests: { none: { status: "refunded" } },
    },
    orderBy: [{ order: { placedAt: "desc" } }, { id: "desc" }],
    select: { fulfilmentOrigin: true, order: { select: REFERENCE } },
  });
  if (!item) return null;
  const href = await hrefFor(actor, item.order, item.fulfilmentOrigin === "staff_desk");
  return { reference: href ? item.order.reference : null };
}

/**
 * Both, for the booking screen. The caller has opened the file. `lines` is empty once the file is
 * paid: a sold activity is not compared with itself. Never throws: the file must open without it.
 */
export async function historyFor(actor: DeskActor, input: { fileId: string; phone: string; lines: readonly DeskLineDraft[] }): Promise<{ history: ClientHistoryView | null; same: SameActivityView | null }> {
  const { fileId, phone, lines } = input;
  if (!E164.test(phone)) return { history: null, same: null };
  try {
    const [history, same] = await Promise.all([earlier(actor, fileId, phone, lines.length === 0), sameActivity(actor, fileId, phone, lines)]);
    return { history, same };
  } catch (error) {
    log.error("desk.history_failed", { fileId, error });
    return { history: null, same: null };
  }
}
