import "server-only";
import type { StaffBookingAuthorisation } from "@prisma/client";
import { SYSTEM_ACTOR, type Actor } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, type Tx } from "../lib/db";
import { log } from "../lib/logger";
import type { StaffAuthorisation, StaffAuthorisationPort, StaffPaymentBasis } from "../suppliers/booking-port";
import { staffGatewayEvidenceFor } from "./evidence";

/**
 * Staff authorisations of the Desk (doc 31 §2.2, §2.5, §2.6): the port the
 * booking engine asks before it spends supplier funds on a staff sale, and
 * the only code that revokes one. The Desk commit writes the rows;
 * `createStaffIntent` (supplier-booking.service.ts) consumes them.
 *
 * An authorisation says staff may sell the item. It never proves payment:
 * that is `gatewayEvidenceFor`, the same rules as a public sale.
 *
 * Imported only by engine-saga.service.ts, supplier-worker-job.ts, the
 * payment saga's wiring and src/server/staffdesk/**.
 */

type Db = Tx | typeof prisma;

/** `revoke_reason` of "Cancel this payment". `cancelRequested` looks for exactly this code. */
export const PAYMENT_CANCELLED = "payment_cancelled";

/** The engine's operation name of a confirm on `request_sent` and `not_sent` events (`OPERATION.confirm`). */
const CONFIRM_OPERATION = "bookings.confirm";

function toAuthorisation(a: StaffBookingAuthorisation): StaffAuthorisation {
  return {
    id: a.id,
    orderId: a.orderId,
    orderItemId: a.orderItemId,
    // The column's CHECK allows these values only.
    basis: a.basis as StaffPaymentBasis,
    paymentId: a.paymentId,
    expectedNetAedMinor: a.expectedNetAedMinor,
    intakeExpiresAt: a.intakeExpiresAt,
    consumedAt: a.consumedAt,
    consumedBySupplierBookingId: a.consumedBySupplierBookingId,
  };
}

/** The port over the given client. The confirm's send passes its own transaction, so the last read sees what its locks protect. */
export function staffAuthorisationFrom(db: Db): StaffAuthorisationPort {
  return {
    async validFor(orderItemId, supplierBookingId) {
      const a = await db.staffBookingAuthorisation.findFirst({
        where: { orderItemId, revokedAt: null, ...(supplierBookingId === null ? { consumedAt: null } : { consumedBySupplierBookingId: supplierBookingId }) },
      });
      return a ? toAuthorisation(a) : null;
    },
    async gatewayEvidenceFor(orderItemId) {
      return staffGatewayEvidenceFor(db, orderItemId);
    },
    // Cash, transfers and the card machine come in phase 9.
    async receiptEvidenceFor() {
      return null;
    },
  };
}

/** The production port; the engine takes it as `EngineDeps.staff`. */
export const dbStaffAuthorisation: StaffAuthorisationPort = staffAuthorisationFrom(prisma);

/** The item's unrevoked authorisation, consumed or not: the one its attempt must name (at most one exists, unique index). */
export async function currentAuthorisationId(db: Db, orderItemId: string): Promise<string | null> {
  const a = await db.staffBookingAuthorisation.findFirst({ where: { orderItemId, revokedAt: null }, select: { id: true } });
  return a?.id ?? null;
}

/** Whether staff cancelled this order's payment before the client's money was used (doc 31 §2.5). For a `staff_desk` order only. */
export async function cancelRequested(db: Db, orderId: string): Promise<boolean> {
  return (await db.staffBookingAuthorisation.count({ where: { orderId, revokeReason: PAYMENT_CANCELLED, revokedAt: { not: null } } })) > 0;
}

/** The payment link this order was opened from, or null (doc 31 §2.26). For a `staff_desk` order only. */
export async function payLinkIdFor(db: Db, orderId: string): Promise<string | null> {
  const a = await db.staffBookingAuthorisation.findFirst({ where: { orderId, payLinkId: { not: null } }, select: { payLinkId: true } });
  return a?.payLinkId ?? null;
}

/** Confirms sent for a booking less those that never left Outly: the test `releaseHold` applies. */
async function confirmWasSent(tx: Tx, supplierBookingId: string): Promise<boolean> {
  const sent = await tx.supplierBookingEvent.count({ where: { supplierBookingId, kind: "request_sent", operation: CONFIRM_OPERATION } });
  const notSent = await tx.supplierBookingEvent.count({ where: { supplierBookingId, kind: "not_sent", operation: CONFIRM_OPERATION } });
  return sent - notSent > 0;
}

/**
 * Revoke an order's staff authorisations, in the caller's transaction.
 * Returns how many it revoked. Any it keeps is written to the audit log and
 * the server log with the reason, so a refusal is never silent.
 *
 *  - An authorisation is kept once a confirm was sent for its booking: from
 *    then on the supplier's answer is judged on the payment alone. The test
 *    runs under the booking's row lock, the one the confirm's send takes, so
 *    either the revoke or the confirm wins.
 *  - `payment_cancelled` revokes all or nothing. One consumed authorisation
 *    means the client has paid and the booking is in progress, so the answer
 *    is 0, "too late", and the order's other items keep theirs.
 *
 * Locks: the authorisations, then the bookings, in the order `startSend`
 * takes them. `by` is null when the system revokes. Who may ask is the
 * caller's check.
 */
export async function revokeAuthorisations(tx: Tx, input: { orderId: string; reason: string; by: Actor | null }): Promise<number> {
  const { orderId, reason, by } = input;
  await tx.$queryRaw`SELECT id FROM staff_booking_authorisations WHERE order_id = ${orderId}::uuid AND revoked_at IS NULL ORDER BY id FOR UPDATE`;
  const live = await tx.staffBookingAuthorisation.findMany({ where: { orderId, revokedAt: null }, orderBy: { id: "asc" }, select: { id: true, consumedBySupplierBookingId: true } });
  if (live.length === 0) return 0;

  const bookingIds = live.flatMap((a) => a.consumedBySupplierBookingId ?? []).sort();
  if (bookingIds.length) await tx.$queryRaw`SELECT id FROM supplier_bookings WHERE id = ANY(${bookingIds}::uuid[]) ORDER BY id FOR UPDATE`;
  const tooLate = reason === PAYMENT_CANCELLED && bookingIds.length > 0;
  const revoke: string[] = [];
  const kept: string[] = [];
  for (const a of live) {
    const keep = tooLate || (a.consumedBySupplierBookingId !== null && (await confirmWasSent(tx, a.consumedBySupplierBookingId)));
    (keep ? kept : revoke).push(a.id);
  }

  const revoked = revoke.length
    ? await tx.staffBookingAuthorisation.updateMany({ where: { id: { in: revoke }, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: by?.id ?? null, revokeReason: reason } })
    : { count: 0 };

  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { sourceInquiryId: true } });
  const entity = order.sourceInquiryId ? { type: "desk_file", id: order.sourceInquiryId } : { type: "order", id: orderId };
  if (revoke.length) await audit(by ?? SYSTEM_ACTOR, "desk.authorisation_revoked", entity, { after: { orderId, authorisationIds: revoke, reason } }, tx);
  if (kept.length) {
    const why = tooLate ? "already_consumed" : "confirm_sent";
    await audit(by ?? SYSTEM_ACTOR, "desk.authorisation_revoke_refused", entity, { after: { orderId, authorisationIds: kept, reason, why } }, tx);
    // The caller may roll back when nothing was revoked, and the audit row with it; this line stays.
    log.warn("desk.authorisation_revoke_refused", { orderId, kept: kept.length, reason, why });
  }
  return revoked.count;
}
