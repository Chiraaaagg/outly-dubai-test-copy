/**
 * Account id for GA4 `user_id` and PostHog `identify` (owner decision D4,
 * analytics plan section 2.5, release O-R3).
 *
 * After a sign-in, GA4 and PostHog are told the customer's opaque account id
 * (the database UUID) so visits on different devices join up and the
 * warehouse can match them to orders and inquiries. Only that id: never an
 * email address, a name or a phone number, and no person properties.
 *
 * Rules:
 *  - Only with measurement consent, and only on a measured page.
 *  - Only while the signed-in hint (`outlyy_customer=1`) is present. When it
 *    is gone (signed out, session expired) the id is forgotten: stored copy
 *    deleted, GA4 `user_id` cleared, PostHog `reset()`.
 *  - The id is read from `GET /api/auth/me` once per page load (and again
 *    after a sign-in event), never taken on trust from storage: on a shared
 *    device the stored id may belong to the previous account, and the sign-in
 *    event can fire before this module listens. It is kept in local storage
 *    (`outlyy_uid`) so the previous account can be reset when it changes.
 *    Withdrawing consent deletes it (`clearMeasurementStorage` in
 *    `src/lib/consent.ts`).
 */

import { ensureClientContext, isUnmeasuredPath } from "./analytics";
import { ACCOUNT_ID_STORAGE_KEY, hasConsent } from "./consent";
import { gtagPush } from "./gtag-push";
import { cleanCustomerId, posthogIdentify, posthogResetIdentity } from "./posthog-client";

/** Reads the signed-in hint cookie (`src/lib/use-customer-hint.ts`). */
export function signedInHint(): boolean {
  try {
    return /(?:^|;\s*)outlyy_customer=1(?:;|$)/.test(document.cookie);
  } catch {
    return false;
  }
}

function storedId(): string | null {
  try {
    return cleanCustomerId(window.localStorage.getItem(ACCOUNT_ID_STORAGE_KEY));
  } catch {
    return null;
  }
}

function storeId(id: string | null) {
  try {
    if (id) window.localStorage.setItem(ACCOUNT_ID_STORAGE_KEY, id);
    else window.localStorage.removeItem(ACCOUNT_ID_STORAGE_KEY);
  } catch {
    /* storage disabled: the id lives for this page only */
  }
}

/** Tell both tools who this is. `id` has already passed `cleanCustomerId`. */
function apply(id: string) {
  gtagPush("set", { user_id: id });
  gtagPush("set", "user_properties", { customer_type: "account" });
  posthogIdentify(id);
}

let applied: string | null = null;
let lookup: Promise<string | null> | null = null;
/** The lookup found no account (a stale hint): not asked again on this page load unless a sign-in happens. */
let lookupFailed = false;
/** The id has been checked against the server on this page load. */
let verified = false;

/** For tests. */
export function resetIdentityForTests() {
  applied = null;
  lookup = null;
  lookupFailed = false;
  verified = false;
}

/**
 * Forget the account in GA4 and PostHog and delete the stored id. Called on
 * sign-out, when the signed-in hint disappears, and (through the consent
 * listeners) on withdrawal.
 */
export function clearAnalyticsIdentity(): void {
  if (typeof window === "undefined") return;
  storeId(null);
  if (applied !== null) {
    gtagPush("set", { user_id: null });
    gtagPush("set", "user_properties", { customer_type: null });
  }
  applied = null;
  posthogResetIdentity(hasConsent("measurement") ? ensureClientContext().anonId : undefined);
}

export type FetchAccountId = () => Promise<unknown>;

/**
 * Bring GA4 and PostHog in line with the current sign-in state.
 * `refresh` forces a new lookup (a sign-in just happened, so the stored id may
 * belong to the previous account). `fetchId` returns the signed-in customer's
 * id, or throws when there is none.
 */
export async function syncAnalyticsIdentity(fetchId: FetchAccountId, { refresh = false }: { refresh?: boolean } = {}): Promise<void> {
  if (typeof window === "undefined") return;
  if (!hasConsent("measurement") || isUnmeasuredPath(window.location.pathname)) return;
  if (!signedInHint()) {
    if (applied !== null || storedId() !== null) clearAnalyticsIdentity();
    return;
  }
  let id = refresh || !verified ? null : (applied ?? storedId());
  if (!id) {
    if (lookupFailed && !refresh) return;
    lookup ??= fetchId()
      .then((raw) => cleanCustomerId(raw))
      .catch(() => null)
      .finally(() => {
        lookup = null;
      });
    id = await lookup;
    // Consent may have been withdrawn while the request was out.
    if (!hasConsent("measurement")) return;
    lookupFailed = !id;
    if (!id) return;
    verified = true;
    // A different account than the one GA4 and PostHog last saw (this page or a stored earlier one): reset first.
    const previous = applied ?? storedId();
    if (previous !== null && previous !== id) clearAnalyticsIdentity();
    storeId(id);
  }
  if (applied === id) return;
  apply(id);
  applied = id;
}
