/**
 * PostHog in the browser (analytics plan, batch O4).
 *
 * Product analytics from the same `track()` calls that feed our own pipeline
 * and GA4, plus PostHog's own page views and click autocapture on public
 * pages. `posthog-js` is bundled from npm and loaded with a dynamic import,
 * so the library is fetched only once a project key is configured and the
 * visitor has granted measurement consent (`src/components/analytics/posthog.tsx`).
 *
 * Settings, all from the plan:
 *  - EU cloud only (`api_host` below, matched by the CSP in `src/proxy.ts`).
 *  - `disable_external_dependency_loading`: no remote script is ever loaded.
 *    Session replay, surveys, product tours, web experiments, chat, exception
 *    and performance capture and feature flags are all off.
 *  - `person_profiles: "identified_only"`: no person profile until the
 *    visitor signs in and we call `identify` with the opaque account id
 *    (owner decision D4; `src/lib/analytics-identity.ts`).
 *  - `bootstrap.distinctID` is `outlyy_aid`, and `aid` is registered on every
 *    event, which is the join key the server forwarder uses for
 *    `booking_confirmed` (`buildPosthogPayload` in
 *    `src/server/domain/analytics-forward.ts`).
 *  - Autocapture: clicks on links and buttons only, element text and
 *    attributes masked. `before_send` drops it, and PostHog's automatic page
 *    views, on sensitive storefront pages, and drops everything on unmeasured
 *    pages. URLs are scrubbed to the same allow-list as GA4.
 *  - Persistence in local storage only (no PostHog cookie).
 *
 * Every capture passes `before_send`, which re-checks measurement consent at
 * that moment, so no event is created after a withdrawal. (`before_send` runs
 * at capture time: an event captured, with consent, just before a withdrawal
 * may still be in PostHog's send queue.) After a withdrawal the instance is
 * also opted out and our own `posthogCapture` stops.
 */

import type { CaptureResult, PostHog, PostHogConfig, Properties } from "posthog-js";
import type { AnalyticsEvent, EventProps } from "./analytics";
import { toGa4Event } from "./analytics-ga4-map";
import { clearMeasurementStorage, hasConsent } from "./consent";
import { measurablePath, pathClass } from "./unmeasured-paths";
import { scrubUrl } from "./url-scrub";
import { POSTHOG_API_HOST } from "./analytics-vendors";

export { POSTHOG_API_HOST, POSTHOG_ASSETS_HOST, posthogKey } from "./analytics-vendors";

/** Events PostHog generates itself from the DOM. Public pages only. */
const AUTOMATIC_EVENTS: ReadonlySet<string> = new Set([
  "$pageview",
  "$pageleave",
  "$autocapture",
  "$rageclick",
  "$dead_click",
  "$copy_autocapture",
  "$$heatmap",
  "$web_vitals",
  "$exception",
]);

/** Events allowed on sensitive pages besides our own `track()` events: the sign-in merge of the anonymous id into the account. */
const SENSITIVE_ALLOWED: ReadonlySet<string> = new Set(["$identify"]);

/** Properties holding a full URL. Scrubbed to the GA4 allow-list (section 2.6). */
const URL_PROPS = ["$current_url", "$referrer", "$initial_current_url", "$initial_referrer", "$session_entry_url", "$session_entry_referrer", "$prev_pageview_url"];
/** Properties holding a pathname. An unmeasured path is cut back to its bare prefix. */
const PATH_PROPS = ["$pathname", "$initial_pathname", "$session_entry_pathname", "$prev_pageview_pathname"];

/** Marks our own captures, so `before_send` can tell them apart from PostHog's automatic events. */
const SOURCE_PROP = "event_source";
const SOURCE_BROWSER = "browser";

/**
 * A URL safe to hand to PostHog: query cut to the allow-list, fragment and
 * user-info dropped, and an unmeasured path (`/booking/OUT-…`) reduced to its
 * bare prefix. A relative or malformed value is dropped.
 */
export function scrubAnalyticsUrl(href: unknown): string | undefined {
  if (typeof href !== "string") return undefined;
  const clean = scrubUrl(href);
  if (!clean) return undefined;
  try {
    const url = new URL(clean);
    const path = measurablePath(url.pathname);
    return path === url.pathname ? clean : `${url.protocol}//${url.host}${path}`;
  } catch {
    return undefined;
  }
}

/**
 * A link target from an autocaptured element: a same-site path is cut to its
 * measurable form (`/booking/OUT-…` becomes `/booking`, query and fragment
 * dropped); an absolute URL goes through `scrubAnalyticsUrl`. Anything else
 * (mailto:, tel:, javascript:, malformed) is dropped. Exported for tests.
 */
