import "server-only";
import { requirePermission } from "../lib/actor";
import { prisma } from "../lib/db";
import type { AgentSalesRow, DeskSalesSummaryService } from "./after-sale-contracts";
import { cardApproved, deskOrder, salesRangeBounds } from "./desk-review.service";
import { staffNames } from "./desk-status.service";

/**
 * "Sales by agent" (doc 34 section 3.4), for managers. A Desk order counts once, on the Dubai
 * day its payment was captured, for the person who took the payment, at the AED value stored
 * with the sale: never a new conversion. That value stays as it was sold; what was cancelled
 * or refunded later stands in its own two figures. Staff names and totals only.
 */

type Totals = Omit<AgentSalesRow, "staffId" | "name">;
const none = (): Totals => ({ sales: 0, valueAedMinor: 0, byQr: 0, byLink: 0, cancelled: 0, cancelledAedMinor: 0, notReviewed: 0 });

export interface CountedSale {
  staffId: string;
  aedMinor: number;
  byLink: boolean;
  cancelled: boolean;
  reviewed: boolean;
}

/** One line per seller, highest value first, and the sum of all of them. */
export function sumByAgent(sales: readonly CountedSale[]): { all: Totals; agents: Map<string, Totals> } {
  const all = none();
  const agents = new Map<string, Totals>();
  for (const s of sales) {
    const own = agents.get(s.staffId) ?? none();
    agents.set(s.staffId, own);
    for (const t of [own, all]) {
      t.sales += 1;
      t.valueAedMinor += s.aedMinor;
      if (s.byLink) t.byLink += 1;
      else t.byQr += 1;
      if (s.cancelled) {
        t.cancelled += 1;
        t.cancelledAedMinor += s.aedMinor;
      }
      if (!s.reviewed) t.notReviewed += 1;
    }
  }
  return { all, agents: new Map([...agents].sort(([, a], [, b]) => b.valueAedMinor - a.valueAedMinor)) };
}

const OVER = new Set(["cancelled", "refunded"]);
const GOING_BACK = new Set(["refund_pending", "refunded"]);

export const deskSalesSummaryService: DeskSalesSummaryService = {
  async byAgent(actor, range) {
    requirePermission(actor, "desk.approve");
    const capturedAt = salesRangeBounds(range);
    const orders = await prisma.order.findMany({
      where: { ...deskOrder, staffAuthorisations: { some: {} }, paymentSaga: { payment: { capturedAt, capturedMinor: { gt: 0 } } } },
      select: {
        status: true,
        // Every row of an order carries the whole order's total, so one row is read.
        staffAuthorisations: { orderBy: { id: "asc" }, take: 1, select: { authorisedBy: true, payLinkId: true, orderTotalAedMinor: true } },
        deskReview: { select: { reviewedAt: true } },
        paymentSaga: { select: { state: true, payment: { select: { refundedMinor: true, refunds: { where: { status: { not: "failed" } }, take: 1, select: { id: true } } } } } },
        items: { where: { fulfilmentOrigin: "staff_desk" }, select: { supplierBookings: { orderBy: { attempt: "desc" }, take: 1, select: { state: true } } } },
      },
    });
    const { all, agents } = sumByAgent(
      orders.flatMap((o): CountedSale[] => {
        const [sold] = o.staffAuthorisations;
        if (!sold) return [];
        const payment = o.paymentSaga?.payment;
        return [
          {
            staffId: sold.authorisedBy,
            aedMinor: Number(sold.orderTotalAedMinor),
            byLink: sold.payLinkId !== null,
            // A cancelled booking counts before its refund starts, and a refund counts whatever the order says.
            cancelled:
              OVER.has(o.status) ||
              GOING_BACK.has(o.paymentSaga?.state ?? "") ||
              Boolean(payment && (payment.refundedMinor > 0n || payment.refunds.length)) ||
              o.items.some((i) => i.supplierBookings[0]?.state === "cancelled"),
            reviewed: Boolean(o.deskReview?.reviewedAt),
          },
        ];
      }),
    );
    // By name whatever became of the account.
    const name = await staffNames(agents.keys());
    return { all, rows: [...agents].map(([staffId, t]) => ({ staffId, name: name(staffId), ...t })) };
  },

  async sellers(actor) {
    requirePermission(actor, "desk.approve");
    const people = await prisma.adminUser.findMany({
      where: { staffAuthorisations: { some: { order: { paymentSaga: { payment: cardApproved } } } } },
      select: { id: true, fullName: true, whatsappDisplayName: true },
    });
    return people.map((p) => ({ id: p.id, name: p.whatsappDisplayName ?? p.fullName })).sort((a, b) => a.name.localeCompare(b.name));
  },
};
