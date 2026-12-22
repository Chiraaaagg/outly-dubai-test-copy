import { catalogIsProduction } from "./src/lib/catalog/production-env.mjs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { smsOtpPublicFlag } from "./src/lib/sms-otp-switch.mjs";

/**
 * The site face (owner decision 22 Dec 2026): Clash Grotesk, whose licence
 * forbids publishing the file in any public repository. The file therefore
 * lives in the private-only top-level `fonts/` folder, which the public test
 * copy never receives (ops/public-mirror exports `src/` and a few config files
 * only). `@site-font` resolves to the module that loads it when it is present,
 * and to an Inter stand-in (SIL Open Font License) when it is not, so the
 * public copy builds and tests the same code. A Vercel build without the file
 * fails instead of shipping the stand-in. See fonts/README.md.
 */
export function siteFontModule({ fontPresent, onVercel }) {
  if (fontPresent) return "./src/app/site-font/licensed.ts";
  if (onVercel) {
    throw new Error("fonts/ClashGrotesk-Variable.woff2 is missing: a Vercel build must ship the licensed site face (see fonts/README.md)");
  }
  return "./src/app/site-font/stand-in.ts";
}

const SITE_FONT_MODULE = siteFontModule({
  fontPresent: existsSync(fileURLToPath(new URL("./fonts/ClashGrotesk-Variable.woff2", import.meta.url))),
  onVercel: process.env.VERCEL === "1",
});

/**
 * Doc 30 §3.8 (N1): imported TravelDesk photos are served from our own public
 * storage bucket. Its host comes from LISTING_PHOTOS_PUBLIC_BASE_URL at build
 * time; unset (or not https) adds nothing.
 */
function listingPhotoPattern() {
  try {
    const raw = process.env.LISTING_PHOTOS_PUBLIC_BASE_URL;
    if (!raw) return [];
    const u = new URL(raw);
    if (u.protocol !== "https:") return [];
    return [{ protocol: "https", hostname: u.hostname, pathname: `${u.pathname.replace(/\/+$/, "")}/**` }];
  } catch {
    return [];
  }
}

/**
 * Baseline security headers for the static/metadata responses the request
 * proxy (src/proxy.ts) deliberately skips (security audit M5, B12).
 *
 * The proxy matcher excludes `_next/static`, `_next/image`, favicon, icon,
 * robots.txt, sitemap.xml and the web manifest, so those responses are served
 * by Vercel's static layer and bypass the proxy that stamps the six security
 * headers on every HTML/API response. Live they therefore carried no
 * X-Content-Type-Options / X-Frame-Options / Referrer-Policy / Permissions-
 * Policy, a weaker HSTS (no `includeSubDomains`), and a blanket
 * `access-control-allow-origin: *` from the platform. This closes that gap
 * from the one place that still shapes those responses: next.config `headers()`
 * is applied by the build at the edge, including to the static layer.
 *
 * Deliberately NO Content-Security-Policy here: the storefront CSP is M2's
 * concern and is flag-gated separately (STOREFRONT_CSP_MODE), and a static
 * asset needs no script policy. Framing is covered by `X-Frame-Options: DENY`.
 *
 * `access-control-allow-origin` is scoped to our own canonical origin
 * (`NEXT_PUBLIC_SITE_URL`) instead of `*`, which replaces the platform default
 * on these paths. The assets are served same-origin (no `assetPrefix`/CDN
 * host), so same-origin loads never consult the header; this only stops other
 * origins from reading them. When `NEXT_PUBLIC_SITE_URL` is unparseable (e.g.
 * unset in local dev) the override is omitted. Pure and exported for the unit
 * test; CI/preview must confirm the headers land on a real chunk and that the
 * `*` is gone, since the static layer is a build/edge behaviour not exercisable
 * here.
 */
