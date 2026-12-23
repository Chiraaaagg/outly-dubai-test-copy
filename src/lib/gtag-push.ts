/**
 * Pushes a gtag command through `dataLayer` directly, so it works whether or
 * not gtag.js has arrived.
 *
 * The entry must be an `arguments` object, exactly as the head snippet's
 * `gtag()` pushes it. gtag.js treats a plain array as data, not as a command,
 * and silently drops it. Until 8 Dec 2026 this helper pushed the rest-parameter
 * array, so every consent update was ignored and all visitors stayed "denied"
 * (OUTLYY GA4 received no reportable data from 28 Sep 2026). Pinned by
 * `src/components/analytics/__tests__/google-analytics.test.ts`.
 *
 * Used by the consent relay (`src/components/analytics/google-analytics.tsx`)
 * and the account-id sync (`src/lib/analytics-identity.ts`).
 */

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export const gtagPush: (...args: unknown[]) => void = function () {
  if (typeof window === "undefined") return;
  window.dataLayer = window.dataLayer ?? [];
  // `arguments`, not a rest parameter: gtag.js only runs `arguments` objects.
  (window.dataLayer as unknown[]).push(arguments);
};
