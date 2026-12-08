import "server-only";
import type { NextRequest } from "next/server";
import { CONSENT_COOKIE, hasMeasurementConsent } from "@/lib/consent";
import { gaMeasurementId } from "@/lib/ga-config";
import { clientIdFromGaCookie, sessionIdFromStreamCookie } from "@/lib/ga-ids";
import { cleanAid, cleanGaClientId, cleanGaSessionId, type AnalyticsSnapshot } from "../domain/analytics-forward";

export type { AnalyticsSnapshot };

export const NO_ANALYTICS: AnalyticsSnapshot = Object.freeze({ analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });

export interface AnalyticsBodyIds {
  gaClientId?: string | null;
  gaSessionId?: string | null;
  anonId?: string | null;
}

type CookieReader = Pick<NextRequest, "cookies">;

/**
 * The analytics join keys and consent snapshot stored on an order or inquiry
 * (analytics plan section 2.5, batch O2 items a and b).
 *
 * Consent is read from the request's own `outlyy_consent` cookie at that
 * moment, never from the body. Without measurement consent nothing is stored
 * but `analyticsConsent: false`. With it:
 *  - GA ids: the values the browser read with `getGaIds()` (sent in the body),
 *    else the `_ga` / `_ga_<stream>` cookies of the request, else null;
 *  - `analyticsAid`: the `outlyy_aid` cookie, else the body's `anonId`.
 * Every value is shape-checked; anything else is null.
 */
export function analyticsSnapshotFromRequest(req: CookieReader, body: AnalyticsBodyIds = {}): AnalyticsSnapshot {
  try {
    if (!hasMeasurementConsent(req.cookies.get(CONSENT_COOKIE)?.value)) return { ...NO_ANALYTICS };
    const measurementId = gaMeasurementId();
    const stream = measurementId ? measurementId.replace(/^G-/i, "") : null;
    const gaClientId = cleanGaClientId(body.gaClientId) ?? clientIdFromGaCookie(req.cookies.get("_ga")?.value);
    const gaSessionId = cleanGaSessionId(body.gaSessionId) ?? (stream ? sessionIdFromStreamCookie(req.cookies.get(`_ga_${stream}`)?.value) : null);
    const analyticsAid = cleanAid(req.cookies.get("outlyy_aid")?.value) ?? cleanAid(body.anonId);
    return { analyticsConsent: true, gaClientId, gaSessionId, analyticsAid };
  } catch {
    return { ...NO_ANALYTICS };
  }
}
