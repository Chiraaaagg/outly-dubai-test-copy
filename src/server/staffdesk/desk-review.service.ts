import "server-only";
import type { Prisma } from "@prisma/client";
import type { Currency } from "@/lib/types";
import { hasPermission, requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS } from "../lib/db";
import { isFileId, type DeskDb } from "./desk-access";
import { dubaiDay, saleLabel, ticketGiven, type DeskTicketFacts } from "./desk-labels";
import { deskRefusal } from "./desk-refusal";
import { costOf, DESK_ORDER_SELECT, orderFactsOf, staffNames, ticketFactsFor } from "./desk-status.service";
import type { DeskReviewService, DeskSaleRow } from "./contracts";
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

const deskOrder = { sourceInquiryId: { not: null }, items: { some: { fulfilmentOrigin: "staff_desk" } } } satisfies Prisma.OrderWhereInput;
const cardApproved = { OR: [{ authorizedAt: { not: null } }, { capturedMinor: { gt: 0 } }] } satisfies Prisma.PaymentWhereInput;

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

/* ----------------------------------------------------------------- service */

/** Sales no second person saw come first, then the newest payment. */
export function reviewOrder(a: Pick<DeskSaleRow, "kind" | "paidAt">, b: Pick<DeskSaleRow, "kind" | "paidAt">): number {
  return Number(a.kind === "approved") - Number(b.kind === "approved") || b.paidAt.localeCompare(a.paidAt);
}

export const deskReviewService: DeskReviewService = {
  async sales(actor, filter) {
    requirePermission(actor, "desk.approve");
    const done = { reviewedAt: { not: null } } satisfies Prisma.DeskSaleReviewWhereInput;
    const orders = await prisma.order.findMany({
      where: { ...deskOrder, paymentSaga: { payment: cardApproved }, deskReview: filter.reviewed ? { is: done } : { isNot: done } },
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      take: LIMIT,
      select: {
        ...DESK_ORDER_SELECT,
        leadName: true,
        leadPhone: true,
        staffAuthorisations: {
          orderBy: { id: "asc" },
          select: { payLinkId: true, revokeReason: true, authorisedBy: true, orderTotalAedMinor: true, approvalFromMinor: true, approval: { select: { approvedBy: true } } },
        },
        deskReview: { select: { kind: true, splitFlag: true, reviewedBy: true, reviewedAt: true, note: true } },
      },
    });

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

    return orders
      .map((o): DeskSaleRow => {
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
      })
      .sort(reviewOrder);
  },

  async salesPage() {
    throw new Error("not built yet");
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
