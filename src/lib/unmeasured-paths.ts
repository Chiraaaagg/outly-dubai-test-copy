/**
 * Every path that is never measured (PRV-4, TKT-5), in one place.
 *
 * The private customer routes of the B5 contract
 * (`PRIVATE_CUSTOMER_ROUTE_PREFIXES`), plus:
 *  - `/tickets`, the B4 ticket pages;
 *  - `/reviews`, whose path holds a booking id (`/reviews/[booking]`;
 *    analytics plan, section 2.7).
 *
 * Plain data with no browser imports, so both `src/lib/analytics.ts` and the
 * head script in `src/lib/google-tag.ts` read the same list.
 */

import { PRIVATE_CUSTOMER_ROUTE_PREFIXES } from "./customer-status";

export const UNMEASURED_PATH_PREFIXES: readonly string[] = Object.freeze([...new Set([...PRIVATE_CUSTOMER_ROUTE_PREFIXES, "/tickets", "/reviews"])]);
