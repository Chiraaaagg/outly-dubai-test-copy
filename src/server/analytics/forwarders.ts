import "server-only";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";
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
import { uuidv5 } from "../lib/ids";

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
 *    conditional UPDATE (`forwarded_<x>` false to true) before the request.
 *    The claim is released only when the request certainly did not deliver:
 *    a non-2xx answer, or a connection that was never made (DNS failure,
 *    connection refused, a connect or TLS handshake that failed or stalled
 *    past the 2-second connect timeout). A failure that undici's connector
 *    itself reported is also retried at once, up to 3 attempts in all (see
 *    `postJson`): no byte of the HTTP request had been written, so a retry
 *    cannot double count. A timeout, an abort or a reset after
 *    connecting may have delivered, so the claim is kept and the outcome is
 *    logged as `analytics.forward_unknown`; that row is not retried. A crash between
 *    the claim and the request also loses that send. Both are accepted:
 *    `close_*_lead` has no dedupe key on GA4's side, so a double send would
 *    double count, and the warehouse keeps the truth either way. PostHog
 *    events carry a deterministic `uuid` (UUID v5 of our event id).
 *  - The request path hands `forward` to `defer()` (Next `after()`), so the
 *    runtime keeps the function alive for it. `retryPending` (inquiry sweep,
 *    every 5 minutes) retries released rows younger than 71 hours, inside a
 *    time budget, never-tried and longest-untried rows first.
 *  - Kill switches `ANALYTICS_FORWARD_GA4` and `ANALYTICS_FORWARD_POSTHOG`,
 *    default off. Off means nothing is claimed or sent; rows keep recording,
 *    and switching on later sends the backlog still inside the window.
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
  /** Posts the body. Never throws. */
  send(body: unknown): Promise<SendResult>;
}

/**
 * What one request did. `delivered`: a 2xx answer. `rejected`: a non-2xx
 * answer, so the destination did not take it. `not_sent`: no request left
 * this process (missing settings, DNS failure, connection refused).
 * `unknown`: the request may have reached the destination (timeout, abort,
 * a reset after connecting), so it must not be repeated.
 */
export type SendResult = "delivered" | "rejected" | "not_sent" | "unknown";

/**
 * Each attempt gives up after this long (connect, headers and body
 * together). A timed-out request is not repeated: once connected, it may
 * have landed.
 */
export const FORWARD_TIMEOUT_MS = 5_000;
/**
 * The connect phase (DNS lookup, TCP connect and TLS handshake) of one
 * attempt gives up after this long, well before `FORWARD_TIMEOUT_MS`, so a
 * stalled connection fails as "not connected" (and is retried) instead of
 * being caught by the request timeout as an unknown outcome.
 */
export const FORWARD_CONNECT_TIMEOUT_MS = 2_000;
/** Attempts per send, the first included. Only a failure inside the connect phase leads to another attempt. */
export const FORWARD_CONNECT_ATTEMPTS = 3;
/** Pause before attempt n + 1 is n times this. */
export const FORWARD_CONNECT_BACKOFF_MS = 250;
/**
 * The longest one send can take: every attempt but the last fails at the
 * connect timeout, then the last one runs to the request timeout.
 */
export const FORWARD_SEND_MAX_MS =
  (FORWARD_CONNECT_ATTEMPTS - 1) * FORWARD_CONNECT_TIMEOUT_MS +
  (FORWARD_CONNECT_BACKOFF_MS * FORWARD_CONNECT_ATTEMPTS * (FORWARD_CONNECT_ATTEMPTS - 1)) / 2 +
  FORWARD_TIMEOUT_MS;
/** Rows read per destination per sweep run. */
export const FORWARD_RETRY_LIMIT = 20;
/**
 * The sweep stops claiming rows once this much time is spent, so one run
 * (budget plus one send at its longest, `FORWARD_SEND_MAX_MS`) stays well
 * inside the sweep route's `maxDuration` of 60 seconds and the work before it.
 */
export const FORWARD_RETRY_BUDGET_MS = 15_000;

const GA4_COLLECT_URL = "https://www.google-analytics.com/mp/collect";
export const POSTHOG_DEFAULT_HOST = "https://eu.i.posthog.com";
/** PostHog EU cloud hosts only (analytics plan section 3): data stays in the EU. */
const POSTHOG_ALLOWED_HOSTS: ReadonlySet<string> = new Set(["eu.i.posthog.com", "eu.posthog.com"]);
/** Namespace for PostHog event uuids (UUID v5 of our event id). Fixed: changing it breaks dedupe of repeats. */
const POSTHOG_UUID_NAMESPACE = "ced15b42-b430-45f3-b966-70ccfd359340";

