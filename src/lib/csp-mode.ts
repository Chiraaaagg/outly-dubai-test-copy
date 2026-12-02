/**
 * Storefront Content-Security-Policy rollout mode (security audit M2,
 * docs/security/csp-storefront-plan.md).
 *
 * One server env var, `STOREFRONT_CSP_MODE`, read in three places that must
 * always agree: the proxy (`src/proxy.ts`, edge runtime, reads `process.env`
 * directly), the root layout (`src/app/layout.tsx`, decides static vs dynamic
 * rendering), and the typed boot environment (`src/server/lib/env.ts`). It is
 * kept here, free of `server-only` and of any browser module, so all three can
 * share one normaliser and can never disagree about what a value means.
 *
 *   - `off`     (default) — exactly today: the storefront stays static/ISR and
 *                 keeps `'self' 'unsafe-inline'` in `script-src`. The layout
 *                 must NOT read the nonce header in this mode, or every route
 *                 would turn dynamic.
 *   - `report`  — the storefront renders dynamically with a per-request nonce;
 *                 the enforcing policy is unchanged (still `'unsafe-inline'`),
 *                 and the nonce + `'strict-dynamic'` policy ships as
 *                 `Content-Security-Policy-Report-Only` so real browsers keep
 *                 working while it is validated.
 *   - `enforce` — the nonce + `'strict-dynamic'` policy is enforced and
 *                 `'unsafe-inline'` is gone from the storefront `script-src`.
 *
 * Admin (`/admin/**`, already force-dynamic with its own nonce policy) and
 * development are never affected by this flag.
 */
export const STOREFRONT_CSP_MODES = ["off", "report", "enforce"] as const;

export type StorefrontCspMode = (typeof STOREFRONT_CSP_MODES)[number];

/**
 * Normalise a raw env value to a mode. Fail safe: anything unset, empty or
 * unrecognised reads as `off`, i.e. today's behaviour — a typo can never flip
 * the storefront into a nonce policy the pages were not rendered for (the
 * white-screen case recorded in docs/backend/impl/security.md). Because the
 * proxy, the layout and `env()` all call this, they stay in lockstep.
 */
export function storefrontCspMode(raw: string | undefined): StorefrontCspMode {
  return raw === "report" || raw === "enforce" ? raw : "off";
}
