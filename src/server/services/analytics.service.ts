import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";
import { env } from "../lib/env";
import { log } from "../lib/logger";
import { Errors } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { requirePermission, type Actor, requireAnyPermission } from "../lib/actor";
import { forwarders } from "../analytics/forwarders";
import { defer } from "../lib/defer";
import { analyticsRepo, type DateRange, type FunnelReport, type ReconciliationRow, type SourceRow, type TierRateRow } from "../repositories/analytics.repo";

/**
 * Analytics — our collector is the source of truth (§11.1, §17 §5.3).
 *
 *  - `collect()` persists client events from POST /api/events (validated,
 *    rate-limited and enriched by the route).
 *  - `emit()` records server-emitted events on state transitions. Money and
 *    pipeline events (`inquiry_submitted`, `inquiry_won`, `booking_confirmed`)
 *    come from services, never from the browser.
 *  - Forwarding to GA4 / PostHog (Meta CAPI stays a stub) is a port
 *    (`analytics/forwarders`). Server rows only, each destination with its
 *    own event allow-list, behind kill switches that default off. It runs
 *    through `defer()` (Next `after()`) once the row is written; the request
 *    never waits on it, and the inquiry sweep retries released rows
 *    (`retryForwards`).
 *    Client rows are never forwarded: the browser sends its own copies.
 *  - `report()` / `funnel()` expose the owned-SQL reports (§11.6) behind
 *    `reports.view`.
 *
 * Privacy (§11.9, §13.7.1): dietary, accessibility, special requests and any
 * contact field are stripped from `props` before the row is written, so they
 * can never reach a forwarder by accident. Analytics must never break an
 * inquiry: every write is caught and logged.
 *
 * Verified instant-order events (PRD-16, PRV-4, CR-B3-12): `emitVerified`
 * records `payment_authorized`, `payment_captured`, `supplier_confirmed`,
 * `ticket_ready` and `order_partially_fulfilled`, only from state
 * transitions that already committed on provider- or supplier-verified
 * evidence (the payment saga, the document service). Each is recorded once
 * per order or order item (a stable `event_id`, unique with `source`), with
 * a per-event allowlist of props (ids, the order reference, counts; never a
 * contact, a code, a token or an amount). They are NOT forwarded to Meta,
 * GA4 or PostHog: `UNFORWARDED_SERVER_EVENTS` keeps them in our own table
 * until the owner decides how ad conversions change.
 *
 * Desk sales (doc 31 §2.24): a paid order sold on the staff Desk is one row
 * of its own, `desk_sale_paid` (`emitDeskSalePaid`), on the same terms: our
 * table (and its warehouse copy) only, never forwarded, no contact, code, cost
 * or margin. Its own name and rail `assisted` keep it out of every website count.
 */

export interface ServerEventInput {
  name: string;
  eventId?: string;
  occurredAt?: Date;
  inquiryId?: string;
  orderId?: string;
  productSlug?: string;
  rail?: "self_serve" | "assisted";
  tier?: string;
  valueMinor?: bigint;
  currency?: string;
  sessionId?: string;
  anonId?: string;
  props?: Record<string, unknown>;
}

export interface ClientEventInput {
  event: string;
  event_id: string;
  ts?: number;
  props: Record<string, unknown>;
  sessionId?: string;
  anonId?: string;
  ipHash?: string;
  userAgent?: string;
  geoCountry?: string;
}

/* ---------------------------------------------------------------------------
 * PII scrub — exact keys (after normalisation) plus fragments that catch
 * variants like `lead_phone`, `traveller_email`, `dietary_requirements`.
 * ------------------------------------------------------------------------ */

const PII_EXACT = new Set([
  "dietary", "accessibility", "special_requests", "specialrequests", "notes", "message", "comments",
  "hotel", "hotel_name", "pickup_zone", "pickup_address", "address", "room_number",
  "phone", "email", "name", "full_name", "first_name", "last_name", "lead_name", "lead_phone", "lead_email",
  "whatsapp", "whatsapp_number", "contact", "contact_number",
  "passport", "passport_number", "dob", "date_of_birth", "nationality",
  "ip", "ip_address", "user_agent",
  "password", "token", "otp", "authorization", "cookie",
]);
const PII_FRAGMENTS = ["phone", "email", "passport", "dietary", "accessib", "special_request", "allerg", "medical", "password", "secret", "token"];

function isPiiKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (PII_EXACT.has(k)) return true;
  return PII_FRAGMENTS.some((f) => k.includes(f));
}

export function scrubProps(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) if (!isPiiKey(k) && v !== undefined) out[k] = v;
  return out;
}

/* ---------------------------------------------------------------------------
 * Verified server events (PRD-16)
 * ------------------------------------------------------------------------ */

/**
 * The props each verified event may carry. Anything else a caller passes is
 * dropped; values must be short codes or finite numbers.
 */
export const VERIFIED_EVENT_PROPS = Object.freeze({
  /** The saga accepted a provider-verified authorization (or a capture-first debit) as the order's payment. */
  payment_authorized: ["order_reference"],
  /** The provider's read shows the order's payment captured in full (the saga moved to `captured` or `confirm_pending`). */
  payment_captured: ["order_reference"],
  /** The engine reports the order item's booking `confirmed` and the saga reached `fulfilled`. */
  supplier_confirmed: ["order_reference", "order_item_id"],
  /** The order item's tickets became `issued` (valid codes and a valid PDF). */
  ticket_ready: ["order_reference", "order_item_id", "document_version"],
  /** The order's status became `partially_confirmed` (multi-item orders; unreachable while those are deferred). */
  order_partially_fulfilled: ["order_reference", "item_count", "confirmed_item_count"],
} as const satisfies Record<string, readonly string[]>);

export type VerifiedEventName = keyof typeof VERIFIED_EVENT_PROPS;

/** A paid order sold on the staff Desk. Not a website conversion, and never to be forwarded anywhere. */
export const DESK_SALE_PAID_EVENT = "desk_sale_paid";

/**
 * Server events kept out of every forwarder (Meta CAPI, GA4, PostHog). The
 * forwarder owner's hook: remove a name from this set in the same change
 * that maps it in `analytics/forwarders.ts`. `desk_sale_paid` stays here for
 * good.
 */
export const UNFORWARDED_SERVER_EVENTS: ReadonlySet<string> = new Set([...Object.keys(VERIFIED_EVENT_PROPS), DESK_SALE_PAID_EVENT]);

const PROP_CODE = /^[A-Za-z0-9_.:-]{1,80}$/;

function verifiedProps(name: VerifiedEventName, props: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const key of VERIFIED_EVENT_PROPS[name] as readonly string[]) {
    const v = props[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "string" && PROP_CODE.test(v)) out[key] = v;
  }
  return scrubProps(out) as Record<string, string | number>;
}

export interface VerifiedEventInput {
  name: VerifiedEventName;
  orderId: string;
  /** Per-item events (`supplier_confirmed`, `ticket_ready`): recorded once per item; otherwise once per order. */
  orderItemId?: string | null;
  props?: Record<string, unknown>;
  occurredAt?: Date;
}

const RANGE_MAX_DAYS = 366;

function assertRange(range: DateRange): DateRange {
  const from = new Date(range.from);
  const to = new Date(range.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
    throw Errors.validation({ range: "from must be before to" });
  }
  if (to.getTime() - from.getTime() > RANGE_MAX_DAYS * 86_400_000) {
    throw Errors.validation({ range: `Pick a range of at most ${RANGE_MAX_DAYS} days` });
  }
  return { from, to };
}

export interface AnalyticsReport {
  range: { from: string; to: string };
  funnel: FunnelReport;
  byTier: TierRateRow[];
  sources: SourceRow[];
  reconciliation: ReconciliationRow[];
  forwarders: { name: string; enabled: boolean; implemented: boolean }[];
}

