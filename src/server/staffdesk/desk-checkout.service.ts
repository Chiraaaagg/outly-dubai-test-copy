import "server-only";
import type { OrderStatus } from "@prisma/client";
import { enqueueCrmSyncForOrders } from "../crm/crm.outbox";
import { requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { Errors } from "../lib/errors";
import { revokeAuthorisations } from "../payments/staff-authorisation";
import { hasFullRights } from "../services/approval.service";
import { requireFreshTotp } from "../services/auth.service";
import { orderService } from "../services/order.service";
import { GUARD_RELEASING_STATES } from "../suppliers/booking-port";
import { isFileId, lockDeskFile } from "./desk-access";
import { deskCommit, type DeskCommit } from "./desk-commit";
import type { DeskCheckoutService } from "./contracts";

/**
 * Taking and cancelling a Desk payment (plan 2.3, 2.5). The rules live in desk-commit.ts,
 * which a client's press on a payment link uses too.
 *
 * `cancelPayment` and `closeOrder` work with the Desk switched off: the switch stops new
 * sales, and must never trap a payment that is already open.
 */

const OPEN_ORDER: OrderStatus[] = ["pending_payment", "paid", "supplier_pending"];

/** The order when it may be closed by hand, or why not. Read again under the locks before the write. */
async function closable(db: Tx | typeof prisma, orderId: string) {
  const order = isFileId(orderId)
    ? await db.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          status: true,
          rail: true,
          paymentCollection: true,
          sourceInquiryId: true,
          paymentSaga: { select: { id: true, state: true, attentionRequiredAt: true } },
          payments: { select: { amountMinor: true, capturedMinor: true, refundedMinor: true, saga: { select: { id: true } } } },
          supplierBookings: { select: { state: true } },
        },
      })
    : null;
  if (!order || order.rail !== "assisted" || order.paymentCollection !== "gateway" || !order.sourceInquiryId) throw Errors.notFound("Order");
  if (!OPEN_ORDER.includes(order.status)) throw Errors.conflict("This order is already closed.");
  if (order.paymentSaga?.state !== "attention") throw Errors.conflict("This payment is still being handled. Nothing to close yet.");
  if (order.paymentSaga.attentionRequiredAt) throw Errors.conflict("Clear the stopped payment in the ops queue first.");
  // Any other state means a ticket is live, or that we do not know.
  if (order.supplierBookings.some((b) => !(GUARD_RELEASING_STATES as readonly string[]).includes(b.state))) {
    throw Errors.conflict("The supplier booking is still open or unclear. Settle it first.");
  }
  const payment = order.payments.find((p) => p.saga);
  // Closing frees the file for another payment, so the client's money goes back first. A refund made at the provider counts too.
  if (payment && payment.capturedMinor > payment.refundedMinor) throw Errors.conflict("The client's money has not gone back yet. Refund it first, then close the order.");
  return {
    fileId: order.sourceInquiryId,
    sagaId: order.paymentSaga.id,
    status: order.status,
    refunded: Boolean(payment && payment.refundedMinor > 0n && payment.refundedMinor >= payment.amountMinor),
  };
}

export function createDeskCheckoutService(desk: Pick<DeskCommit, "commit" | "cancelPayment">): DeskCheckoutService {
  return {
    async start(actor, { fileId, quoteId, approveOwn = false }) {
      return desk.commit({ actor, fileId, quoteId, approveOwn, payLinkId: null });
    },

    commit: (input) => desk.commit(input),

    cancelPayment: (actor, fileId) => desk.cancelPayment(actor, fileId),

    /**
     * Ends an order whose payment stopped for a person and was settled by hand, so the client
     * can book again. Moves no money and calls no supplier. An admin with full rights and a
     * fresh code: the one code on the Desk's money side, because it is no booking step.
     */
    async closeOrder(actor, orderId, totpCode) {
      requirePermission(actor, "desk.approve");
      if (!hasFullRights(actor)) throw Errors.forbidden();
      // Before the code, so that a refusal does not use one up.
      const { fileId } = await closable(prisma, orderId);
      await requireFreshTotp(actor, totpCode);

      await prisma.$transaction(async (tx) => {
        await lockDeskFile(tx, fileId);
        await tx.$queryRaw`SELECT "id" FROM "payment_sagas" WHERE "order_id" = ${orderId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "payments" WHERE "order_id" = ${orderId}::uuid ORDER BY "id" FOR UPDATE`;
        const now = new Date();
        const { status: before, refunded, sagaId } = await closable(tx, orderId);
        // No authorisation outlives its order: nothing can be booked on it later.
        await revokeAuthorisations(tx, { orderId, reason: "order_closed", by: actor });
        if (refunded) {
          await orderService.applyPaymentOutcome(tx, orderId, "refunded", now);
        } else {
          await tx.order.update({ where: { id: orderId }, data: { status: "cancelled", cancelledAt: now } });
          await tx.orderItem.updateMany({ where: { orderId, status: "pending" }, data: { status: "cancelled" } });
        }
        await audit(actor, "desk.order_closed", { type: "desk_file", id: fileId }, { before: { status: before }, after: { orderId, sagaId, status: refunded ? "refunded" : "cancelled" } }, tx);
        await enqueueCrmSyncForOrders(tx, [orderId]);
      }, TX_OPTIONS);
    },
  };
}

export const deskCheckoutService: DeskCheckoutService = createDeskCheckoutService(deskCommit);
