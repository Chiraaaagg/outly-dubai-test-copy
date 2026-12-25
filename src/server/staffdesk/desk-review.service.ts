import "server-only";
import { Prisma } from "@prisma/client";
import type { Currency } from "@/lib/types";
import { dubaiDayStartUtc } from "@/lib/utils";
import { hasPermission, requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS } from "../lib/db";
import { Errors } from "../lib/errors";
import { SALES_MAX_DAYS, SALES_PAGE_SIZE, type SalesRange } from "./after-sale-contracts";
import { isFileId, type DeskDb } from "./desk-access";
import { dubaiDay, saleLabel, ticketGiven, type DeskTicketFacts } from "./desk-labels";
import { deskRefusal } from "./desk-refusal";
import { costOf, DESK_ORDER_SELECT, orderFactsOf, staffNames, ticketFactsFor } from "./desk-status.service";
import type { DeskActor, DeskReviewService, DeskSaleRow } from "./contracts";
import { must } from "@/lib/invariant";

/**
 * "Sales to review" (plan 1.6, 2.11): every Desk order whose card was at least approved,
 * once each, for managers. Nothing waits for a review: `markReviewed` writes the review row
 * and its audit row, and touches no order, payment or booking.
 *
 * The split mark says that one phone number was sold several bookings on one Dubai day that
 * reach the approval limit together, while this one alone does not. It is worked out when
 * the list is read, in AED, and kept as it was once a manager reviewed the sale.
 */

const LIMIT = 200;
const DAY_MS = 24 * 60 * 60_000;

export const deskOrder = { sourceInquiryId: { not: null }, items: { some: { fulfilmentOrigin: "staff_desk" } } } satisfies Prisma.OrderWhereInput;
export const cardApproved = { OR: [{ authorizedAt: { not: null } }, { capturedMinor: { gt: 0 } }] } satisfies Prisma.PaymentWhereInput;

/** The moments a range of Dubai days covers: from the first midnight, up to and without the last. */
export function salesRangeBounds(range: SalesRange): { gte: Date; lt: Date } {
  const gte = dubaiDayStartUtc(range.from);
  const lt = new Date(dubaiDayStartUtc(range.to).getTime() + DAY_MS);
  const days = (lt.getTime() - gte.getTime()) / DAY_MS;
  if (Number.isNaN(days)) throw Errors.validation({ from: "Choose a date" });
  if (days < 1) throw Errors.validation({ to: "The To date is before the From date." });
  if (days > SALES_MAX_DAYS) throw Errors.validation({ from: `Pick ${SALES_MAX_DAYS} days or fewer.` });
  return { gte, lt };
}

/* ------------------------------------------------------------------- split */

export interface CapturedSale {
  orderId: string;
  phone: string;
  capturedAt: Date;
  totalAedMinor: number;
}

/** Whether this sale and the others to its phone on its Dubai day reach the limit only together. `sales` may include the sale itself. */
export function isSplit(sale: CapturedSale, sales: readonly CapturedSale[], limitAedMinor: number): boolean {
  if (sale.totalAedMinor >= limitAedMinor) return false;
  const day = dubaiDay(sale.capturedAt.toISOString());
  const others = sales.filter(
    (s) => s.orderId !== sale.orderId && s.phone === sale.phone && Math.abs(s.capturedAt.getTime() - sale.capturedAt.getTime()) < DAY_MS && dubaiDay(s.capturedAt.toISOString()) === day,
  );
  return others.length > 0 && others.reduce((sum, s) => sum + s.totalAedMinor, sale.totalAedMinor) >= limitAedMinor;
}

const SALE_SELECT = {
  id: true,
  leadPhone: true,
  staffAuthorisations: { orderBy: { id: "asc" }, take: 1, select: { orderTotalAedMinor: true, approvalFromMinor: true } },
  paymentSaga: { select: { payment: { select: { amountMinor: true, capturedMinor: true, capturedAt: true } } } },
} satisfies Prisma.OrderSelect;
type SaleSource = Prisma.OrderGetPayload<{ select: typeof SALE_SELECT }>;

/** Null while the full amount is not charged: such a sale neither carries nor causes a mark. */
function capturedSale(o: SaleSource): CapturedSale | null {
  const payment = o.paymentSaga?.payment;
  const authorisation = o.staffAuthorisations[0];
  if (!payment?.capturedAt || payment.capturedMinor <= 0n || payment.capturedMinor < payment.amountMinor || !authorisation) return null;
  return { orderId: o.id, phone: o.leadPhone, capturedAt: payment.capturedAt, totalAedMinor: Number(authorisation.orderTotalAedMinor) };
}
const known = (sales: (CapturedSale | null)[]): CapturedSale[] => sales.filter((s): s is CapturedSale => s !== null);

