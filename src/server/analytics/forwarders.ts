import "server-only";
import { env } from "../lib/env";
import { log } from "../lib/logger";
import { gaMeasurementId } from "@/lib/ga-config";
import {
  buildGa4Payload,
  buildPosthogPayload,
  FORWARD_EVENTS,
  FORWARD_MAX_AGE_MS,
  skipReason,
  type ForwardContext,
  type ForwardEvent,
  type ForwarderName,
} from "../domain/analytics-forward";
import { analyticsForwardRepo, type ForwardColumn } from "../repositories/analytics-forward.repo";

/**
 * Downstream analytics destinations (§11.5; analytics plan batch O2) — a port
 * with one adapter per destination. `analytics_events` stays the source of
 * truth (§11.1); nothing here is ever the record.
 *
 * Contract (plan section 4.1, O2 items d to h):
 *  - Only rows the server recorded (`source === "server"`), only in
 *    production, only names on the destination's own allow-list
 *    (`FORWARD_EVENTS` in `domain/analytics-forward.ts`): GA4 gets
 *    `booking_confirmed` (as `purchase`), `inquiry_won`, `inquiry_lost`;
 *    PostHog gets `booking_confirmed`; Meta CAPI gets nothing (still a stub).
 *    Browser rows never pass: the browser sends its own events, so a server
 *    copy would count them twice.
 *  - Only when the order or inquiry stored `analyticsConsent = true`, and the
 *    destination's join key is known (GA `client_id`, `outlyy_aid`).
 *  - Payloads are built from explicit field lists in the domain module; event
 *    `props` (references, agent ids, contact fields) never reach a request.
 *  - Delivery is at most once: the row is claimed for the destination with a
 *    conditional UPDATE (`forwarded_<x>` false to true) before the request,
 *    and the claim is released when the request fails. The request path
 *    calls `forward` fire-and-forget; `retryPending` (inquiry sweep, every
 *    5 minutes) retries unsent rows younger than 72 hours. A crash between
 *    the claim and the request loses that send, which is accepted:
 *    `close_*_lead` has no dedupe key on GA4's side, so a double send would
 *    double count, and the warehouse keeps the truth either way.
 *  - Kill switches `ANALYTICS_FORWARD_GA4` and `ANALYTICS_FORWARD_POSTHOG`,
 *    default off. Off means nothing is claimed or sent; rows keep recording.
 *
 * Secrets: the GA4 API secret is only placed in the request URL and is never
 * logged; log lines carry the destination, the event name and the status.
 *
 * ---------------------------------------------------------------------------
 * TODO(meta-capi): Conversions API adapter (not in O2; Meta is not used on
 * OUTLYY per the analytics plan, so this stays a stub with an empty list).
 *   Endpoint: POST https://graph.facebook.com/v21.0/{META_DATASET_ID}/events
 *             ?access_token={META_CAPI_ACCESS_TOKEN}
 *   Body: { data: [MetaEvent], test_event_code?: META_CAPI_TEST_EVENT_CODE }
 *   MetaEvent = {
 *     event_name, event_time (unix seconds of occurredAt), event_id (ours —
 *     AC-META-01 dedup against the Pixel), action_source: "website",
 *     event_source_url (props.page_path joined to NEXT_PUBLIC_SITE_URL),
 *     user_data: { client_ip_address?, client_user_agent?, fbp?, fbc?,
 *                  em?: [sha256(lowercased email)], ph?: [sha256(E.164 digits)] },
 *     custom_data: { value, currency, content_ids?, content_type: "product" }
 *   }
 *   `booking_confirmed` -> Purchase is NOT sent through CAPI in inquiry mode:
 *   the offline conversions job owns it (`offline-conversions.ts`); sending it
 *   here as well would double count. Before this adapter is built, its name
 *   list in FORWARD_EVENTS must be decided, and browser rows stay excluded.
 * ---------------------------------------------------------------------------
 */

/** What the request path hands to `forward` (an `analytics_events` row just written). */
export interface ForwardableEvent {
  name: string;
  eventId: string;
  source: "client" | "server";
  environment: string;
  occurredAt?: Date;
  inquiryId?: string;
  orderId?: string;
  productSlug?: string;
  rail?: string;
  tier?: string;
  valueMinor?: bigint;
  currency?: string;
  sessionId?: string;
  anonId?: string;
  props?: Record<string, unknown>;
}