export function scrubHref(href: unknown): string | undefined {
  if (typeof href !== "string") return undefined;
  if (href.startsWith("/") && !href.startsWith("//")) return measurablePath(href.split(/[?#]/)[0] ?? "");
  if (/^https?:\/\//i.test(href)) return scrubAnalyticsUrl(href);
  return undefined;
}

/** Element properties that carry a link target (autocapture). */
const HREF_PROPS = ["$elements_chain_href", "$external_click_url"];
/** `href="…"` and `attr__href="…"` inside PostHog's serialised `$elements_chain`. */
const CHAIN_HREF = /((?:attr__)?href)="((?:[^"\\]|\\.)*)"/g;

function scrubElements(out: Properties): void {
  for (const key of HREF_PROPS) {
    if (key in out) {
      const v = scrubHref(out[key]);
      if (v === undefined) delete out[key];
      else out[key] = v;
    }
  }
  if (typeof out.$elements_chain === "string") {
    out.$elements_chain = out.$elements_chain.replace(CHAIN_HREF, (_m, name: string, value: string) => `${name}="${scrubHref(value) ?? ""}"`);
  }
  if (Array.isArray(out.$elements)) {
    out.$elements = out.$elements.map((el: unknown) => {
      if (!el || typeof el !== "object") return el;
      const copy = { ...(el as Record<string, unknown>) };
      for (const k of ["attr__href", "href"]) {
        if (k in copy) {
          const v = scrubHref(copy[k]);
          if (v === undefined) delete copy[k];
          else copy[k] = v;
        }
      }
      return copy;
    });
  }
}

function scrubProps(props: Properties | undefined): Properties | undefined {
  if (!props) return props;
  const out: Properties = { ...props };
  scrubElements(out);
  for (const key of URL_PROPS) {
    if (key in out) {
      const v = scrubAnalyticsUrl(out[key]);
      if (v === undefined) delete out[key];
      else out[key] = v;
    }
  }
  for (const key of PATH_PROPS) {
    if (key in out) {
      const v = out[key];
      if (typeof v === "string") out[key] = measurablePath(v.split(/[?#]/)[0] ?? "");
      else delete out[key];
    }
  }
  return out;
}

export interface PosthogFilterContext {
  /** `location.pathname` at send time. */
  pathname: string;
  /** Measurement consent at send time. */
  consented: boolean;
}

/**
 * The `before_send` rule (pure; the configured hook passes the live
 * pathname and consent). Returns the event to send, scrubbed, or null.
 */
export function filterPosthogEvent(cr: CaptureResult | null, ctx: PosthogFilterContext): CaptureResult | null {
  if (!cr || !ctx.consented) return null;
  const cls = pathClass(ctx.pathname);
  if (cls === "unmeasured") return null;
  const ours = cr.properties?.[SOURCE_PROP] === SOURCE_BROWSER && !AUTOMATIC_EVENTS.has(cr.event);
  if (cls === "sensitive" && !ours && !SENSITIVE_ALLOWED.has(cr.event)) return null;
  return {
    ...cr,
    properties: scrubProps(cr.properties) ?? {},
    ...(cr.$set ? { $set: scrubProps(cr.$set) } : {}),
    ...(cr.$set_once ? { $set_once: scrubProps(cr.$set_once) } : {}),
  };
}

function liveBeforeSend(cr: CaptureResult | null): CaptureResult | null {
  if (typeof window === "undefined") return null;
  return filterPosthogEvent(cr, { pathname: window.location.pathname, consented: hasConsent("measurement") });
}

/**
 * The init config (pure; exported for tests). `aid` is the visitor's
 * `outlyy_aid`, which becomes the bootstrap distinct id.
 */
export function posthogConfig(aid: string | undefined): Partial<PostHogConfig> {
  return {
    api_host: POSTHOG_API_HOST,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    person_profiles: "identified_only",
    persistence: "localStorage",
    ...(aid ? { bootstrap: { distinctID: aid } } : {}),
    capture_pageview: "history_change",
    capture_pageleave: "if_capture_pageview",
    autocapture: { dom_event_allowlist: ["click"], element_allowlist: ["a", "button"] },
    mask_all_text: true,
    mask_all_element_attributes: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    before_send: liveBeforeSend,
  };
}

/**
 * Whether PostHog may be initialised on this page: a project key, measurement
 * consent, and a measured page (public or sensitive storefront; never /admin
 * or an unmeasured path).
 */
export function shouldInitPosthog(key: string | null, measurement: boolean, pathname: string | null | undefined): key is string {
  return Boolean(key) && measurement && typeof pathname === "string" && pathClass(pathname) !== "unmeasured";
}

let instance: PostHog | null = null;
let loading: Promise<PostHog | null> | null = null;
let identifiedAs: string | null = null;
let withdrawn = false;
/** An `identify` asked for before the library finished loading; applied right after init. */
let pendingIdentity: string | null = null;

/** For tests: install a stand-in instead of the real library. */
export function setPosthogForTests(fake: PostHog | null) {
  instance = fake;
  loading = null;
  identifiedAs = null;
  withdrawn = false;
  pendingIdentity = null;
}

/** The live instance, or null before consent / without a key. */
export function posthogInstance(): PostHog | null {
  return instance;
}

/**
 * Load and initialise PostHog once. Callers have checked the key, consent and
 * that the page is measured. A second call after a withdrawal opts back in.
 */
export function initPosthog(key: string, aid: string | undefined): Promise<PostHog | null> {
  if (!hasConsent("measurement")) return Promise.resolve(null);
  if (instance) {
    resumePosthog(aid);
    return Promise.resolve(instance);
  }
  if (loading) return loading;
  loading = import("posthog-js")
    .then(({ default: posthog }) => {
      if (!hasConsent("measurement")) return null;
      posthog.init(key, posthogConfig(aid));
      if (aid) posthog.register({ aid });
      instance = posthog;
      if (pendingIdentity) posthogIdentify(pendingIdentity);
      pendingIdentity = null;
      return posthog;
    })
    .catch(() => null)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/**
 * Back to capturing after a withdrawal and a new grant in the same page. The
 * withdrawal deleted `outlyy_aid`, so the visitor starts with the new one.
 * `reset()` clears PostHog's consent state, so it runs before the opt-in.
 */
function resumePosthog(aid: string | undefined) {
  if (!instance || !withdrawn) return;
  try {
    instance.set_config({ disable_persistence: false });
    instance.reset(aid ? { bootstrap: { distinctID: aid } } : undefined);
    instance.opt_in_capturing();
    if (aid) instance.register({ aid });
    withdrawn = false;
  } catch {
    /* ignore */
  }
}

/**
 * The PostHog side of `track()`: our event name, with the same allow-listed
 * parameters GA4 receives (`toGa4Event` in `src/lib/analytics-ga4-map.ts`).
 * Page views are left to PostHog's own `$pageview`; server-only names are
 * never sent from the browser. No-op until initialised.
 */
export function posthogCapture(name: AnalyticsEvent, props: EventProps, pagePath: string): void {
  if (!instance || withdrawn) return;
  try {
    const mapped = toGa4Event(name, props, { pagePath });
    if (!mapped) return;
    instance.capture(name, { ...mapped.params, [SOURCE_PROP]: SOURCE_BROWSER });
  } catch {
    /* analytics must never break a booking */
  }
}

/** Customer ids are UUIDs. Anything else (an email, a phone) is refused. */
const CUSTOMER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The opaque account id if `raw` is one, else null. */
export function cleanCustomerId(raw: unknown): string | null {
  return typeof raw === "string" && CUSTOMER_ID.test(raw) ? raw.toLowerCase() : null;
}

/** `identify` with the opaque account id only, never a person property (D4). */
export function posthogIdentify(customerId: string): void {
  const id = cleanCustomerId(customerId);
  if (!id || withdrawn) return;
  if (!instance) {
    pendingIdentity = id;
    return;
  }
  if (identifiedAs === id) return;
  try {
    // PostHog's storage may still hold an earlier account from this device (a reset asked for before the
    // library loaded is a no-op). Reset to the anonymous id first, so the new account is never merged into it.
    if (identifiedAs === null && instance.get_property("$user_state") === "identified" && instance.get_distinct_id() !== id) {
      const aid = instance.get_property("aid");
      instance.reset(typeof aid === "string" && aid ? { bootstrap: { distinctID: aid } } : undefined);
      if (typeof aid === "string" && aid) instance.register({ aid });
    }
    instance.identify(id);
    identifiedAs = id;
  } catch {
    /* ignore */
  }
}

/**
 * Sign-out: forget the account. `reset()` would give the browser a new
 * random distinct id; bootstrapping it with `outlyy_aid` instead keeps the
 * anonymous id stable, and `aid` is registered again so the join key with the
 * server forwarder survives (plan, O4).
 */
export function posthogResetIdentity(aid: string | undefined): void {
  pendingIdentity = null;
  if (!instance || withdrawn) return;
  try {
    if (identifiedAs !== null || instance.get_property("$user_state") === "identified") {
      instance.reset(aid ? { bootstrap: { distinctID: aid } } : undefined);
    }
    identifiedAs = null;
    if (aid) instance.register({ aid });
  } catch {
    /* ignore */
  }
}

/**
 * Measurement consent withdrawn: stop writing to storage, forget the identity
 * and opt out (in that order: `reset()` clears PostHog's own consent state,
 * so the opt-out comes after it). Then every `ph_*` key is deleted, the
 * opt-out record included, and `before_send` refuses anything sent afterwards
 * because it re-reads our consent cookie.
 */
export function posthogWithdraw(): void {
  pendingIdentity = null;
  if (!instance) return;
  try {
    instance.set_config({ disable_persistence: true });
    instance.reset();
    instance.opt_out_capturing();
  } catch {
    /* ignore */
  }
  identifiedAs = null;
  pendingIdentity = null;
  withdrawn = true;
  clearMeasurementStorage();
}
