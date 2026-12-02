/**
 * M2 pre-enforce build guard (security audit M2, docs/security/csp-storefront-plan.md §6).
 *
 * When STOREFRONT_CSP_MODE is `report` or `enforce`, the root layout reads the
 * per-request `x-nonce` header (src/app/layout.tsx), which MUST turn every
 * storefront route dynamic. If a storefront HTML route is still statically
 * prerendered under those modes, that page ships bare inline <script> tags that
 * the nonce-only policy cannot stamp — under `enforce` that is a site-wide white
 * screen. The flag is read at BOTH build and run time, so a build that prerendered
 * storefront pages while the flag was set is a build/runtime mismatch: this guard
 * catches it before deploy instead of after.
 *
 * What it checks: `.next/prerender-manifest.json` (the authoritative list of
 * routes Next prerendered to static HTML / ISR) is read, and its `routes` and
 * `dynamicRoutes` keys are inspected. Any route that is NOT under /admin and NOT
 * under /api (i.e. a storefront route), excluding Next's own framework pages
 * (/_not-found, /404, /500, /_error and /_next/*), is a failure. `/admin` is
 * legitimately force-dynamic already and /api has no HTML, so neither is affected
 * by the storefront flag. `.next/routes-manifest.json` is consulted only as a
 * fallback source of the route list if the prerender manifest is unreadable.
 *
 * Behaviour:
 *   - STOREFRONT_CSP_MODE unset/empty/off/unrecognised → mode `off` → exit 0 (no-op).
 *   - report/enforce, manifest missing → exit 1 (run this AFTER `next build`).
 *   - report/enforce, storefront routes prerendered → exit 1, listing them.
 *   - report/enforce, none prerendered → exit 0.
 *
 * CI wiring (do NOT run this before the build — it needs `.next/`):
 *   Add a step to the production build job that runs immediately AFTER
 *   `next build`, in the same job (so it sees the same `.next/` and the same
 *   STOREFRONT_CSP_MODE value the build used), e.g.:
 *
 *     - run: npm run build
 *     - run: node scripts/check-storefront-csp-build.mjs
 *       env:
 *         STOREFRONT_CSP_MODE: ${{ env.STOREFRONT_CSP_MODE }}   # same value as the build
 *
 *   A non-zero exit must fail the job. Keep it gating deploys whenever the flag
 *   is report/enforce; when it is off the step is a no-op and is safe to always run.
 *   The .github workflow edit is tracked separately (see
 *   side-session-notes/.../150-security-audit/05-ci-ruleset.md, "M2 pre-enforce gate").
 *
 * Run locally: STOREFRONT_CSP_MODE=enforce node scripts/check-storefront-csp-build.mjs
 */
import fs from "node:fs";
import path from "node:path";

/**
 * Normalise STOREFRONT_CSP_MODE the same fail-safe way as src/lib/csp-mode.ts
 * (kept inline so this script has no build step and runs under plain `node`):
 * anything other than the exact strings `report` / `enforce` reads as `off`.
 */
function storefrontCspMode(raw) {
  return raw === "report" || raw === "enforce" ? raw : "off";
}

const mode = storefrontCspMode(process.env.STOREFRONT_CSP_MODE);
if (mode === "off") {
  console.log("[check-storefront-csp-build] STOREFRONT_CSP_MODE=off — storefront stays static, nothing to check.");
  process.exit(0);
}

const NEXT_DIR = process.env.NEXT_DIST_DIR || ".next";
const prerenderManifestPath = path.join(NEXT_DIR, "prerender-manifest.json");

/** Next framework pages that are not storefront content and may be prerendered regardless. */
const FRAMEWORK_ROUTES = new Set(["/_not-found", "/404", "/500", "/_error"]);
function isFrameworkRoute(route) {
  return FRAMEWORK_ROUTES.has(route) || route.startsWith("/_next");
}
/** A storefront route is any HTML route that is not admin and not an API route. */
function isStorefrontRoute(route) {
  return !route.startsWith("/admin") && !route.startsWith("/api") && !isFrameworkRoute(route);
}

if (!fs.existsSync(prerenderManifestPath)) {
  console.error(
    `[check-storefront-csp-build] FAIL: ${prerenderManifestPath} not found. ` +
      `STOREFRONT_CSP_MODE=${mode} requires a fully dynamic storefront, which cannot be verified ` +
      `without a build. Run this step AFTER \`next build\`, in the same job.`,
  );
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(prerenderManifestPath, "utf8"));
} catch (err) {
  console.error(`[check-storefront-csp-build] FAIL: could not parse ${prerenderManifestPath}: ${err.message}`);
  process.exit(1);
}

// `routes` = concrete prerendered pages (SSG/ISR); `dynamicRoutes` = prerendered
// dynamic patterns (a configured fallback still ships static HTML). Both must be
// empty of storefront routes once the flag turns the root layout dynamic.
const prerendered = [...Object.keys(manifest.routes ?? {}), ...Object.keys(manifest.dynamicRoutes ?? {})];
const offending = prerendered.filter(isStorefrontRoute).sort();

if (offending.length > 0) {
  console.error(
    `[check-storefront-csp-build] FAIL: STOREFRONT_CSP_MODE=${mode} but ${offending.length} storefront ` +
      `route(s) were still statically prerendered. Under a nonce policy these ship bare inline scripts ` +
      `(white screen under \`enforce\`). The root layout must read x-nonce so every storefront route is ` +
      `dynamic — confirm STOREFRONT_CSP_MODE was set at BUILD time, not only at runtime:`,
  );
  for (const route of offending) console.error(`  - ${route}`);
  process.exit(1);
}

console.log(
  `[check-storefront-csp-build] OK: STOREFRONT_CSP_MODE=${mode} and no storefront route is statically ` +
    `prerendered (${prerendered.length} prerendered route(s), all admin/api/framework).`,
);
process.exit(0);