/**
 * Error codes that mean no connection was made. Used only to decide "not
 * sent": the claim is released and the sweep tries the row later. They never
 * trigger an immediate retry; only an error the connector itself reported
 * does (`failedInConnectPhase`).
 */
const NOT_CONNECTED_CODES: ReadonlySet<string> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

const timing = {
  timeoutMs: FORWARD_TIMEOUT_MS,
  connectTimeoutMs: FORWARD_CONNECT_TIMEOUT_MS,
  backoffMs: FORWARD_CONNECT_BACKOFF_MS,
};

/**
 * Every error the connector reported. The connector (undici's own, wrapped
 * below) runs DNS, TCP and TLS, and hands over the socket only when they
 * have all succeeded; undici writes the request only after that. So an error
 * the connector reported is a request that never left this process, whatever
 * its code (a reset during the TLS handshake included), and is safe to retry.
 * An error on a socket that was already handed over never passes through
 * here.
 */
const connectPhaseErrors = new WeakSet<object>();

let agent: Agent | null = null;

/**
 * One keep-alive HTTP agent for both destinations: undici's connector with
 * the connect timeout, wrapped to remember its errors, and header and body
 * timeouts equal to the request timeout. HTTP/1.1 only (`allowH2: false`,
 * on the connector and the agent): undici 8 would otherwise negotiate
 * HTTP/2, whose stream handling the transport tests do not cover.
 *
 * No replay happens below `postJson`: undici's HTTP/1.1 client never retries
 * a non-idempotent request (POST) on its own, and fetch hands it the body as
 * a stream that cannot be replayed. The only retry is the one in `postJson`,
 * and only for an error the connector reported.
 */
function forwardAgent(): Agent {
  if (agent) return agent;
  const connectBase = buildConnector({ timeout: timing.connectTimeoutMs, allowH2: false });
  const connect: buildConnector.connector = (options, callback) =>
    connectBase(options, (...args) => {
      const [error] = args;
      if (error && typeof error === "object") connectPhaseErrors.add(error);
      callback(...args);
    });
  agent = new Agent({ connect, allowH2: false, headersTimeout: timing.timeoutMs, bodyTimeout: timing.timeoutMs });
  return agent;
}

