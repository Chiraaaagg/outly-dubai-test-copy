import "server-only";
import { prisma } from "../lib/db";
import { env } from "../lib/env";
import { PAYMENT_CANCELLED } from "../payments/staff-authorisation";
import { noticeGaveUpAt } from "../services/account-alerts";
import { RETRY_WINDOW_MS } from "../services/notification.service";
import { DESK_ALERT_AFTER_MS, type DeskIncidentKind } from "../services/ops-alert.kinds";
import type { OpsIncident } from "../services/ops-alert.service";

/**
 * Staff alerts of the Desk that follow from an event (doc 31 §2.20), read from
 * committed state. Ids and codes only: never a name, a phone, an address or an
 * amount. Collected by `deskStatusService.sweepAlerts`, beside the two that
 * are only about time passing.
 *
 *  - `desk_commit_refused`: the client's card was approved, but five minutes
 *    later no supplier booking has used the staff authorisation. A payment
 *    staff cancelled themselves is not one. Entity: the order item.
 *  - `desk_delivery_failed`: the outbox gave up on the ticket email and no
 *    later one went out. Entity: the order item.
 *  - `desk_crm_pending`: the lead's CRM push has waited half an hour while the
 *    sync is on. The booking itself never waits for it. Entity: the CRM subject.
 */
export type DeskIncident = Omit<OpsIncident, "kind"> & { kind: DeskIncidentKind };

const deskPath = (fileId: string) => `/admin/desk/${fileId}`;
const bookingPath = (reference: string) => `/admin/bookings/${encodeURIComponent(reference)}`;

/** Incidents raised in (since, now]. Empty while the Desk tables do not exist, so a sweep never fails on them. */
export async function deskEventIncidents(since: Date, now: Date, limit = 100): Promise<DeskIncident[]> {
  try {
    return [...(await commitRefused(since, now, limit)), ...(await deliveryFailed(since, now, limit)), ...(await crmPending(since, now, limit))];
  } catch (e) {
    const err = e as { message?: unknown; code?: unknown; meta?: { code?: unknown } } | null;
    if (err?.code === "P2021" || err?.meta?.code === "42P01" || /42P01/.test(String(err?.message ?? ""))) return [];
    throw e;
  }
}

async function commitRefused(since: Date, now: Date, limit: number): Promise<DeskIncident[]> {
  const after = DESK_ALERT_AFTER_MS.desk_commit_refused;
  const rows = await prisma.staffBookingAuthorisation.findMany({
    where: {
      consumedAt: null,
      OR: [{ revokeReason: null }, { revokeReason: { not: PAYMENT_CANCELLED } }],
      payment: { authorizedAt: { gt: new Date(since.getTime() - after), lte: new Date(now.getTime() - after) } },
    },
    orderBy: { payment: { authorizedAt: "desc" } },
    take: limit,
    select: { orderItemId: true, payment: { select: { authorizedAt: true } }, order: { select: { id: true, reference: true, sourceInquiryId: true } } },
  });
  return rows.map((r) => ({
    kind: "desk_commit_refused",
    entityKind: "order_item",
    entityId: r.orderItemId,
    reason: "desk_commit_refused",
    raisedAt: new Date(r.payment!.authorizedAt!.getTime() + after),
    orderId: r.order.id,
    orderReference: r.order.reference,
    bookingId: null,
    supplierBookingRef: null,
    adminPath: r.order.sourceInquiryId ? deskPath(r.order.sourceInquiryId) : bookingPath(r.order.reference),
  }));
}

async function deliveryFailed(since: Date, now: Date, limit: number): Promise<DeskIncident[]> {
  const rows = await prisma.notification.findMany({
    where: {
      event: "TICKETS_READY",
      channel: "email",
      status: { in: ["failed", "unknown"] },
      // A row can give up as late as the end of its retry window.
      createdAt: { gt: new Date(since.getTime() - RETRY_WINDOW_MS - 3_600_000), lte: now },
      order: { items: { some: { fulfilmentOrigin: "staff_desk" } } },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { order: { select: { id: true, reference: true, sourceInquiryId: true } } },
  });
  const out: DeskIncident[] = [];
  for (const row of rows) {
    const at = noticeGaveUpAt(row, now);
    const itemId = (row.payload as { orderItemId?: unknown } | null)?.orderItemId;
    if (!at || at.getTime() <= since.getTime() || at.getTime() > now.getTime() || typeof itemId !== "string" || !row.order) continue;
    const later = await prisma.notification.findFirst({
      where: { orderId: row.order.id, event: "TICKETS_READY", createdAt: { gt: row.createdAt }, status: { in: ["sent", "delivered", "read"] }, payload: { path: ["orderItemId"], equals: itemId } },
      select: { id: true },
    });
    if (later) continue;
    out.push({
      kind: "desk_delivery_failed",
      entityKind: "order_item",
      entityId: itemId,
      reason: "desk_delivery_failed",
      raisedAt: at,
      orderId: row.order.id,
      orderReference: row.order.reference,
      bookingId: null,
      supplierBookingRef: null,
      adminPath: row.order.sourceInquiryId ? deskPath(row.order.sourceInquiryId) : bookingPath(row.order.reference),
    });
  }
  return out;
}

async function crmPending(since: Date, now: Date, limit: number): Promise<DeskIncident[]> {
  // Switched off, a queue that waits is what was asked for.
  if (!env().CRM_SYNC_ENABLED) return [];
  const after = DESK_ALERT_AFTER_MS.desk_crm_pending;
  const rows = await prisma.$queryRaw<{ entity_id: string; waiting_since: Date }[]>`
    SELECT c.entity_id::text AS entity_id, min(c.created_at) AS waiting_since
    FROM crm_outbox c JOIN desk_files f ON f.inquiry_id = c.entity_id
    WHERE c.entity_type = 'inquiry' AND c.kind = 'sync' AND c.status IN ('queued', 'running')
    GROUP BY c.entity_id
    HAVING min(c.created_at) > ${new Date(since.getTime() - after)} AND min(c.created_at) <= ${new Date(now.getTime() - after)}
    ORDER BY waiting_since DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    kind: "desk_crm_pending",
    entityKind: "crm_subject",
    entityId: `inquiry:${r.entity_id}`,
    reason: "desk_crm_pending",
    raisedAt: new Date(r.waiting_since.getTime() + after),
    orderId: null,
    orderReference: null,
    bookingId: null,
    supplierBookingRef: null,
    adminPath: deskPath(r.entity_id),
  }));
}