export const analyticsService = {
  async emit(input: ServerEventInput): Promise<void> {
    const e = env();
    const eventId = input.eventId ?? `${input.name}-${uuidv7()}`;
    const props = scrubProps(input.props ?? {});
    const occurredAt = input.occurredAt ?? new Date();
    try {
      await prisma.analyticsEvent.create({
        data: {
          id: uuidv7(),
          eventId,
          name: input.name,
          occurredAt,
          sessionId: input.sessionId,
          anonId: input.anonId,
          inquiryId: input.inquiryId,
          orderId: input.orderId,
          productSlug: input.productSlug,
          rail: input.rail,
          tier: input.tier?.slice(0, 1),
          valueMinor: input.valueMinor,
          currency: input.currency,
          props: props as Prisma.InputJsonValue,
          source: "server",
          environment: e.APP_ENV,
        },
      });
    } catch (error) {
      log.error("analytics.emit_failed", { name: input.name, error });
      return;
    }
    // Verified instant-order events stay in our table only (see UNFORWARDED_SERVER_EVENTS).
    if (UNFORWARDED_SERVER_EVENTS.has(input.name)) return;
    // After the response, kept alive by Next `after()`; never awaited by the caller.
    const forwardable = { ...input, occurredAt, props, eventId, source: "server" as const, environment: e.APP_ENV };
    defer("analytics.forward", () => forwarders.forward(forwardable));
  },

  /**
   * `booking_confirmed` for an instant order (analytics plan batch O2, item
   * c): the business conversion, "order paid". Called by the payment saga
   * after the commit of a move made on the provider's verified read of a full
   * capture. Once per order: the event id is stable (`booking_confirmed:<order
   * id>`, unique with `source`), so a repeat is `duplicate`. Value and
   * currency are the order total in the charged currency. Props hold counts
   * and codes only, never the order reference, a contact or an amount
   * breakdown. A Desk sale (rail `assisted`, doc 31 §2.24) is not a website
   * conversion: nothing is recorded or forwarded for it here, it has its own
   * event (`emitDeskSalePaid`). Never throws,
   * so it can neither fail nor undo the saga.
   */
  async emitBookingConfirmed(orderId: string, occurredAt: Date = new Date()): Promise<"recorded" | "duplicate" | "failed"> {
    try {
      const e = env();
      const order = await prisma.order.findUnique({
        where: { id: orderId },
        select: { rail: true, currency: true, totalInr: true, totalAed: true, items: { select: { tierSnapshot: true }, orderBy: { quoteLineIndex: "asc" } } },
      });
      // Also keeps every Desk sale out: its order is `assisted`, whatever took the payment.
      if (!order || order.rail !== "self_serve") return "failed";
      const eventId = `booking_confirmed:${orderId}`;
      const valueMinor = order.currency === "INR" ? order.totalInr : order.totalAed;
      const tier = order.items[0]?.tierSnapshot?.slice(0, 1);
      const props = { item_count: order.items.length, payment_collection: "gateway" };
      const written = await prisma.analyticsEvent.createMany({
        data: [
          {
            id: uuidv7(),
            eventId,
            name: "booking_confirmed",
            occurredAt,
            orderId,
            rail: "self_serve",
            tier,
            valueMinor,
            currency: order.currency,
            props: props as Prisma.InputJsonValue,
            source: "server",
            environment: e.APP_ENV,
          },
        ],
        skipDuplicates: true,
      });
      if (written.count === 0) return "duplicate";
      const forwardable = { name: "booking_confirmed", eventId, source: "server" as const, environment: e.APP_ENV, occurredAt, orderId, rail: "self_serve", valueMinor, currency: order.currency };
      defer("analytics.forward", () => forwarders.forward(forwardable));
      return "recorded";
    } catch {
      log.warn("analytics.emit_failed", { name: "booking_confirmed" });
      return "failed";
    }
  },

  /**
   * `desk_sale_paid`: one row in our own table for a paid order sold on the
   * staff Desk (doc 31 §2.24). Called by `emitVerified` when the payment saga
   * reports the order's verified full capture. At most once per order: the event id is
   * stable, so a repeated webhook or job run is `duplicate`. Holds the order
   * id, the total in the charged currency and the way to pay (`link` when the
   * order was opened from a payment link, else `qr`); never the reference, a
   * contact, a ticket code, the supplier cost or the margin. It never reaches
   * the forwarders. Written after the payment commits, so a crash in between loses
   * it, and it stays after a refund: take money totals from orders. `failed` for
   * an order that is not a Desk sale. Never throws.
   */
  async emitDeskSalePaid(orderId: string, occurredAt: Date = new Date()): Promise<"recorded" | "duplicate" | "failed"> {
    try {
      const order = await prisma.order.findFirst({
        where: { id: orderId, items: { some: { fulfilmentOrigin: "staff_desk" } } },
        select: { currency: true, totalInr: true, totalAed: true, staffAuthorisations: { where: { payLinkId: { not: null } }, select: { id: true }, take: 1 } },
      });
      if (!order) return "failed";
      const written = await prisma.analyticsEvent.createMany({
        data: [
          {
            id: uuidv7(),
            eventId: `${DESK_SALE_PAID_EVENT}:${orderId}`,
            name: DESK_SALE_PAID_EVENT,
            occurredAt,
            orderId,
            rail: "assisted",
            valueMinor: order.currency === "INR" ? order.totalInr : order.totalAed,
            currency: order.currency,
            props: { sale_channel: "staff_desk", way_to_pay: order.staffAuthorisations.length ? "link" : "qr" },
            source: "server",
            environment: env().APP_ENV,
          },
        ],
        skipDuplicates: true,
      });
      return written.count === 0 ? "duplicate" : "recorded";
    } catch {
      log.warn("analytics.desk_sale_emit_failed", { orderId });
      return "failed";
    }
  },

  /**
   * Retries forwarding of released server rows younger than 71 hours, inside
   * the forwarders' time budget. Called by the inquiry sweep (every 5
   * minutes). Never throws.
   */
  async retryForwards(now: Date = new Date()): Promise<{ sent: number; failed: number; unknown: number; deferred: number }> {
    try {
      return await forwarders.retryPending(now);
    } catch {
      log.warn("analytics.forward_retry_failed", {});
      return { sent: 0, failed: 0, unknown: 0, deferred: 0 };
    }
  },

  /**
   * Records one verified instant-order event (PRD-16). Call only after the
   * transition that proves it has committed. Once per order (or order item):
   * a repeat is `duplicate`, not an error. Never throws and never forwards,
   * so it can neither fail nor undo a money or document transition.
   *
   * These events count website sales, so an order sold on the staff Desk is
   * `skipped` (doc 31 §2.24); its `payment_captured` records the Desk's own
   * `desk_sale_paid` instead. The item's origin decides, not the order's
   * rail: a converted lead keeps recording as before.
   */
  async emitVerified(input: VerifiedEventInput): Promise<"recorded" | "duplicate" | "failed" | "skipped"> {
    try {
      const e = env();
      const order = await prisma.order.findUnique({ where: { id: input.orderId }, select: { reference: true, items: { where: { fulfilmentOrigin: "staff_desk" }, select: { id: true }, take: 1 } } });
      if (!order) return "failed";
      if (order.items.length) {
        if (input.name === "payment_captured") await analyticsService.emitDeskSalePaid(input.orderId, input.occurredAt);
        return "skipped";
      }
      const scope = input.orderItemId ?? input.orderId;
      const props = verifiedProps(input.name, { ...input.props, order_reference: order.reference, order_item_id: input.orderItemId ?? undefined });
      // ON CONFLICT DO NOTHING: (event_id, source) is unique, so a repeat is an answer, not an error.
      const written = await prisma.analyticsEvent.createMany({
        data: [
          {
            id: uuidv7(),
            // Stable per order or item: the event exists once.
            eventId: `${input.name}:${scope}`,
            name: input.name,
            occurredAt: input.occurredAt ?? new Date(),
            orderId: input.orderId,
            rail: "self_serve",
            props: props as Prisma.InputJsonValue,
            source: "server",
            environment: e.APP_ENV,
          },
        ],
        skipDuplicates: true,
      });
      if (written.count === 0) return "duplicate";
      return "recorded";
    } catch {
      log.warn("analytics.verified_emit_failed", { name: input.name });
      return "failed";
    }
  },

  /**
   * `order_partially_fulfilled` when the order's status is
   * `partially_confirmed`; nothing otherwise. Never throws.
   */
  async emitIfPartiallyFulfilled(orderId: string): Promise<"recorded" | "duplicate" | "failed" | "skipped" | "not_partial"> {
    try {
      const order = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, items: { select: { status: true } } } });
      if (order?.status !== "partially_confirmed") return "not_partial";
      return analyticsService.emitVerified({
        name: "order_partially_fulfilled",
        orderId,
        props: { item_count: order.items.length, confirmed_item_count: order.items.filter((i) => i.status === "confirmed").length },
      });
    } catch {
      log.warn("analytics.verified_emit_failed", { name: "order_partially_fulfilled" });
      return "failed";
    }
  },

  async collect(events: ClientEventInput[]): Promise<{ accepted: number; duplicates: number }> {
    const e = env();
    let accepted = 0;
    let duplicates = 0;
    for (const ev of events) {
      const props = scrubProps(ev.props);
      // Client-supplied: only a finite value that fits a BIGINT exactly becomes value_minor.
      const minor = typeof props.value === "number" ? Math.round(props.value * 100) : Number.NaN;
      const value = Number.isSafeInteger(minor) ? BigInt(minor) : undefined;
      const occurredAt = ev.ts ? new Date(ev.ts) : new Date();
      const row = {
        eventId: ev.event_id,
        name: ev.event,
        occurredAt,
        sessionId: ev.sessionId,
        anonId: ev.anonId,
        productSlug: typeof props.activity_slug === "string" ? props.activity_slug.slice(0, 120) : undefined,
        rail: typeof props.rail === "string" ? props.rail : undefined,
        tier: typeof props.tier === "string" ? props.tier.slice(0, 1).toUpperCase() : undefined,
        valueMinor: value,
        currency: typeof props.currency === "string" ? props.currency.slice(0, 3) : undefined,
      };
      try {
        await prisma.analyticsEvent.create({
          data: {
            id: uuidv7(),
            ...row,
            props: props as Prisma.InputJsonValue,
            source: "client",
            ipHash: ev.ipHash,
            userAgent: ev.userAgent,
            geoCountry: ev.geoCountry,
            environment: e.APP_ENV,
          },
        });
        accepted++;
      } catch (error) {
        // Unique (event_id, source) — sendBeacon retries produce duplicates; that is fine.
        if ((error as { code?: string }).code === "P2002") duplicates++;
        else log.warn("analytics.collect_failed", { name: ev.event, error });
        continue;
      }
      // Browser rows are never forwarded from the server (analytics plan O2, item d): the
      // browser already sent them to GA4 and PostHog, so a server copy would double count.
    }
    return { accepted, duplicates };
  },

  /* ============================================================ reports */

  /** Everything the inquiries report page needs from analytics, in one call. */
  async report(actor: Actor, range: DateRange): Promise<AnalyticsReport> {
    requirePermission(actor, "reports.view");
    const r = assertRange(range);
    const [funnel, byTier, sources, reconciliation] = await Promise.all([
      analyticsRepo.funnel(r),
      analyticsRepo.inquiryRateByTier(r),
      analyticsRepo.sourceBreakdown(r),
      analyticsRepo.reconciliation(r),
    ]);
    return {
      range: { from: r.from.toISOString(), to: r.to.toISOString() },
      funnel,
      byTier,
      sources,
      reconciliation,
      forwarders: forwarders.list(),
    };
  },

  /**
   * Inquiry-mode operations dashboard (`analytics.view`): daily trend, top
   * activities, WhatsApp clicks by placement, status changes and per-agent
   * performance. Booking-mode metrics plug in here once orders flow (§17 §5.3).
   */
  async inquiryDashboard(actor: Actor, range: DateRange) {
    requireAnyPermission(actor, ["analytics.view", "reports.view"]);
    const r = assertRange(range);
    const [daily, topActivities, whatsapp, statusChanges, agents, funnel, sources] = await Promise.all([
      analyticsRepo.daily(r),
      analyticsRepo.topActivities(r),
      analyticsRepo.whatsappClicks(r),
      analyticsRepo.statusChanges(r),
      analyticsRepo.agentPerformance(r),
      analyticsRepo.funnel(r),
      analyticsRepo.sourceBreakdown(r),
    ]);
    return { range: { from: r.from.toISOString(), to: r.to.toISOString() }, daily, topActivities, whatsapp, statusChanges, agents, funnel, sources };
  },

  async agentPerformance(actor: Actor, range: DateRange) {
    requireAnyPermission(actor, ["analytics.view", "reports.view"]);
    return analyticsRepo.agentPerformance(assertRange(range));
  },

  async funnel(actor: Actor, range: DateRange): Promise<FunnelReport> {
    requirePermission(actor, "reports.view");
    return analyticsRepo.funnel(assertRange(range));
  },

  async inquiryRateByTier(actor: Actor, range: DateRange): Promise<TierRateRow[]> {
    requirePermission(actor, "reports.view");
    return analyticsRepo.inquiryRateByTier(assertRange(range));
  },

  async sourceBreakdown(actor: Actor, range: DateRange): Promise<SourceRow[]> {
    requirePermission(actor, "reports.view");
    return analyticsRepo.sourceBreakdown(assertRange(range));
  },
};