export interface Forwarder {
  readonly name: ForwarderName;
  /** Delivery flag on `analytics_events`; null for a stub that never sends. */
  readonly column: ForwardColumn | null;
  readonly implemented: boolean;
  /** Kill switch on and credentials present. */
  enabled(): boolean;
  /** The request body, or null when this event must not be sent. */
  payload(event: ForwardEvent, ctx: ForwardContext | null): unknown | null;
  /** Posts the body; true on a 2xx answer. May throw. */
  send(body: unknown): Promise<boolean>;
}

/** Each request gives up after this long; the sweep retries. */
export const FORWARD_TIMEOUT_MS = 5_000;
/** Rows retried per destination per sweep run. */
export const FORWARD_RETRY_LIMIT = 50;

const GA4_COLLECT_URL = "https://www.google-analytics.com/mp/collect";
export const POSTHOG_DEFAULT_HOST = "https://eu.i.posthog.com";

/** `<host>/i/v0/e/` on an https host; the EU host when the setting is missing or not https. */
export function posthogCaptureUrl(host: string | undefined): string {
  let base = POSTHOG_DEFAULT_HOST;
  if (host) {
    try {
      const u = new URL(host);
      if (u.protocol === "https:" && !u.username && !u.password) base = u.origin;
    } catch {
      /* not a URL: keep the EU host */
    }
  }
  return `${base}/i/v0/e/`;
}

async function postJson(url: string, body: unknown): Promise<number> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    cache: "no-store",
  });
  return res.status;
}

/**
 * Meta standard event for one of ours, or null when the event has no Meta
 * meaning. Exported so the CAPI adapter and the offline job share one table.
 */
export function metaEventName(name: string): "ViewContent" | "Search" | "AddToCart" | "InitiateCheckout" | "Lead" | "Purchase" | null {
  switch (name) {
    case "activity_viewed":
      return "ViewContent";
    case "search_submitted":
      return "Search";
    case "inquiry_item_added":
    case "add_to_cart":
      return "AddToCart";
    case "inquiry_started":
    case "checkout_started":
      return "InitiateCheckout";
    case "inquiry_submitted":
    case "whatsapp_initiated":
      return "Lead";
    case "booking_confirmed":
      return "Purchase";
    default:
      return null;
  }
}

const metaCapi: Forwarder = {
  name: "meta_capi",
  column: null,
  implemented: false,
  enabled: () => false,
  payload: () => null,
  async send() {
    return false;
  },
};

const posthog: Forwarder = {
  name: "posthog",
  column: "forwardedPosthog",
  implemented: true,
  enabled: () => {
    const e = env();
    return e.ANALYTICS_FORWARD_POSTHOG === true && Boolean(e.NEXT_PUBLIC_POSTHOG_KEY);
  },
  payload: (event, ctx) => buildPosthogPayload(event, ctx, env().NEXT_PUBLIC_POSTHOG_KEY ?? ""),
  async send(body) {
    const status = await postJson(posthogCaptureUrl(env().NEXT_PUBLIC_POSTHOG_HOST), body);
    if (status < 200 || status >= 300) log.warn("analytics.forward_rejected", { forwarder: "posthog", status });
    return status >= 200 && status < 300;
  },
};

const ga4: Forwarder = {
  name: "ga4",
  column: "forwardedGa4",
  implemented: true,
  enabled: () => {
    const e = env();
    return e.ANALYTICS_FORWARD_GA4 === true && Boolean(e.GA4_API_SECRET) && Boolean(gaMeasurementId());
  },
  payload: (event, ctx) => buildGa4Payload(event, ctx),
  async send(body) {
    const id = gaMeasurementId();
    const secret = env().GA4_API_SECRET;
    if (!id || !secret) return false;
    const url = `${GA4_COLLECT_URL}?measurement_id=${encodeURIComponent(id)}&api_secret=${encodeURIComponent(secret)}`;
    const status = await postJson(url, body);
    if (status < 200 || status >= 300) log.warn("analytics.forward_rejected", { forwarder: "ga4", status });
    return status >= 200 && status < 300;
  },
};

