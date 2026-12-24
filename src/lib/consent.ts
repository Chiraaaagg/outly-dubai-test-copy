/**
 * Cookie consent — the gate in front of every non-essential cookie.
 *
 * Until a visitor makes a choice, `outlyy_aid`, `outlyy_sid` and `outlyy_attr`
 * are not written and no analytics event is sent. That is what PECR and the
 * GDPR require for measurement and advertising cookies, and it is the
 * behaviour UAE PDPL and India's DPDP notice-and-consent rules expect too.
 * Before this existed, all three were set on the first paint of the first
 * page, which is the thing a cookie banner is supposed to prevent.
 *
 * The choice itself lives in a first-party cookie. Recording a consent
 * decision is a strictly necessary purpose, so that one cookie needs no
 * consent of its own.
 *
 * Categories:
 *   necessary    always on — session, security, cart, and this record
 *   measurement  our own first-party analytics ids (outlyy_aid, outlyy_sid),
 *                Google Analytics, Microsoft Clarity (_clck, _clsk) and
 *                PostHog (ph_* browser storage), plus the signed-in account
 *                id handed to GA4 and PostHog (outlyy_uid)
 *   marketing    attribution incl. ad click ids (outlyy_attr: gclid, fbclid)
 *                and any advertising pixel added later
 *
 * Bump `CONSENT_VERSION` whenever the categories or the cookies inside them
 * change: an old record stops counting and the banner asks again.
 *
 * Version history:
 *   1  own ids and Google Analytics (until analytics plan release O-R3)
 *   2  adds Microsoft Clarity, PostHog and the account id (O-R3). A version 1
 *      record reads as "no decision": the banner shows and everything stays
 *      denied until the visitor chooses again.
 */

export const CONSENT_COOKIE = "outlyy_consent";
export const CONSENT_VERSION = 2;
const CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60; // 6 months, then ask again
export const CONSENT_CHANGED_EVENT = "outlyy:consent";

export type ConsentCategory = "measurement" | "marketing";

export interface ConsentChoice {
  v: number;
  measurement: boolean;
  marketing: boolean;
  /** ISO timestamp of the decision — evidence that consent was given, and when. */
  at: string;
}

export const CONSENT_ALL: Omit<ConsentChoice, "v" | "at"> = { measurement: true, marketing: true };
export const CONSENT_NONE: Omit<ConsentChoice, "v" | "at"> = { measurement: false, marketing: false };

function read(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  try {
    const prefix = `${name}=`;
    for (const part of document.cookie.split(";")) {
      const p = part.trim();
      if (p.startsWith(prefix)) return decodeURIComponent(p.slice(prefix.length));
    }
  } catch {
    /* cookies disabled */
  }
  return undefined;
}