function resetAgent() {
  const old = agent;
  agent = null;
  void old?.close().catch(() => {});
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `https://<host>/i/v0/e/` for an EU PostHog host. Any other setting (another
 * region, a proxy, http, junk) falls back to the EU host with a warning, so a
 * wrong setting can never send events outside the EU.
 */
export function posthogCaptureUrl(host: string | undefined): string {
  let base = POSTHOG_DEFAULT_HOST;
  if (host) {
    let ok = false;
    try {
      const u = new URL(host);
      ok = u.protocol === "https:" && !u.username && !u.password && !u.port && POSTHOG_ALLOWED_HOSTS.has(u.hostname);
      if (ok) base = u.origin;
    } catch {
      /* not a URL */
    }
    if (!ok) log.warn("analytics.posthog_host_refused", { fallback: POSTHOG_DEFAULT_HOST });
  }
  return `${base}/i/v0/e/`;
}

/** The PostHog event uuid for one of our rows: the same row always gets the same uuid. */
export function posthogEventUuid(eventId: string): string {
  return uuidv5(eventId, POSTHOG_UUID_NAMESPACE);
}

function codeOf(e: unknown): string | undefined {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * The network error code behind a failed `fetch`: the cause's code, else the
 * error's own. A cause that is an `AggregateError` (Node tries each address
 * of a host in turn) counts as not connected only when every attempt failed
 * with a not-connected code; then the first such code is returned.
 */
function errorCode(error: unknown): string | undefined {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const attempts = (cause as { errors?: unknown } | null)?.errors;
  if (Array.isArray(attempts) && attempts.length) {
    const codes = attempts.map(codeOf);
    if (codes.every((c) => c !== undefined && NOT_CONNECTED_CODES.has(c))) return codes[0];
    // Some attempt may have connected: report a code that is not on the not-connected list.
    return codes.find((c) => c !== undefined && !NOT_CONNECTED_CODES.has(c)) ?? "MIXED_ATTEMPTS";
  }
  return codeOf(cause) ?? codeOf(error);
}

/** Whether the error, or its cause, was reported by the connector (see `connectPhaseErrors`). */
function failedInConnectPhase(error: unknown): boolean {
  for (const e of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (e && typeof e === "object" && connectPhaseErrors.has(e)) return true;
  }
  return false;
}

/**
 * Posts JSON and classifies the outcome. Never throws; never logs the URL (it
 * may hold a secret).
 *
 * Retries, at most `FORWARD_CONNECT_ATTEMPTS` attempts in all, only when
 * the connector reported the error (DNS, TCP connect or TLS handshake
 * failed, or the 2-second connect timeout fired): no byte of the request was
 * written. An error that merely carries a not-connected code
 * (`NOT_CONNECTED_CODES`) without passing through the connector is not
 * retried here; it still counts as not sent, so the claim is released for
 * the sweep. Anything after the connection was handed over (a reset, a header or body
 * timeout, the request timeout, any answer at all) ends the send at once, so
 * an event the destination may have accepted is never sent twice.
 */
async function postJson(forwarder: ForwarderName, url: string, body: unknown): Promise<SendResult> {
  const payload = JSON.stringify(body);
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await undiciFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        signal: AbortSignal.timeout(timing.timeoutMs),
        dispatcher: forwardAgent(),
      });
      // Free the connection; the answer's body is not needed and its failure changes nothing.
      await res.body?.cancel().catch(() => {});
      if (res.status >= 200 && res.status < 300) return "delivered";
      log.warn("analytics.forward_rejected", { forwarder, status: res.status });
      return "rejected";
    } catch (error) {
      const code = errorCode(error);
      const name = error instanceof Error ? error.name : "unknown";
      const connectPhase = failedInConnectPhase(error);
      const notConnected = connectPhase || (code !== undefined && NOT_CONNECTED_CODES.has(code));
      if (!notConnected) {
        log.warn("analytics.forward_unknown", { forwarder, error: name, code: code ?? null });
        return "unknown";
      }
      if (!connectPhase || attempt >= FORWARD_CONNECT_ATTEMPTS) {
        log.warn("analytics.forward_not_sent", { forwarder, code: code ?? name, attempts: attempt });
        return "not_sent";
      }
      log.info("analytics.forward_connect_retry", { forwarder, code: code ?? name, attempt });
      await sleep(timing.backoffMs * attempt);
    }
  }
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
    return "not_sent" as const;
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
  payload: (event, ctx) => buildPosthogPayload(event, ctx, env().NEXT_PUBLIC_POSTHOG_KEY ?? "", posthogEventUuid(event.eventId)),
  async send(body) {
    return postJson("posthog", posthogCaptureUrl(env().NEXT_PUBLIC_POSTHOG_HOST), body);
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
    if (!id || !secret) return "not_sent";
    const url = `${GA4_COLLECT_URL}?measurement_id=${encodeURIComponent(id)}&api_secret=${encodeURIComponent(secret)}`;
    return postJson("ga4", url, body);
  },
};

const ALL: Forwarder[] = [metaCapi, posthog, ga4];

/**
 * `sent`: delivered. `failed`: certainly not delivered, claim released (the
 * sweep retries). `unknown`: may have been delivered, claim kept (never
 * retried). `skipped`: not for this destination. `claimed_elsewhere`:
 * another caller holds the row.
 */
export type DeliveryOutcome = "sent" | "failed" | "unknown" | "skipped" | "claimed_elsewhere";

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
 * One row to one destination: gate, build, claim, send, and release the
 * claim only when the send certainly did not deliver. Never throws.
 */
