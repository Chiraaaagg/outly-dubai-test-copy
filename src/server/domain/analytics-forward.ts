/**
 * Server-side forwarding of outcome events to GA4 and PostHog (analytics
 * plan batch O2, sections 2.2, 2.5 and 2.6). Pure: no I/O, no env, no clock.
 *
 * What may leave, decided here and nowhere else:
 *
 *  - Only rows recorded by the server (`source === "server"`) in production.
 *    Browser rows reach GA4 and PostHog from the browser itself; forwarding
 *    them again from the server would count every event twice.
 *  - Each forwarder has its own event-name allow-list (`FORWARD_EVENTS`).
 *    Anything not named there is never sent. The five verified money events
 *    (`payment_authorized` ... `order_partially_fulfilled`) and the staff
 *    Desk's `desk_sale_paid` are on no list.
 *  - Only when the order or inquiry stored measurement consent as true at the
 *    time (`analyticsConsent`), and the destination's join key is known.
 *  - Every payload is built from an explicit field list: the order id, value,
 *    currency, item count, rail and the visitor's analytics ids. `props` is
 *    never passed through, so order and inquiry references, agent ids, names,
 *    emails, phones, free text and supplier net rates cannot leave.
 */

export type ForwarderName = "ga4" | "posthog" | "meta_capi";

/** Event names each forwarder may send (owner decision D1, 7 Dec 2026). Meta stays a stub: nothing. */
export const FORWARD_EVENTS: Readonly<Record<ForwarderName, ReadonlySet<string>>> = Object.freeze({
  ga4: new Set(["booking_confirmed", "inquiry_won", "inquiry_lost"]),
  posthog: new Set(["booking_confirmed"]),
  meta_capi: new Set<string>(),
});

/**
 * GA4 accepts Measurement Protocol events up to 72 hours old. The retry
 * sweep stops at 71 hours for both destinations, so a row picked at the edge
 * of the window is still inside GA4's limit when the request lands.
 */
export const FORWARD_MAX_AGE_MS = 71 * 60 * 60 * 1000;

/** GA4 event names for ours (plan section 2.2). */
export const GA4_SERVER_EVENT: Readonly<Record<string, string>> = Object.freeze({
  booking_confirmed: "purchase",
  inquiry_won: "close_convert_lead",
  inquiry_lost: "close_unconvert_lead",
});

/** One `analytics_events` row, as the forwarders see it. */
export interface ForwardEvent {
  name: string;
  eventId: string;
  source: "client" | "server";
  environment: string;
  occurredAt: Date;
  inquiryId?: string | null;
  orderId?: string | null;
  rail?: string | null;
  valueMinor?: bigint | null;
  currency?: string | null;
}

/**
 * The consent snapshot and join keys stored on the event's order (preferred)
 * or, for an event with no order, its inquiry. `itemCount` is the order's
 * item count, read from the order itself, never from event props.
 */
export interface ForwardContext {
  analyticsConsent: boolean | null;
  gaClientId: string | null;
  gaSessionId: string | null;
  analyticsAid: string | null;
  itemCount: number | null;
}

/**
 * What an order or inquiry stores at checkout or submission (plan section
 * 2.5): the measurement-consent snapshot and, only when it is true, the join
 * keys. Built from the request by `analytics/request-ids.ts`.
 */
export interface AnalyticsSnapshot {
  analyticsConsent: boolean;
  gaClientId: string | null;
  gaSessionId: string | null;
  analyticsAid: string | null;
}

export type Ga4ParamValue = string | number;

export interface Ga4MpPayload {
  client_id: string;
  timestamp_micros: number;
  non_personalized_ads: true;
  consent: { ad_user_data: "DENIED"; ad_personalization: "DENIED" };
  events: [{ name: string; params: Record<string, Ga4ParamValue> }];
}

export interface PosthogCapturePayload {
  api_key: string;
  /** Deterministic per row (UUID v5 of our event id): PostHog keeps one copy of a repeated send. */
  uuid: string;
  event: string;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, string | number | boolean>;
}

/** The only GA4 event params any server event may carry. */
export const GA4_PARAM_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  purchase: ["transaction_id", "value", "currency", "item_count", "booking_rail", "event_source", "session_id", "engagement_time_msec"],
  close_convert_lead: ["value", "currency", "event_source"],
  close_unconvert_lead: ["event_source"],
});

/** The only PostHog properties a server event may carry. */
export const POSTHOG_PROPERTY_FIELDS: readonly string[] = Object.freeze([
  "aid",
  "order_id",
  "value",
  "currency",
  "item_count",
  "booking_rail",
  "event_source",
  "$lib",
  "$process_person_profile",
]);