export function staticResponseHeaderRules({ siteUrl, isProd }) {
  /** @returns {string | null} */
  const safeOrigin = (raw) => {
    if (!raw) return null;
    try {
      return new URL(raw).origin;
    } catch {
      return null;
    }
  };
  const base = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  ];
  // Mirror the proxy: HSTS (with includeSubDomains + preload) in production only.
  if (isProd) base.push({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" });
  const origin = safeOrigin(siteUrl);
  if (origin) base.push({ key: "Access-Control-Allow-Origin", value: origin });
  // Exactly the paths the proxy matcher in src/proxy.ts excludes.
  const sources = [
    "/_next/static/:path*",
    "/_next/image",
    "/favicon.ico",
    "/icon.svg",
    "/robots.txt",
    "/sitemap.xml",
    "/manifest.webmanifest",
  ];
  // A fresh array per source so Next never shares one mutable header list.
  return sources.map((source) => ({ source, headers: [...base] }));
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Do not emit AGENTS.md / CLAUDE.md into the repo on dev start.
  agentRules: false,
  // No framework fingerprint in responses (§13.8).
  poweredByHeader: false,
  // Record 121 (review 123 H1, 123b R4): the browser never shows the bundled sample listings in production.
  // Inlined at build time into both bundles from APP_ENV (VERCEL_ENV when APP_ENV is unset); read by src/lib/catalog/client.ts.
  env: {
    NEXT_PUBLIC_CATALOG_FIXTURES: catalogIsProduction(process.env.APP_ENV, process.env.VERCEL_ENV) ? "off" : "on",
    // Security audit L10: the SMS code switch, inlined from the server's SMS_OTP_ENABLED ("on" only for exactly "true").
    // Off: src/lib/msg91-widget.ts never loads the MSG91 widget and leaves its public id and token out of the bundle.
    NEXT_PUBLIC_SMS_OTP_ENABLED: smsOtpPublicFlag(process.env.SMS_OTP_ENABLED),
  },
  // Doc 30 §3.8: the photo re-encoder's native module stays a runtime require, traced into the output.
  // Group C (doc 93 §2.2): the code decoder's WebAssembly reader is read from the installed package at run time (never
  // fetched from a CDN), so the package stays a runtime require and its .wasm file is traced into the documents job.
  // The analytics forwarders' HTTP agent (undici, 8 Dec 2026) is loaded from the installed package as well, not
  // bundled: it carries its own HTTP parser, and the forwarders rely on its connector exactly as published.
  turbopack: {
    resolveAlias: { "@site-font": SITE_FONT_MODULE },
  },
  serverExternalPackages: ["sharp", "zxing-wasm", "undici"],
  outputFileTracingIncludes: {
    "/api/jobs/documents-tick": ["./node_modules/zxing-wasm/dist/reader/zxing_reader.wasm"],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "plus.unsplash.com" },
      { protocol: "https", hostname: "images.pexels.com" },
      ...listingPhotoPattern(),
    ],
    formats: ["image/avif", "image/webp"],
  },
  async headers() {
    // Security audit M5 (B12): the baseline set for the static/metadata paths
    // the proxy skips. `isProd` mirrors proxy()'s trigger so HSTS matches.
    const isProd = process.env.APP_ENV === "production" || process.env.NODE_ENV === "production";
    return staticResponseHeaderRules({ siteUrl: process.env.NEXT_PUBLIC_SITE_URL, isProd });
  },
  async redirects() {
    return [
      // PRD short taxonomy (§4.1) kept alive as canonical-preserving redirects.
      { source: "/d/:slug", destination: "/activities/:slug", permanent: true },
      { source: "/c/:slug", destination: "/categories/:slug", permanent: true },
      { source: "/account/trips", destination: "/account/bookings", permanent: true },
      // Owner decision 2 Dec 2026: saved lists live at /saved for guests and members alike.
      { source: "/account/wishlist", destination: "/saved", permanent: true },
      { source: "/account/saved", destination: "/saved", permanent: true },
      { source: "/packages/:slug", destination: "/combos/:slug", permanent: true },
      { source: "/experiences/:slug", destination: "/collections/:slug", permanent: true },
      // Owner decision 2 Dec 2026 (O-6): the compare page is retired.
      { source: "/compare", destination: "/activities", permanent: true },
    ];
  },
};
export default nextConfig;
