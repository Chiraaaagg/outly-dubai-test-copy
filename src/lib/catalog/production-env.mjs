/**
 * Whether sample listings must never be shown (record 121, review 123b R4).
 * APP_ENV decides when it is set (the rule of src/server/lib/env.ts,
 * `isProduction`). When it is not set, Vercel's own VERCEL_ENV decides, so a
 * production deployment that lost APP_ENV fails closed (no fixtures) instead
 * of open. Plain JavaScript so next.config.mjs can import it too.
 *
 * @param {string | undefined} appEnv
 * @param {string | undefined} vercelEnv
 * @returns {boolean}
 */
export function catalogIsProduction(appEnv, vercelEnv) {
  const app = appEnv?.trim();
  return app ? app === "production" : vercelEnv?.trim() === "production";
}