const GA_CLIENT_ID = /^\d{5,20}\.\d{5,20}$/;
const GA_SESSION_ID = /^\d{5,20}$/;
/** `outlyy_aid`: `crypto.randomUUID()` or the older id shape (`validId` in src/lib/analytics.ts). */
const AID = /^[A-Za-z0-9_-]{8,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY = /^[A-Z]{3}$/;
const RAILS: ReadonlySet<string> = new Set(["self_serve", "assisted"]);

export function cleanGaClientId(v: unknown): string | null {
  return typeof v === "string" && GA_CLIENT_ID.test(v.trim()) ? v.trim() : null;
}

export function cleanGaSessionId(v: unknown): string | null {
  return typeof v === "string" && GA_SESSION_ID.test(v.trim()) ? v.trim() : null;
}

export function cleanAid(v: unknown): string | null {
  return typeof v === "string" && AID.test(v) ? v : null;
}

/** Why a row is not sent to a forwarder, or null when it may be. */
export type SkipReason = "not_production" | "not_server" | "not_listed" | "no_consent" | "no_join_key";

export function skipReason(forwarder: ForwarderName, event: ForwardEvent, ctx: ForwardContext | null): SkipReason | null {
  if (event.environment !== "production") return "not_production";
  if (event.source !== "server") return "not_server";
  if (!FORWARD_EVENTS[forwarder].has(event.name)) return "not_listed";
  if (!ctx || ctx.analyticsConsent !== true) return "no_consent";
  if (forwarder === "ga4" && !cleanGaClientId(ctx.gaClientId)) return "no_join_key";
  if (forwarder === "posthog" && !cleanAid(ctx.analyticsAid)) return "no_join_key";
  return null;
}

/** Value and currency travel together or not at all. Minor units (paise, fils) to major. */
function money(event: ForwardEvent): { value?: number; currency?: string } {
  if (event.valueMinor === null || event.valueMinor === undefined) return {};
  if (!event.currency || !CURRENCY.test(event.currency)) return {};
  const value = Number(event.valueMinor) / 100;
  return Number.isFinite(value) && value >= 0 ? { value, currency: event.currency } : {};
}

function orderId(event: ForwardEvent): string | undefined {
  return event.orderId && UUID.test(event.orderId) ? event.orderId : undefined;
}

function rail(event: ForwardEvent): string | undefined {
  return event.rail && RAILS.has(event.rail) ? event.rail : undefined;
}

function itemCount(ctx: ForwardContext): number | undefined {
  return typeof ctx.itemCount === "number" && Number.isInteger(ctx.itemCount) && ctx.itemCount >= 0 ? ctx.itemCount : undefined;
}

function compact<T>(o: Record<string, T | undefined>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}

/**
 * The Measurement Protocol body for one event, or null when it must not be
 * sent. Assisted purchases and lead outcomes happen days after the visit, so
 * they carry no `session_id` and GA4 does not attach them to a dead session;
 * an instant purchase, minutes after checkout, carries the session id when
 * one was stored. No `user_id` (that is release O-R3). Ad signals are denied:
 * OUTLYY runs no advertising.
 */
export function buildGa4Payload(event: ForwardEvent, ctx: ForwardContext | null): Ga4MpPayload | null {
  if (skipReason("ga4", event, ctx) !== null || !ctx) return null;
  const name = GA4_SERVER_EVENT[event.name];
  const clientId = cleanGaClientId(ctx.gaClientId);
  if (!name || !clientId) return null;

  let params: Record<string, Ga4ParamValue | undefined>;
  if (name === "purchase") {
    const tx = orderId(event);
    if (!tx) return null;
    const instant = event.rail === "self_serve";
    const sessionId = instant ? cleanGaSessionId(ctx.gaSessionId) : null;
    params = {
      transaction_id: tx,
      ...money(event),
      item_count: itemCount(ctx),
      booking_rail: rail(event),
      event_source: "server",
      session_id: sessionId ?? undefined,
      engagement_time_msec: sessionId ? 1 : undefined,
    };
  } else if (name === "close_convert_lead") {
    params = { ...money(event), event_source: "server" };
  } else {
    params = { event_source: "server" };
  }

  return {
    client_id: clientId,
    timestamp_micros: event.occurredAt.getTime() * 1000,
    non_personalized_ads: true,
    consent: { ad_user_data: "DENIED", ad_personalization: "DENIED" },
    events: [{ name, params: compact(params) }],
  };
}

/**
 * The PostHog capture body for one event, or null when it must not be sent.
 * `distinct_id` is the visitor's `outlyy_aid`, the id the browser SDK is
 * bootstrapped with, and `aid` is also set as a property (the join key of
 * record, plan section 2.5). No person profile is created from the server.
 * `uuid` is computed by the caller from our event id (UUID v5), so the same
 * row always carries the same PostHog event uuid.
 */
export function buildPosthogPayload(event: ForwardEvent, ctx: ForwardContext | null, apiKey: string, uuid: string): PosthogCapturePayload | null {
  if (skipReason("posthog", event, ctx) !== null || !ctx) return null;
  const aid = cleanAid(ctx.analyticsAid);
  const order = orderId(event);
  if (!aid || !order || !apiKey || !UUID.test(uuid)) return null;
  return {
    api_key: apiKey,
    uuid,
    event: event.name,
    distinct_id: aid,
    timestamp: event.occurredAt.toISOString(),
    properties: compact<string | number | boolean>({
      aid,
      order_id: order,
      ...money(event),
      item_count: itemCount(ctx),
      booking_rail: rail(event),
      event_source: "server",
      $lib: "outlyy-server",
      $process_person_profile: false,
    }),
  };
}