async function deliver(f: Forwarder, event: ForwardEvent): Promise<DeliveryOutcome> {
  const column = f.column;
  if (!column || !f.implemented || !FORWARD_EVENTS[f.name].has(event.name)) return "skipped";
  if (event.environment !== "production" || event.source !== "server") return "skipped";
  let body: unknown;
  try {
    const ctx = await analyticsForwardRepo.context(event);
    if (skipReason(f.name, event, ctx) !== null) return "skipped";
    body = f.payload(event, ctx);
    if (!body) return "skipped";
    if (!(await analyticsForwardRepo.claim(event.eventId, column))) return "claimed_elsewhere";
  } catch (error) {
    // Nothing was claimed (or the claim's outcome is unknown and the row stays as the database has it).
    log.warn("analytics.forwarder_error", { forwarder: f.name, name: event.name, error: error instanceof Error ? error.name : "unknown" });
    return "failed";
  }
  let result: SendResult;
  try {
    result = await f.send(body);
  } catch {
    // send() never throws; if it ever does, the request may have gone out.
    result = "unknown";
  }
  if (result === "delivered") return "sent";
  // Keep the claim: the request may have landed, and a repeat would double count.
  if (result === "unknown") return "unknown";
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
   * names it, all destinations at once: each keeps its own claim and its own
   * at-most-once outcome, so one slow destination never delays the other and
   * a call takes at most one send (`FORWARD_SEND_MAX_MS`). Never throws; the
   * request path runs it through `defer()` after the response.
   * Non-production events and processes never forward (§11.8).
   */
  async forward(event: ForwardableEvent): Promise<void> {
    if (event.environment !== "production" || event.source !== "server") return;
    if (!productionProcess()) return;
    const e = toForwardEvent(event);
    const targets = ALL.filter((f) => f.enabled() && FORWARD_EVENTS[f.name].has(e.name));
    await Promise.all(targets.map((f) => deliver(f, e)));
  },

  /**
   * Retries released rows, younger than 71 hours (inside GA4's 72-hour
   * Measurement Protocol limit). Called by the inquiry sweep. Each row is
   * claimed first, so a send still in flight from the request path is never
   * repeated. Stops claiming once `budgetMs` is spent (measured with
   * `clock`), so a slow destination cannot push the sweep past its
   * `maxDuration`; what is left waits for the next run. Each enabled
   * destination gets an equal share of the budget, plus whatever the ones
   * before it left unused, so one slow destination cannot starve the other.
   * Never throws.
   */
  async retryPending(
    now: Date = new Date(),
    opts: { limit?: number; budgetMs?: number; clock?: () => number } = {},
  ): Promise<{ sent: number; failed: number; unknown: number; deferred: number }> {
    const summary = { sent: 0, failed: 0, unknown: 0, deferred: 0 };
    if (!productionProcess()) return summary;
    const clock = opts.clock ?? Date.now;
    const budget = opts.budgetMs ?? FORWARD_RETRY_BUDGET_MS;
    const start = clock();
    const since = new Date(now.getTime() - FORWARD_MAX_AGE_MS);
    const active = ALL.filter((f) => f.column && f.enabled());
    for (const [k, f] of active.entries()) {
      if (!f.column) continue;
      const deadline = start + (budget * (k + 1)) / active.length;
      if (clock() >= deadline) continue;
      let rows: ForwardEvent[];
      try {
        rows = await analyticsForwardRepo.pending(f.column, [...FORWARD_EVENTS[f.name]], since, "production", opts.limit ?? FORWARD_RETRY_LIMIT);
      } catch {
        log.warn("analytics.forward_retry_read_failed", { forwarder: f.name });
        continue;
      }
      for (const [i, row] of rows.entries()) {
        if (clock() >= deadline) {
          summary.deferred += rows.length - i;
          break;
        }
        const outcome = await deliver(f, row);
        if (outcome === "sent") summary.sent++;
        else if (outcome === "failed") summary.failed++;
        else if (outcome === "unknown") summary.unknown++;
      }
    }
    if (summary.deferred) log.info("analytics.forward_retry_budget_spent", { deferred: summary.deferred });
    return summary;
  },

  list: () => ALL.map((f) => ({ name: f.name, enabled: f.enabled(), implemented: f.implemented })),
};

/** Test seam: the adapters, so a unit test can build payloads with the real wiring. */
export const __forwardersForTest = {
  ALL,
  deliver,
  toForwardEvent,
  postJson,
  /** Marks an error as reported by the connector, as the real agent does, so stubbed fetch errors can exercise the retry. */
  markConnectPhase<E extends object>(error: E): E {
    connectPhaseErrors.add(error);
    return error;
  },
  /** Shortens the request timeout so a hung request can be tested in milliseconds. */
  setTimeoutMs(ms: number = FORWARD_TIMEOUT_MS) {
    timing.timeoutMs = ms;
    resetAgent();
  },
  /** Shortens the connect timeout and the pause between attempts; no argument restores the defaults. */
  setConnectTiming(connectTimeoutMs: number = FORWARD_CONNECT_TIMEOUT_MS, backoffMs: number = FORWARD_CONNECT_BACKOFF_MS) {
    timing.connectTimeoutMs = connectTimeoutMs;
    timing.backoffMs = backoffMs;
    resetAgent();
  },
};