/** The captured Desk sales to these phones around these times, in one query. */
async function salesAround(db: DeskDb, sales: readonly CapturedSale[]): Promise<CapturedSale[]> {
  if (!sales.length) return [];
  const times = sales.map((s) => s.capturedAt.getTime());
  const rows = await db.order.findMany({
    where: {
      ...deskOrder,
      leadPhone: { in: [...new Set(sales.map((s) => s.phone))] },
      paymentSaga: { payment: { capturedAt: { gt: new Date(Math.min(...times) - DAY_MS), lt: new Date(Math.max(...times) + DAY_MS) } } },
    },
    select: SALE_SELECT,
  });
  return known(rows.map(capturedSale));
}

/* -------------------------------------------------------------------- rows */

/** Sales no second person saw come first, then the newest payment. */
export function reviewOrder(a: Pick<DeskSaleRow, "kind" | "paidAt">, b: Pick<DeskSaleRow, "kind" | "paidAt">): number {
  return Number(a.kind === "approved") - Number(b.kind === "approved") || b.paidAt.localeCompare(a.paidAt);
}

const ROW_SELECT = {
  ...DESK_ORDER_SELECT,
  leadName: true,
  leadPhone: true,
  staffAuthorisations: {
    orderBy: { id: "asc" },
    select: { payLinkId: true, revokeReason: true, authorisedBy: true, orderTotalAedMinor: true, approvalFromMinor: true, approval: { select: { approvedBy: true } } },
  },
  deskReview: { select: { kind: true, splitFlag: true, reviewedBy: true, reviewedAt: true, note: true } },
} satisfies Prisma.OrderSelect;

async function toRows(actor: DeskActor, orders: Prisma.OrderGetPayload<{ select: typeof ROW_SELECT }>[]): Promise<DeskSaleRow[]> {
  const now = Date.now();
  const facts = new Map(orders.map((o) => [o.id, orderFactsOf(o)]));
  const quoteIds = [...facts.values()].map((f) => f.quoteId).filter((q): q is string => q !== null);
  const captured = known(orders.map(capturedSale));
  const [tickets, around, quotes, name] = await Promise.all([
    ticketFactsFor(orders),
    salesAround(prisma, captured),
    // The lines hold our cost: read only for someone who may see it.
    hasPermission(actor, "desk.costs.view") && quoteIds.length ? prisma.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, lines: true } }) : [],
    staffNames(orders.flatMap((o) => [o.staffAuthorisations[0]?.authorisedBy, o.staffAuthorisations[0]?.approval?.approvedBy, o.deskReview?.reviewedBy])),
  ]);
  const saleOf = new Map(captured.map((s) => [s.orderId, s]));
  const costs = new Map(quotes.map((q) => [q.id, costOf(q.lines)]));

  return orders.map((o): DeskSaleRow => {
    const f = facts.get(o.id)!;
    const payment = o.paymentSaga?.payment ?? null;
    const authorisation = o.staffAuthorisations[0];
    const review = o.deskReview;
    const ticket: DeskTicketFacts = tickets.get(o.id) ?? { openedAt: null, chatOpenedAt: null, emailedAt: null };
    const sale = saleOf.get(o.id);
    return {
      orderId: o.id,
      fileId: o.sourceInquiryId!,
      reference: o.reference,
      paidAt: (payment?.capturedAt ?? payment?.authorizedAt ?? o.placedAt).toISOString(),
      soldBy: name(authorisation?.authorisedBy),
      approvedBy: authorisation?.approval ? name(authorisation.approval.approvedBy) : null,
      // Without a stored row nobody is known to have looked at the sale.
      kind: (review?.kind as DeskSaleRow["kind"] | undefined) ?? "direct",
      clientName: o.leadName,
      activity: o.items.map((i) => i.titleSnapshot).join(", "),
      totalMinor: Number(payment?.amountMinor ?? 0n),
      currency: o.currency as Currency,
      state: saleLabel(f, ticket, now),
      ticketGiven: ticketGiven(ticket),
      split: review?.reviewedAt ? review.splitFlag : sale !== undefined && isSplit(sale, around, Number(must(authorisation, "Desk review: the sale has no authorisation").approvalFromMinor)),
      cost: (f.quoteId && costs.get(f.quoteId)) || null,
      reviewed: review?.reviewedAt ? { by: name(review.reviewedBy), at: review.reviewedAt.toISOString(), note: review.note } : null,
    };
  });
}

/* ----------------------------------------------------------------- service */

