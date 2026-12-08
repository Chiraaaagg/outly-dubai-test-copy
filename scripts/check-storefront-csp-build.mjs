/**
 * M2 pre-enforce build guard (security audit M2, docs/security/csp-storefront-plan.md).
 *
 * When STOREFRONT_CSP_MODE is `report` or `enforce`, the root layout reads the
 * per-request nonce headers (src/app/layout.tsx), which MUST turn every
 * storefront route dynamic. If a storefront HTML route is still statically
 * prerendered under those modes, that page ships bare inline <script> tags that
 * the nonce-only policy cannot stamp — under `enforce` that is a site-wide white
 * screen. The flag is read at BOTH build and run time, so a build that prerendered
 * storefront pages while the flag was set is a build/runtime mismatch: this guard
 * catches it before deploy instead of after.
 *
 * What it checks: `.next/prerender-manifest.json` (the authoritative list of
 * routes Next prerendered to static HTML / ISR) is read, and its `routes` and
 * `dynamicRoutes` keys are inspected. Any storefront HTML route in it is a
 * failure. Not storefront HTML, and so ignored:
 *   - /admin/** (already force-dynamic, with its own nonce policy);
 *   - /api/** (route handlers, no HTML);
 *   - Next's framework routes: anything starting with `/_` (/_not-found,
 *     /_global-error, /_error, /_next/*; an app folder starting with `_` is
 *     private and never routable, so no storefront page can start with `/_`)
 *     plus /404 and /500;
 *   - metadata routes (src/app/robots.ts, sitemap.ts, manifest.ts, icon.svg,
 *     apple-icon.png, opengraph-image.png, and the same file conventions in any
 *     route segment). Next always prerenders them; they are route handlers that
 *     return a text, XML, JSON or image body and never render the root layout, so
 *     they carry no inline script. See isMetadataRoute() for the exact names.
 *
 * Behaviour:
 *   - STOREFRONT_CSP_MODE unset/empty/off/unrecognised → mode `off` → exit 0 (no-op).
 *   - report/enforce, manifest missing or unreadable → exit 1 (run this AFTER `next build`).
 *   - report/enforce, manifest of an unexpected shape, or listing none of the
 *     routes Next always prerenders (ANCHOR_ROUTES) → exit 1, so a changed
 *     format cannot pass with zero routes.
 *   - report/enforce, storefront routes prerendered → exit 1, listing them.
 *   - report/enforce, none prerendered → exit 0.
 *
 * CI wiring: the `build-csp-report` job in .github/workflows/ci.yml runs
 * `next build` with STOREFRONT_CSP_MODE=report and then this script, in the same
 * job and with the same job-level value, so it sees the `.next/` that build
 * produced. Do NOT run it before the build. Before switching production to
 * report or enforce, run the same two steps with the value being deployed.
 *
 * Run locally (after a build with the same value):
 *   STOREFRONT_CSP_MODE=enforce node scripts/check-storefront-csp-build.mjs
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

/**
 * Next framework pages that are not storefront content and may be prerendered
 * regardless. App Router folders starting with `_` are private (never routed),
 * so every route starting with `/_` is Next's own: /_not-found, /_global-error,
 * /_error, /_next/*.
 */
function isFrameworkRoute(route) {
  return route === "/404" || route === "/500" || route.startsWith("/_");
}

/**
 * Metadata file routes, named as Next writes them into prerender-manifest.json.
 * They can sit in any route segment, so only the last segment (or, for the
 * generateSitemaps / generateImageMetadata variants, the last two) is matched:
 *
 *   robots.txt  sitemap.xml  manifest.webmanifest  manifest.json  favicon.ico
 *   icon | apple-icon | opengraph-image | twitter-image, each with an optional
 *     numeric suffix (icon1), an optional route-group hash suffix Next appends
 *     (opengraph-image-1a2b3c: six base-36 characters) and an optional
 *     extension (icon.svg, apple-icon.png, opengraph-image.png; a
 *     code-generated image has none);
 *   sitemap/<id>.xml (generateSitemaps) and <image name>/<id>
 *     (generateImageMetadata), including the `[__metadata_id__]` pattern.
 */