const ALL: Forwarder[] = [metaCapi, posthog, ga4];

export type DeliveryOutcome = "sent" | "failed" | "skipped" | "claimed_elsewhere";

function toForwardEvent(e: ForwardableEvent | ForwardEvent): ForwardEvent {
  return {
    name: e.name,
    eventId: e.eventId,
    source: e.source,
    environment: e.environment,
    occurredAt: e.occurredAt ?? new Date(),
    inquiryId: e.inquiryId ?? null,
    orderId: e.orderId ?? null,
    rail: e.rail ?? null,
    valueMinor: e.valueMinor ?? null,
    currency: e.currency ?? null,
  };
}

/** True when this process may send anything at all. */
function productionProcess(): boolean {
  return env().APP_ENV === "production";
}

/**
 * One row to one destination: gate, build, claim, send, release on failure.
 * Never throws.
 */
async function deliver(f: Forwarder, event: ForwardEvent): Promise<DeliveryOutcome> {
  const column = f.column;
  if (!column || !f.implemented || !FORWARD_EVENTS[f.name].has(event.name)) return "skipped";
  if (event.environment !== "production" || event.source !== "server") return "skipped";
  let claimed = false;
  try {
    const ctx = await analyticsForwardRepo.context(event);
    if (skipReason(f.name, event, ctx) !== null) return "skipped";
    const body = f.payload(event, ctx);
    if (!body) return "skipped";
    claimed = await analyticsForwardRepo.claim(event.eventId, column);
    if (!claimed) return "claimed_elsewhere";
    if (await f.send(body)) return "sent";
  } catch (error) {
    log.warn("analytics.forwarder_error", { forwarder: f.name, name: event.name, error: error instanceof Error ? error.name : "unknown" });
  }
  if (!claimed) return "failed";
  try {
    await analyticsForwardRepo.release(event.eventId, column);
  } catch {
    // The row stays claimed and is not retried: at most once wins over at least once here.
    log.error("analytics.forward_release_failed", { forwarder: f.name, name: event.name });
  }
  return "failed";
}

export const forwarders = {
  /**
   * Fan out one freshly written row to every enabled destination whose list
   * names it. Never throws; never awaited by the request path (callers
   * `void` it). Non-production events and processes never forward (§11.8).
   */
  async forward(event: ForwardableEvent): Promise<void> {
    if (event.environment !== "production" || event.source !== "server") return;
    if (!productionProcess()) return;
    const e = toForwardEvent(event);
    for (const f of ALL) {
      if (!f.enabled() || !FORWARD_EVENTS[f.name].has(e.name)) continue;
      await deliver(f, e);
    }
  },

  /**
   * Retries rows not yet sent, younger than 72 hours (GA4's limit for
   * Measurement Protocol timestamps). Called by the inquiry sweep. Each row
   * is claimed first, so a send still in flight from the request path is
   * never repeated. Never throws.
   */
  async retryPending(now: Date = new Date(), limit: number = FORWARD_RETRY_LIMIT): Promise<{ sent: number; failed: number }> {
    const summary = { sent: 0, failed: 0 };
    if (!productionProcess()) return summary;
    const since = new Date(now.getTime() - FORWARD_MAX_AGE_MS);
    for (const f of ALL) {
      if (!f.column || !f.enabled()) continue;
      let rows: ForwardEvent[];
      try {
        rows = await analyticsForwardRepo.pending(f.column, [...FORWARD_EVENTS[f.name]], since, "production", limit);
      } catch {
        log.warn("analytics.forward_retry_read_failed", { forwarder: f.name });
        continue;
      }
      for (const row of rows) {
        const outcome = await deliver(f, row);
        if (outcome === "sent") summary.sent++;
        else if (outcome === "failed") summary.failed++;
      }
    }
    return summary;
  },

  list: () => ALL.map((f) => ({ name: f.name, enabled: f.enabled(), implemented: f.implemented })),
};

/** Test seam: the adapters, so a unit test can build payloads with the real wiring. */
export const __forwardersForTest = { ALL, deliver, toForwardEvent };