export const deskReviewService: DeskReviewService = {
  async sales(actor, filter) {
    requirePermission(actor, "desk.approve");
    const done = { reviewedAt: { not: null } } satisfies Prisma.DeskSaleReviewWhereInput;
    const orders = await prisma.order.findMany({
      where: { ...deskOrder, paymentSaga: { payment: cardApproved }, deskReview: filter.reviewed ? { is: done } : { isNot: done } },
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      take: LIMIT,
      select: ROW_SELECT,
    });
    return (await toRows(actor, orders)).sort(reviewOrder);
  },

  /**
   * Raw SQL for the ids only: Prisma cannot order by "seen by a second person" and by the first
   * known payment time, and the order must hold across pages. It is `reviewOrder` above.
   * A range counts by the capture, as "By agent" does, so its numbers and this list agree.
   */
  async salesPage(actor, filter) {
    requirePermission(actor, "desk.approve");
    const bounds = filter.range ? salesRangeBounds(filter.range) : null;
    const pageSize = SALES_PAGE_SIZE;
    if (filter.soldBy && !isFileId(filter.soldBy)) return { rows: [], total: 0, page: 1, pageSize };
    const matching = Prisma.sql`
      FROM "orders" o
      JOIN "payment_sagas" s ON s."order_id" = o."id"
      JOIN "payments" p ON p."id" = s."payment_id"
      LEFT JOIN "desk_sale_reviews" r ON r."order_id" = o."id"
      WHERE o."source_inquiry_id" IS NOT NULL
        AND EXISTS (SELECT 1 FROM "order_items" i WHERE i."order_id" = o."id" AND i."fulfilment_origin" = 'staff_desk')
        AND (p."authorized_at" IS NOT NULL OR p."captured_minor" > 0)
        AND ${filter.reviewed ? Prisma.sql`r."reviewed_at" IS NOT NULL` : Prisma.sql`r."reviewed_at" IS NULL`}
        ${bounds ? Prisma.sql`AND p."captured_minor" > 0 AND p."captured_at" >= ${bounds.gte} AND p."captured_at" < ${bounds.lt}` : Prisma.empty}
        ${filter.soldBy ? Prisma.sql`AND (SELECT a."authorised_by" FROM "staff_booking_authorisations" a WHERE a."order_id" = o."id" ORDER BY a."id" LIMIT 1) = ${filter.soldBy}::uuid` : Prisma.empty}`;

    const [count] = await prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total ${matching}`;
    const total = count?.total ?? 0;
    const page = Math.min(Math.max(1, Math.trunc(filter.page ?? 1)), Math.max(1, Math.ceil(total / pageSize)));
    const ids = (
      await prisma.$queryRaw<{ id: string }[]>`
        SELECT o."id" ${matching}
        ORDER BY (COALESCE(r."kind", 'direct') = 'approved'), COALESCE(p."captured_at", p."authorized_at", o."placed_at") DESC, o."id" DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`
    ).map((r) => r.id);
    const place = new Map(ids.map((id, i) => [id, i]));
    const rows = await toRows(actor, await prisma.order.findMany({ where: { id: { in: ids } }, select: ROW_SELECT }));
    return { rows: rows.sort((a, b) => place.get(a.orderId)! - place.get(b.orderId)!), total, page, pageSize };
  },

  async markReviewed(actor, orderId, note) {
    requirePermission(actor, "desk.approve");
    if (!isFileId(orderId)) throw deskRefusal("file_not_found");
    await prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({ where: { id: orderId, ...deskOrder, paymentSaga: { payment: cardApproved } }, select: { ...SALE_SELECT, sourceInquiryId: true } });
      if (!order) throw deskRefusal("file_not_found");
      const sale = capturedSale(order);
      const split = sale !== null && isSplit(sale, await salesAround(tx, [sale]), Number(must(order.staffAuthorisations[0], "Desk review: the sale has no authorisation").approvalFromMinor));

      // The row is written with the order. Should it be missing, the sale can still be reviewed.
      await tx.deskSaleReview.createMany({ data: [{ orderId, kind: "direct" }], skipDuplicates: true });
      // A second press, or a second manager, changes nothing: the first name stays.
      const { count } = await tx.deskSaleReview.updateMany({
        where: { orderId, reviewedAt: null },
        data: { reviewedBy: actor.id, reviewedAt: new Date(), note: note?.trim() || null, splitFlag: split },
      });
      if (count === 0) return;
      await audit(actor, "desk.sale_reviewed", { type: "desk_file", id: order.sourceInquiryId! }, { after: { orderId, split, noted: Boolean(note?.trim()) } }, tx);
    }, TX_OPTIONS);
  },
};