const METADATA_FILE = /^(?:robots\.txt|sitemap\.xml|manifest\.(?:webmanifest|json)|favicon\.ico)$/;
const METADATA_IMAGE = /^(?:icon|apple-icon|opengraph-image|twitter-image)\d*(?:-[a-z0-9]{6})?(?:\.[a-z0-9]+)?$/i;
const METADATA_IMAGE_BASE = /^(?:icon|apple-icon|opengraph-image|twitter-image)\d*(?:-[a-z0-9]{6})?$/i;
function isMetadataRoute(route) {
  const segments = route.split("/").filter(Boolean);
  const last = segments.at(-1) ?? "";
  const parent = segments.at(-2) ?? "";
  if (METADATA_FILE.test(last) || METADATA_IMAGE.test(last)) return true;
  if (parent === "sitemap" && (last.endsWith(".xml") || last === "[__metadata_id__]")) return true;
  return METADATA_IMAGE_BASE.test(parent);
}

/** A storefront route is any HTML route that is not admin, API, framework or metadata. */
function isStorefrontRoute(route) {
  const isAdmin = route === "/admin" || route.startsWith("/admin/");
  const isApi = route === "/api" || route.startsWith("/api/");
  return !isAdmin && !isApi && !isFrameworkRoute(route) && !isMetadataRoute(route);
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

/**
 * Shape check, so a changed manifest format cannot pass with zero routes. `routes`
 * must be a plain object keyed by path; `dynamicRoutes`, when present, too.
 */
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
if (!isPlainObject(manifest) || !isPlainObject(manifest.routes) || (manifest.dynamicRoutes !== undefined && !isPlainObject(manifest.dynamicRoutes))) {
  console.error(
    `[check-storefront-csp-build] FAIL: ${prerenderManifestPath} does not have the expected shape ` +
      `(an object with a \`routes\` object keyed by path). The Next manifest format may have changed; ` +
      `update this guard before trusting it.`,
  );
  process.exit(1);
}

/**
 * Routes a Next 16.4 build of this app lists in `routes` (checked against a real
 * mode-off manifest). At least one must be present. The root metadata files
 * (src/app/robots.ts, icon.svg, apple-icon.png, opengraph-image.png) never render
 * the root layout, so they stay prerendered whatever STOREFRONT_CSP_MODE is;
 * /_not-found renders the layout and may turn dynamic under report/enforce, so it
 * is accepted but not relied on. If none is present, the manifest was not parsed
 * the way this guard expects (renamed keys, a new layout), and "no storefront
 * route prerendered" would be a vacuous pass: fail instead.
 */
const ANCHOR_ROUTES = [
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.webmanifest",
  "/icon.svg",
  "/apple-icon.png",
  "/opengraph-image.png",
  "/_global-error",
  "/_not-found",
];

// `routes` = concrete prerendered pages (SSG/ISR); `dynamicRoutes` = prerendered
// dynamic patterns (a configured fallback still ships static HTML). Both must be
// empty of storefront routes once the flag turns the root layout dynamic.
const prerendered = [...Object.keys(manifest.routes), ...Object.keys(manifest.dynamicRoutes ?? {})];
const anchors = ANCHOR_ROUTES.filter((route) => Object.hasOwn(manifest.routes, route));
if (anchors.length === 0) {
  console.error(
    `[check-storefront-csp-build] FAIL: ${prerenderManifestPath} lists ${prerendered.length} route(s) but none of ` +
      `the routes Next always prerenders (${ANCHOR_ROUTES.join(", ")}). The manifest format may have changed, ` +
      `so an empty result proves nothing. Check the build output and update this guard.`,
  );
  process.exit(1);
}
const offending = prerendered.filter(isStorefrontRoute).sort();

if (offending.length > 0) {
  console.error(
    `[check-storefront-csp-build] FAIL: STOREFRONT_CSP_MODE=${mode} but ${offending.length} storefront ` +
      `route(s) were still statically prerendered. Under a nonce policy these ship bare inline scripts ` +
      `(white screen under \`enforce\`). The root layout must read the request nonce headers so every storefront route is ` +
      `dynamic — confirm STOREFRONT_CSP_MODE was set at BUILD time, not only at runtime:`,
  );
  for (const route of offending) console.error(`  - ${route}`);
  process.exit(1);
}

console.log(
  `[check-storefront-csp-build] OK: STOREFRONT_CSP_MODE=${mode} and no storefront route is statically ` +
    `prerendered (${prerendered.length} prerendered route(s), all admin/api/framework/metadata).`,
);
process.exit(0);
