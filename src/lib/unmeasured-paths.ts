/**
 * Every path that is never measured (PRV-4, TKT-5), in one place.
 *
 * The private customer routes of the B5 contract
 * (`PRIVATE_CUSTOMER_ROUTE_PREFIXES`, the payment link's `/pay` and
 * `/api/pay` included), plus:
 *  - `/tickets`, the B4 ticket pages;
 *  - `/reviews`, whose path holds a booking id (`/reviews/[booking]`;
 *    analytics plan, section 2.7).
 *
 * Plain data with no browser imports, so both `src/lib/analytics.ts` and the
 * head script in `src/lib/google-tag.ts` read the same list.
 */

import { PRIVATE_CUSTOMER_ROUTE_PREFIXES } from "./customer-status";

export const UNMEASURED_PATH_PREFIXES: readonly string[] = Object.freeze([...new Set([...PRIVATE_CUSTOMER_ROUTE_PREFIXES, "/tickets", "/reviews"])]);

/**
 * Sensitive storefront paths (analytics plan, section 2.7): pages that show
 * or collect a customer's own details. GA4 runs here as it does today;
 * Microsoft Clarity never loads, and PostHog sends only explicit `track()`
 * events (no autocapture, heatmaps or automatic page views).
 */
export const SENSITIVE_STOREFRONT_PREFIXES: readonly string[] = Object.freeze(["/account", "/checkout", "/inquiry/track", "/inquiry/confirmation"]);

export type PathClass = "unmeasured" | "sensitive" | "public";

const matchesSegment = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/**
 * The measurement class of a pathname (analytics plan, section 2.7).
 * `/admin` (prefix, as for the Google tag) and every unmeasured path are
 * `unmeasured`; the sensitive storefront list is `sensitive`; the rest is
 * `public`. Segment match: `/t` is unmeasured, `/tours` is public.
 */
export function pathClass(pathname: string): PathClass {
  if (pathname.startsWith("/admin")) return "unmeasured";
  if (UNMEASURED_PATH_PREFIXES.some((p) => matchesSegment(pathname, p))) return "unmeasured";
  if (SENSITIVE_STOREFRONT_PREFIXES.some((p) => matchesSegment(pathname, p))) return "sensitive";
  return "public";
}

/** The bare prefix of an unmeasured path (`/booking` for `/booking/OUT-1`), or the path itself when it is measured. */
export function measurablePath(pathname: string): string {
  if (pathname.startsWith("/admin")) return "/admin";
  return UNMEASURED_PATH_PREFIXES.find((p) => matchesSegment(pathname, p)) ?? pathname;
}