/** The stored decision, or `null` when the visitor has not chosen yet. */
export function getConsent(): ConsentChoice | null {
  const raw = read(CONSENT_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ConsentChoice>;
    if (parsed.v !== CONSENT_VERSION) return null;
    return {
      v: CONSENT_VERSION,
      measurement: parsed.measurement === true,
      marketing: parsed.marketing === true,
      at: typeof parsed.at === "string" ? parsed.at : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Measurement consent from a raw `outlyy_consent` cookie value, for server
 * code that reads the request cookie (no `document`). Same rules as
 * `getConsent`: a missing, malformed or older-version record is a "no".
 */
export function hasMeasurementConsent(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    let text = raw;
    try {
      text = decodeURIComponent(raw);
    } catch {
      /* already decoded */
    }
    const parsed = JSON.parse(text) as Partial<ConsentChoice>;
    return parsed.v === CONSENT_VERSION && parsed.measurement === true;
  } catch {
    return false;
  }
}

/** True only for an explicit grant — an undecided visitor is a "no". */
export function hasConsent(category: ConsentCategory): boolean {
  const c = getConsent();
  return c ? c[category] : false;
}

export function setConsent(choice: Omit<ConsentChoice, "v" | "at">): ConsentChoice {
  const record: ConsentChoice = { v: CONSENT_VERSION, ...choice, at: new Date().toISOString() };
  if (typeof document !== "undefined") {
    try {
      const secure = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${CONSENT_COOKIE}=${encodeURIComponent(JSON.stringify(record))}; Path=/; Max-Age=${CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
    } catch {
      /* cookies disabled — the banner will simply ask again */
    }
    // Withdrawal has to take effect immediately, not on the next page load.
    if (!record.measurement || !record.marketing) clearRejected(record);
    window.dispatchEvent(new CustomEvent(CONSENT_CHANGED_EVENT, { detail: record }));
  }
  return record;
}

/** Cookies Microsoft Clarity writes on our domain (analytics plan, batch O3). */
export const CLARITY_COOKIES: readonly string[] = ["_clck", "_clsk"];

/**
 * Name prefixes of the cookies and browser-storage keys PostHog writes
 * (`ph_<project key>_posthog`, `ph_<project key>_window_id`, the opt-out
 * record `__ph_opt_in_out_<project key>`, and similar).
 */
export const POSTHOG_STORAGE_PREFIXES: readonly string[] = ["ph_", "__ph_"];

/** Local storage key holding the signed-in account id for GA4 `user_id` and PostHog `identify` (src/lib/analytics-identity.ts). */
export const ACCOUNT_ID_STORAGE_KEY = "outlyy_uid";

/** Whether a cookie or storage key belongs to the measurement category's third-party tools. */
export function isMeasurementToolKey(key: string): boolean {
  return CLARITY_COOKIES.includes(key) || POSTHOG_STORAGE_PREFIXES.some((p) => key.startsWith(p)) || key === ACCOUNT_ID_STORAGE_KEY;
}

/**
 * Delete the cookies a category covers, for a visitor who has just said no.
 *
 * Google Analytics' `_ga` cookies are included because they are first-party
 * on our own domain, so we can and must remove them: telling GA that consent
 * is denied stops it writing *new* identifiers, but the one already on the
 * device would otherwise sit there for two years. `_ga_<id>` is named per
 * measurement id, so it is matched by prefix rather than listed. Clarity's
 * `_clck` / `_clsk` and PostHog's `ph_*` cookies and storage keys go with
 * measurement too, as does the stored account id. The tools themselves are
 * stopped by their loaders (`src/components/analytics/clarity.tsx`,
 * `src/lib/posthog-client.ts`), which listen for the same change.
 *
 * A cookie set with an explicit domain (Google uses the registrable domain)
 * cannot always be cleared without naming that domain, so each one is
 * expired against both the current host and its parent.
 */
function clearRejected(record: ConsentChoice) {
  const doomed: string[] = [];
  if (!record.measurement) {
    doomed.push("outlyy_aid", "outlyy_sid", "outlyy_auth_evt", ...CLARITY_COOKIES);
    for (const name of document.cookie.split(";")) {
      const key = name.split("=")[0]?.trim();
      if (key && (key.startsWith("_ga") || isMeasurementToolKey(key))) doomed.push(key);
    }
    clearMeasurementStorage();
  }
  if (!record.marketing) doomed.push("outlyy_attr");

  const host = typeof location !== "undefined" ? location.hostname : "";
  const parent = host.split(".").slice(-2).join(".");
  const domains = [undefined, host, `.${host}`, parent ? `.${parent}` : undefined];

  for (const name of new Set(doomed)) {
    for (const domain of domains) {
      try {
        document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${domain ? `; Domain=${domain}` : ""}`;
      } catch {
        /* nothing more we can do */
      }
    }
  }
}

/** Remove PostHog's local and session storage keys and the stored account id. */
export function clearMeasurementStorage() {
  if (typeof window === "undefined") return;
  for (const area of ["localStorage", "sessionStorage"] as const) {
    try {
      const store = window[area];
      if (!store) continue;
      const keys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && isMeasurementToolKey(key)) keys.push(key);
      }
      for (const key of keys) store.removeItem(key);
    } catch {
      /* storage disabled */
    }
  }
}

/** Subscribe to changes (banner → analytics, footer link → banner). Returns an unsubscribe. */
export function onConsentChange(fn: (c: ConsentChoice) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => fn((e as CustomEvent<ConsentChoice>).detail);
  window.addEventListener(CONSENT_CHANGED_EVENT, handler);
  return () => window.removeEventListener(CONSENT_CHANGED_EVENT, handler);
}

/** Reopen the banner from anywhere (the footer's "Cookie settings" link). */
export const CONSENT_REOPEN_EVENT = "outlyy:consent-reopen";
export function openConsentSettings() {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CONSENT_REOPEN_EVENT));
}
