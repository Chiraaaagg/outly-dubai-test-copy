import "server-only";
import type { Actor } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma } from "../lib/db";
import { env } from "../lib/env";
import { PAYMENT_CANCELLED } from "../payments/staff-authorisation";
import { noticeGaveUpAt } from "../services/account-alerts";
import { RETRY_WINDOW_MS } from "../services/notification.service";
import { DESK_ALERT_AFTER_MS, type DeskIncidentKind } from "../services/ops-alert.kinds";
import type { OpsIncident } from "../services/ops-alert.service";
import type { DeskRefusalCode } from "./contracts";
import { deskRefusalCode } from "./desk-refusal";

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
 *  - `desk_link_changed`: a client pressed a payment link, and it closed because
 *    the price or the seats changed. Entity: the link.
 *  - `desk_link_blocked`: a client pressed and could not pay because of our own
 *    state (`LINK_BLOCKED`). Entity: the link, one alert per refusal code.
 *  - `desk_link_stopped`: the press closed the link because its issuer, or its
 *    approver, may no longer sell. Entity: the link.
 *
 * A link has no entity kind of its own, so it is a `crm_subject` named
 * `desk_link:<id>`: a link always belongs to one lead.
 */
export type DeskIncident = Omit<OpsIncident, "kind"> & { kind: DeskIncidentKind };

const deskPath = (fileId: string) => `/admin/desk/${fileId}`;
const bookingPath = (reference: string) => `/admin/bookings/${encodeURIComponent(reference)}`;

/**
 * Refusals a client cannot get past until one of us acts. A busy moment, an old price or an
 * open payment is not one. An approver who lost the right is not one either: the press then
 * closes the link with a cause, which is `desk_link_stopped`.
 */
const LINK_BLOCKED: ReadonlySet<DeskRefusalCode> = new Set<DeskRefusalCode>([
  "wallet_low",
  "supplier_paused",
  "over_daily_limit",
  "not_pilot_user",
  "limits_missing",
  "fx_missing",
  "currency_off",
  "below_floor",
  "over_cost_limit",
  "over_desk_limit",
]);

/**
 * A client's press that the price check refused for a reason of ours. The commit
 * writes the same row for its own refusals; the check comes before it and names no
 * link, so without this nobody would hear of it. Call it only there. Never throws:
 * the client's answer does not depend on it.
 */
export async function recordLinkBlocked(link: { id: string; inquiryId: string }, error: unknown, client: Actor): Promise<void> {
  const code = deskRefusalCode(error);
  // Over the Desk limit at the check means a new website price: the link closes as changed.
  if (!code || code === "over_desk_limit" || !LINK_BLOCKED.has(code)) return;
  // `audit` has already logged a failed write.
  await audit(client, "desk.payment_refused", { type: "desk_file", id: link.inquiryId }, { after: { code, linkId: link.id, pressedBy: "client" } }).catch(() => undefined);
}

/** Incidents raised in (since, now]. Empty while the Desk tables do not exist, so a sweep never fails on them. */
export async function deskEventIncidents(since: Date, now: Date, limit = 100): Promise<DeskIncident[]> {
  try {
    return [
      ...(await commitRefused(since, now, limit)),
      ...(await deliveryFailed(since, now, limit)),
      ...(await crmPending(since, now, limit)),
      ...(await linksChanged(since, now, limit)),
      ...(await linksRefused(since, now, limit)),
    ];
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

const linkIncident = (kind: DeskIncidentKind, link: { id: string; inquiryId: string }, reason: string, raisedAt: Date): DeskIncident => ({
  kind,
  entityKind: "crm_subject",
  entityId: `desk_link:${link.id}`,
  reason,
  raisedAt,
  orderId: null,
  orderReference: null,
  bookingId: null,
  supplierBookingRef: null,
  adminPath: deskPath(link.inquiryId),
});

async function linksChanged(since: Date, now: Date, limit: number): Promise<DeskIncident[]> {
  const rows = await prisma.deskPayLink.findMany({
    where: { closeReason: "changed", closedAt: { gt: since, lte: now } },
    orderBy: { closedAt: "desc" },
    take: limit,
    select: { id: true, inquiryId: true, closedAt: true },
  });
  return rows.map((r) => linkIncident("desk_link_changed", r, "desk_link_changed", r.closedAt!));
}

/**
 * Read from the file's history, where a refused press leaves a row. Raised at the first
 * row for the link and code: a client who presses ten times gives one alert, not a new
 * one whenever the sweep's dedup window ends. A link cannot be pressed after it expires,
 * so links that expired before the window have nothing to tell.
 */
async function linksRefused(since: Date, now: Date, limit: number): Promise<DeskIncident[]> {
  const codes = [...LINK_BLOCKED];
  const rows = await prisma.$queryRaw<{ id: string; inquiry_id: string; stopped: boolean; reason: string; first_at: Date }[]>`
    SELECT l.id::text AS id, l.inquiry_id::text AS inquiry_id, e.stopped, e.reason, min(e.created_at) AS first_at
    FROM desk_pay_links l
    JOIN LATERAL (
      SELECT a.created_at, a.action = 'desk.link_cancelled' AS stopped, coalesce(a.after->>'cause', a.after->>'code') AS reason
      FROM audit_logs a
      WHERE a.entity_type = 'desk_file' AND a.entity_id = l.inquiry_id::text AND a.created_at <= ${now}
        AND a.after->>'linkId' = l.id::text
        AND (
          (a.action = 'desk.payment_refused' AND a.after->>'pressedBy' = 'client' AND a.after->>'code' = ANY(${codes}::text[]))
          -- Staff who cancel a link give no cause; only a press that found it unusable does.
          OR (a.action = 'desk.link_cancelled' AND a.after->>'cause' IS NOT NULL)
        )
    ) e ON true
    WHERE l.expires_at > ${since}
    GROUP BY l.id, l.inquiry_id, e.stopped, e.reason
    HAVING min(e.created_at) > ${since}
    ORDER BY first_at DESC LIMIT ${limit}`;
  return rows.map((r) => linkIncident(r.stopped ? "desk_link_stopped" : "desk_link_blocked", { id: r.id, inquiryId: r.inquiry_id }, `desk_link_${r.reason}`, r.first_at));
}
