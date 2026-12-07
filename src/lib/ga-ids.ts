/**
 * The visitor's GA4 `client_id` and `session_id`, for joining GA4 with orders
 * and inquiries in the warehouse (analytics plan, section 2.5).
 *
 * Order of sources:
 *   1. `gtag('get', id, 'client_id' | 'session_id')`, raced against a short
 *      timeout. Under an ad blocker gtag.js never loads and the callback never
 *      fires, so a checkout or inquiry request must never wait on it.
 *   2. The `_ga` and `_ga_<stream>` cookies (GS1 and GS2 formats).
 *   3. `null`.
 *
 * Only read with measurement consent: without it GA sets no cookies and the
 * ids would be meaningless (and the caller must not store them).
 */

import { hasConsent } from "./consent";
import { gaMeasurementId } from "./ga-config";

export interface GaIds {
  clientId: string | null;
  sessionId: string | null;
}

export const GA_IDS_TIMEOUT_MS = 300;

const NONE: GaIds = { clientId: null, sessionId: null };
const CLIENT_ID = /^\d{5,20}\.\d{5,20}$/;
const SESSION_ID = /^\d{5,20}$/;

function readCookie(cookieHeader: string, name: string): string | undefined {
  const prefix = `${name}=`;
  for (const part of cookieHeader.split(";")) {
    const p = part.trim();
    if (p.startsWith(prefix)) return p.slice(prefix.length);
  }
  return undefined;
}

/** `GA1.1.123456789.1700000000` -> `123456789.1700000000`. Exported for tests. */
export function clientIdFromGaCookie(value: string | undefined): string | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length < 4) return null;
  const id = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  return CLIENT_ID.test(id) ? id : null;
}

/**
 * Session id from a `_ga_<stream>` cookie value. GS1: `GS1.1.1700000000.3.1....`
 * (session id is the third field). GS2: `GS2.1.s1700000000$o3$g1...` (the `s`
 * segment). Exported for tests.
 */
export function sessionIdFromStreamCookie(value: string | undefined): string | null {
  if (!value) return null;
  if (value.startsWith("GS2.")) {
    const fields = value.split(".");
    const segments = (fields[2] ?? "").split("$");
    const s = segments.find((seg) => seg.startsWith("s"));
    const id = s?.slice(1);
    return id && SESSION_ID.test(id) ? id : null;
  }
  if (value.startsWith("GS1.")) {
    const id = value.split(".")[2];
    return id && SESSION_ID.test(id) ? id : null;
  }
  return null;
}

/** Both ids from a `document.cookie` string. Exported for tests. */
export function gaIdsFromCookies(cookieHeader: string, measurementId: string): GaIds {
  const stream = measurementId.replace(/^G-/i, "");
  return {
    clientId: clientIdFromGaCookie(readCookie(cookieHeader, "_ga")),
    sessionId: sessionIdFromStreamCookie(readCookie(cookieHeader, `_ga_${stream}`)),
  };
}

function gtagGet(measurementId: string, field: "client_id" | "session_id", timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const gtag = typeof window !== "undefined" ? window.gtag : undefined;
    if (typeof gtag !== "function") return resolve(null);
    let done = false;
    const finish = (v: unknown) => {
      if (done) return;
      done = true;
      resolve(typeof v === "string" || typeof v === "number" ? String(v) : null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      gtag("get", measurementId, field, (v: unknown) => {
        clearTimeout(timer);
        finish(v);
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/**
 * The GA ids for this visitor, or nulls. Resolves within `timeoutMs` whatever
 * happens; never throws.
 */
export async function getGaIds(timeoutMs: number = GA_IDS_TIMEOUT_MS): Promise<GaIds> {
  if (typeof window === "undefined" || !hasConsent("measurement")) return NONE;
  const id = gaMeasurementId();
  if (!id) return NONE;
  try {
    const [fromTagClient, fromTagSession] = await Promise.all([gtagGet(id, "client_id", timeoutMs), gtagGet(id, "session_id", timeoutMs)]);
    const fromCookies = gaIdsFromCookies(typeof document !== "undefined" ? document.cookie : "", id);
    const clientId = fromTagClient && CLIENT_ID.test(fromTagClient) ? fromTagClient : fromCookies.clientId;
    const sessionId = fromTagSession && SESSION_ID.test(fromTagSession) ? fromTagSession : fromCookies.sessionId;
    return { clientId, sessionId };
  } catch {
    return NONE;
  }
}
