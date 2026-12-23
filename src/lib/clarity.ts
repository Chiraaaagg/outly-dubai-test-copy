/**
 * Microsoft Clarity (analytics plan, batch O3).
 *
 * Session recordings and heatmaps for the public storefront only. The tag is
 * never part of the server HTML: `src/components/analytics/clarity.tsx` calls
 * `startClarity()` after the visitor has granted measurement consent, and
 * only on a public storefront path (`pathClass()` in
 * `src/lib/unmeasured-paths.ts`). Checkout, account, inquiry tracking and
 * confirmation pages, the admin console and every unmeasured path never load
 * it; a client-side move onto one of them stops the recording.
 *
 * Consent API v2 is queued before the tag loads, so the first thing Clarity
 * reads is "analytics granted, advertising denied". With advertising denied
 * Clarity does not set Microsoft's advertising cookie (`MUID`, from
 * `c.bing.com`), and `c.bing.com` is deliberately absent from the CSP.
 *
 * Withdrawal (`withdrawClarity`) tells Clarity both signals are denied, stops
 * it, removes the tag and deletes `_clck` and `_clsk` (the consent store
 * deletes them too: `src/lib/consent.ts`).
 *
 * No project id configured (`NEXT_PUBLIC_CLARITY_ID` unset) means no tag at
 * all, and the proxy leaves the Clarity origins out of the CSP.
 */

import { CLARITY_COOKIES } from "./consent";
import { pathClass } from "./unmeasured-paths";

type ClarityFn = ((...args: unknown[]) => void) & { q?: unknown[] };

declare global {
  interface Window {
    clarity?: ClarityFn;
  }
}

export { clarityProjectId } from "./analytics-vendors";

/**
 * Whether Clarity may run right now: a project id, measurement consent, and a
 * public storefront page. Checkout, account, inquiry tracking and
 * confirmation, /admin and every unmeasured path are excluded.
 */
export function shouldRunClarity(projectId: string | null, measurement: boolean, pathname: string | null | undefined): projectId is string {
  return Boolean(projectId) && measurement && typeof pathname === "string" && pathClass(pathname) === "public";
}

/** The tag URL for one project. */
export function clarityTagSrc(projectId: string): string {
  return `https://www.clarity.ms/tag/${encodeURIComponent(projectId)}`;
}

/** Consent API v2 signals: analytics as the visitor chose, advertising always denied. */
export function clarityConsentSignals(analytics: boolean) {
  return { ad_Storage: "denied", analytics_Storage: analytics ? "granted" : "denied" } as const;
}

type State = "idle" | "running" | "stopped" | "withdrawn";
let state: State = "idle";

/** For tests. */
export function clarityState(): State {
  return state;
}

/** For tests. */
export function resetClarityForTests() {
  state = "idle";
}

/**
 * Queue-style stub exactly like Clarity's own snippet: calls made before the
 * tag arrives are kept in `clarity.q` and replayed by it. The entries must be
 * `arguments` objects, as in Microsoft's snippet.
 */
function ensureQueue(): ClarityFn {
  if (typeof window.clarity !== "function") {
    const fn: ClarityFn = function () {
      (fn.q = fn.q || []).push(arguments);
    };
    window.clarity = fn;
  }
  return window.clarity as ClarityFn;
}

/**
 * Load Clarity, or resume it after a stop. Callers have already checked
 * consent and the path class. Never throws.
 */
export function startClarity(projectId: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  try {
    const clarity = ensureQueue();
    clarity("consentv2", clarityConsentSignals(true));
    if (state === "idle") {
      const script = document.createElement("script");
      script.async = true;
      script.src = clarityTagSrc(projectId);
      script.setAttribute("data-outlyy-clarity", "");
      (document.head ?? document.body)?.appendChild(script);
    } else if (state !== "running") {
      clarity("start");
    }
    state = "running";
  } catch {
    /* analytics must never break a page */
  }
}

/** Stop recording while the visitor is on a page Clarity must not see. Consent is unchanged. */
export function stopClarity(): void {
  if (typeof window === "undefined" || state !== "running") return;
  try {
    window.clarity?.("stop");
  } catch {
    /* ignore */
  }
  state = "stopped";
}

/**
 * Measurement consent withdrawn: deny both signals, stop, remove the tag and
 * delete Clarity's cookies. A later grant in the same page resumes it through
 * `startClarity`.
 */
export function withdrawClarity(): void {
  if (typeof window === "undefined") return;
  try {
    if (typeof window.clarity === "function") {
      window.clarity("consentv2", clarityConsentSignals(false));
      window.clarity("consent", false);
      window.clarity("stop");
    }
    for (const el of Array.from(document.querySelectorAll("script[data-outlyy-clarity]"))) el.remove();
  } catch {
    /* ignore */
  }
  deleteClarityCookies();
  if (state !== "idle") state = "withdrawn";
}

/** Expire `_clck` and `_clsk` on this host and its parent domain. */
export function deleteClarityCookies(): void {
  if (typeof document === "undefined") return;
  const host = typeof location !== "undefined" ? location.hostname : "";
  const parent = host.split(".").slice(-2).join(".");
  const domains = [undefined, host, `.${host}`, parent ? `.${parent}` : undefined];
  for (const name of CLARITY_COOKIES) {
    for (const domain of domains) {
      try {
        document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${domain ? `; Domain=${domain}` : ""}`;
      } catch {
        /* ignore */
      }
    }
  }
}
