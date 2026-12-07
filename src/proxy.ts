import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { CURRENCY_COOKIE, currencyForCountry, isDisplayCurrency } from "@/lib/currency";
import { isPrivateCustomerPath } from "@/lib/customer-status";
import { gaMeasurementId } from "@/lib/ga-config";
import { isGoogleTagExcludedPath } from "@/lib/google-tag";
import { STOREFRONT_NONCE_HEADER, type StorefrontCspMode, storefrontCspMode } from "@/lib/csp-mode";
import { pathClass } from "@/lib/unmeasured-paths";
import {
  CLARITY_CONNECT_SRC,
  CLARITY_IMG_SRC,
  CLARITY_SCRIPT_SRC,
  POSTHOG_CONNECT_SRC,
  clarityProjectId,
  posthogKey,
} from "@/lib/analytics-vendors";
import { smsOtpEnabled } from "./lib/sms-otp-switch.mjs";

/**
 * Request proxy (Next 16 name for middleware) — the edge of the app (§04.2).
 *
 *  1. Security headers on EVERY response (§13.8), including the early
 *     redirects/rewrites below. CSP:
 *       - /admin/** is force-dynamic, so it gets a per-request nonce with
 *         'strict-dynamic'. The CSP is also set on the *request* headers —
 *         that is how Next.js learns the nonce and stamps its own inline
 *         scripts with it (Next docs → "Content Security Policy → Nonces").
 *       - The storefront keeps 'unsafe-inline' for scripts by default
 *         (STOREFRONT_CSP_MODE=off): it is statically prerendered
 *         (x-nextjs-prerender), so a nonce can never reach its inline bootstrap
 *         scripts and a nonce policy would block hydration on every page.
 *         Accepted deviation from §13.8, recorded in
 *         docs/backend/impl/security.md. The storefront does render
 *         staff-edited catalogue text from the database, so 'unsafe-inline' is
 *         not a backstop: every inline sink must encode its data itself (JSON-LD
 *         goes through serializeJsonLd).
 *       - STOREFRONT_CSP_MODE flips that off (security audit M2,
 *         docs/security/csp-storefront-plan.md, src/lib/csp-mode.ts): in
 *         'report' and 'enforce' the root layout reads the x-nonce header, which
 *         turns the whole storefront dynamic, so the per-request nonce +
 *         'strict-dynamic' policy reaches every inline script just as it does on
 *         /admin. 'report' adds that policy as Content-Security-Policy-Report-Only
 *         while the enforcing header still allows 'unsafe-inline'; 'enforce'
 *         makes it the enforcing policy with no 'unsafe-inline'. The Google tag
 *         scripts do NOT use x-nonce (on /admin that is the admin nonce): they
 *         get x-storefront-nonce, set only on storefront pages where analytics
 *         may run (allowsStorefrontNonce below). The flag must
 *         read the same at build and run time (the layout decides static-vs-
 *         dynamic at build), which an env change + redeploy gives for free.
 *       - Development keeps eval for the toolchain.
 *  2. /admin/** — cheap gate: redirect to /admin/login without a valid
 *     session JWT. Real authorisation happens server-side in the admin layout
 *     and every service call; this only saves a render for logged-out hits.
 *  3. /design-system blocked in production unless FEATURE_DESIGN_SYSTEM_PAGE (§01 R3).
 *  4. Maintenance mode flag → /maintenance for the storefront only.
 *  5. Display currency — resolve the visitor's country from the edge geo
 *     header and stamp `outlyy_ccy` once. This is the only place geo is read;
 *     nothing downstream sniffs the browser language or the timezone, both of
 *     which are wrong for anyone travelling, on a VPN, or using an
 *     English-US phone in Dubai.
 *  6. Private customer routes (PRIVATE_CUSTOMER_ROUTE_PREFIXES: /t, /booking,
 *     /manage-booking, /voucher and their APIs) are never cached, never
 *     indexed and never leak their URL in a Referer, and their CSP has no
 *     analytics origins (PRV-4, TKT-5). This applies to API routes as well:
 *     Next sends a header set here in place of the same header from a route
 *     handler, so the proxy must agree with the handlers' TICKET_HEADERS.
 *
 * No database access here. Nothing PII-bearing is logged.
 */

const SESSION_COOKIE = "outlyy_admin_session";
const PENDING_COOKIE = "outlyy_admin_pending";

/**
 * Google Analytics 4 origins, exactly as Google documents them for a CSP
 * ("Google Analytics 4 (Google Analytics)" in
 * https://developers.google.com/tag-platform/security/guides/csp):
 *
 *   script-src   https://*.googletagmanager.com
 *   img-src      https://*.google-analytics.com https://*.googletagmanager.com
 *   connect-src  https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com
 *
 * gtag.js is served from www.googletagmanager.com and sends its hits to
 * region hosts such as `region1.google-analytics.com` and, for GA4,
 * `region1.analytics.google.com`. That last family was missing (D4, doc 29
 * Batch 1c), so collection was blocked by the CSP and failed silently, which
 * is the hardest kind of analytics bug to notice. Google's extra hosts for
 * Google Signals and ads features (`*.g.doubleclick.net`, `*.google.com`,
 * `*.google.<TLD>`) are deliberately NOT added: neither is enabled here,
 * and they would open far more than collection needs. `img-src` already
 * allows any https image; the GA hosts are named there too so the policy
 * stays correct if that is ever narrowed.
 *
 * Storefront only, and only when a measurement id is configured
 * (`gaMeasurementId()`, src/lib/ga-config.ts). Private customer pages and
 * the admin console never get them: the admin console keeps its nonce +
 * 'strict-dynamic' policy with nothing added, because no third-party script
 * belongs on a screen showing customer PII.
 */
const GA_SCRIPT_SRC = "https://*.googletagmanager.com";
const GA_IMG_SRC = "https://*.google-analytics.com https://*.googletagmanager.com";
const GA_CONNECT_SRC = "https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com";

/**
 * MSG91 OTP widget origins (src/lib/msg91-widget.ts).
 *
 * The provider script is published on two hosts and we fall back from the
 * first to the second, so both have to be allowed or the fallback is pointless
 * — a network that blocks one would otherwise hit a CSP wall on the other.
 * `control.msg91.com` is where the widget posts the code for verification.
 *
 * Storefront only, and only when the widget is configured AND SMS codes are
 * switched on (`SMS_OTP_ENABLED`, security audit L10; src/lib/sms-otp-switch.mjs).
 * While the switch is off (the default) the browser never loads the widget,
 * so none of these hosts, hCaptcha included, is allowed. The admin console
 * keeps its nonce + 'strict-dynamic' policy untouched, for the same reason
 * analytics is kept off it: no third-party script belongs on a screen showing
 * customer PII.
 */
/**
 * hCaptcha, not reCAPTCHA.
 *
 * MSG91's documentation calls this "Google re-Captcha" throughout. It is not:
 * the widget renders an `<h-captcha>` element and loads `js.hcaptcha.com`.
 * Allowing the Google origins the docs imply leaves the real script blocked,
 * `isCaptchaVerified()` stuck at false, and every send refused — which is the
 * failure this constant exists to prevent recurring.
 *
 * All four directives are needed. The script is only the first hop: the
 * challenge lives in an iframe (`frame-src`), hCaptcha injects its own
 * stylesheet (`style-src`, which otherwise allows no external host), and the
 * verdict is posted back over XHR (`connect-src`).
 */
const HCAPTCHA_SRC = "https://hcaptcha.com https://*.hcaptcha.com";
const OTP_SCRIPT_SRC = `https://verify.msg91.com https://verify.phone91.com ${HCAPTCHA_SRC}`;
const OTP_CONNECT_SRC = `https://control.msg91.com https://verify.msg91.com https://verify.phone91.com ${HCAPTCHA_SRC}`;
const OTP_FRAME_SRC = HCAPTCHA_SRC;
const OTP_STYLE_SRC = HCAPTCHA_SRC;

/**
 * Cloudflare Turnstile (Group B; owner Q-B5): the bot check on the email
 * sign-in. Cloudflare documents exactly two directives for it: the script
 * (`api.js`) and the challenge iframe, both on challenges.cloudflare.com;
 * the iframe does its own network calls. `/login` only, and only when the
 * site key is configured; no other page, and never the admin console.
 */
const TURNSTILE_SRC = "https://challenges.cloudflare.com";

/**
 * Microsoft Clarity and PostHog (analytics plan, O3 and O4; sources in
 * src/lib/analytics-vendors.ts). Each is added only when its id or key is
 * configured, and only on measured storefront paths: never /admin, never an
 * unmeasured path (`pathClass` in src/lib/unmeasured-paths.ts). Sensitive
 * storefront pages (checkout, account, inquiry tracking and confirmation)
 * keep the origins: PostHog sends explicit events there, and Clarity, which
 * never loads on them, must still be able to start after a client-side move
 * to a public page within the same document.
 */
export interface VendorSources {
  clarity?: boolean;
  posthog?: boolean;
}

/** The Content-Security-Policy value. Pure; exported for tests. */
export function buildCsp(
  scriptSrc: string,
  isProd: boolean,
  allowAnalytics: boolean,
  allowOtpWidget: boolean,
  allowTurnstile = false,
  vendors: VendorSources = {},
): string {
  const frames = [...(allowOtpWidget ? [OTP_FRAME_SRC] : []), ...(allowTurnstile ? [TURNSTILE_SRC] : [])];
  const clarity = vendors.clarity === true;
  const posthog = vendors.posthog === true;
  return [
    `default-src 'self'`,
    `script-src ${scriptSrc}${allowAnalytics ? ` ${GA_SCRIPT_SRC}` : ""}${clarity ? ` ${CLARITY_SCRIPT_SRC}` : ""}${allowOtpWidget ? ` ${OTP_SCRIPT_SRC}` : ""}${allowTurnstile ? ` ${TURNSTILE_SRC}` : ""}`,
    `style-src 'self' 'unsafe-inline'${allowOtpWidget ? ` ${OTP_STYLE_SRC}` : ""}`,
    `img-src 'self' data: blob: https:${allowAnalytics ? ` ${GA_IMG_SRC}` : ""}${clarity ? ` ${CLARITY_IMG_SRC}` : ""}`,
    `font-src 'self' data:`,
    `connect-src 'self'${allowAnalytics ? ` ${GA_CONNECT_SRC}` : ""}${clarity ? ` ${CLARITY_CONNECT_SRC}` : ""}${posthog ? ` ${POSTHOG_CONNECT_SRC}` : ""}${allowOtpWidget ? ` ${OTP_CONNECT_SRC}` : ""}${isProd ? "" : " ws: wss:"}`,
    ...(frames.length ? [`frame-src ${frames.join(" ")}`] : []),
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `object-src 'none'`,
    `upgrade-insecure-requests`,
  ].join("; ");
}

function securityHeaders(csp: string, isProd: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
  if (isProd) headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains; preload";
  return headers;
}

/**
 * Country from the platform's edge geo header.
 *
 * Vercel sets `x-vercel-ip-country` on every request; Cloudflare sets
 * `cf-ipcountry`; `x-country` covers a generic proxy in front. All three are
 * set by infrastructure, not by the client, so they cannot be spoofed by the
 * browser — unlike Accept-Language or Intl timezone, which the brief rules out
 * and which this replaces.
 *
 * Returns null when no header is present (local development, an unknown
 * platform, or a request the edge could not locate). The caller then falls
 * back to DEFAULT_CURRENCY (AED).
 */
function geoCountry(req: NextRequest): string | null {
  const raw =
    req.headers.get("x-vercel-ip-country") ??
    req.headers.get("cf-ipcountry") ??
    req.headers.get("x-country");
  const code = raw?.trim().toUpperCase();
  // "XX" and "T1" are the platforms' own "unknown"/Tor placeholders.
  if (!code || code.length !== 2 || code === "XX" || code === "T1") return null;
  return code;
}

function withHeaders<T extends NextResponse>(res: T, headers: Record<string, string>): T {
  for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
}

/**
 * The admin session cookie name, with the `__Host-` prefix in deployed
 * environments. Mirrors `sessionCookieName()` in src/server/lib/session.ts,
 * keyed on APP_ENV alone (default "development" when unset, matching env()).
 * The proxy cannot import that server-only module, so it derives the name
 * here. The pending cookie keeps its plain name (see PENDING_COOKIE below).
 */
function sessionCookieName(): string {
  return (process.env.APP_ENV ?? "development") !== "development" ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}

async function hasValidSession(req: NextRequest): Promise<boolean> {
  const token = req.cookies.get(sessionCookieName())?.value;
  const secret = process.env.AUTH_JWT_SECRET;
  if (!token || !secret) return false;
  try {
    // Pin the algorithm to what the signer uses (src/server/lib/session.ts), so
    // the accepted set never depends on jose's defaults for the key type.
    await jwtVerify(token, new TextEncoder().encode(secret), {
      issuer: "outlyy-admin",
      audience: "session",
      algorithms: ["HS256"],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Headers for one response, from its path and the deploy's configuration.
 * Pure (no request, no clock, no env reads), so it is unit-tested directly.
 */
export interface EdgePolicyInput {
  pathname: string;
  isProd: boolean;
  nonce: string;
  /** A GA4 measurement id is configured (`gaMeasurementId()`: NEXT_PUBLIC_GA_MEASUREMENT_ID). */
  analyticsConfigured: boolean;
  /** NEXT_PUBLIC_MSG91_WIDGET_ID is set and SMS_OTP_ENABLED is "true" (audit L10). Opens the MSG91 and hCaptcha hosts. */
  otpWidgetConfigured: boolean;
  /** NEXT_PUBLIC_TURNSTILE_SITE_KEY is set (Group B). Opens the Turnstile origins on `/login` only. */
  turnstileConfigured?: boolean;
  /** Storefront CSP rollout mode (security audit M2). Default `off` = today's behaviour. Admin and dev are never affected. */
  storefrontCspMode?: StorefrontCspMode;
  /** NEXT_PUBLIC_CLARITY_ID is a valid Clarity project id (O3). Opens the Clarity origins on measured storefront paths. */
  clarityConfigured?: boolean;
  /** NEXT_PUBLIC_POSTHOG_KEY is a valid PostHog project key (O4). Opens the PostHog EU origins on measured storefront paths. */
  posthogConfigured?: boolean;
}

export interface EdgePolicy {
  isAdmin: boolean;
  isPrivateCustomer: boolean;
  csp: string;
  /**
   * In storefront `report` mode (production, non-admin), the nonce +
   * 'strict-dynamic' policy to send as Content-Security-Policy-Report-Only
   * alongside the unchanged enforcing `csp`. Null otherwise. Already copied
   * into `headers` when present.
   */
  reportOnlyCsp: string | null;
  headers: Record<string, string>;
}

export function edgePolicy({
  pathname,
  isProd,
  nonce,
  analyticsConfigured,
  otpWidgetConfigured,
  turnstileConfigured = false,
  storefrontCspMode: mode = "off",
  clarityConfigured = false,
  posthogConfigured = false,
}: EdgePolicyInput): EdgePolicy {
  const isAdmin = pathname.startsWith("/admin");
  const isPrivateCustomer = isPrivateCustomerPath(pathname);
  // The nonce policy: used by /admin always, and by the storefront when the M2
  // flag is on. It must match the policy whose nonce Next stamps onto its inline
  // scripts (set on the request headers in proxy()).
  const nonceScriptSrc = `'self' 'nonce-${nonce}' 'strict-dynamic'`;
  // The storefront enforces the nonce policy only in `enforce` mode. In `off`
  // and `report` the enforcing policy still carries 'unsafe-inline', so the
  // statically prerendered (`off`) or report-validated (`report`) pages keep
  // hydrating; `report` layers the nonce policy on as report-only below.
  const storefrontEnforced = !isAdmin && isProd && mode === "enforce";
  const scriptSrc = !isProd
    ? `'self' 'unsafe-inline' 'unsafe-eval'`
    : isAdmin || storefrontEnforced
      ? nonceScriptSrc
      : `'self' 'unsafe-inline'`;
  // Analytics origins are allowed on the storefront only, and only when a
  // measurement id is configured — an unconfigured deploy keeps the tighter
  // policy. Private customer pages never load the tag, so they never allow it.
  const allowAnalytics = !isAdmin && !isPrivateCustomer && analyticsConfigured;
  // Same rule for the OTP widget: storefront only, and only when it is actually
  // the configured sign-in provider. A deploy on the DLT path never opens these
  // origins at all.
  const allowOtpWidget = !isAdmin && otpWidgetConfigured;
  const allowTurnstile = turnstileConfigured && pathname === "/login";
  // Clarity and PostHog: measured storefront pages only (no /api: no HTML), each only when configured.
  const isApiPath = pathname === "/api" || pathname.startsWith("/api/");
  const measured = !isAdmin && !isPrivateCustomer && !isApiPath && pathClass(pathname) !== "unmeasured";
  const vendors: VendorSources = { clarity: measured && clarityConfigured, posthog: measured && posthogConfigured };
  const csp = buildCsp(scriptSrc, isProd, allowAnalytics, allowOtpWidget, allowTurnstile, vendors);
  // `report` mode: the exact policy `enforce` would impose, but sent report-only
  // so browsers report (and do not block) what would break. Same host sources as
  // the enforcing policy, only `script-src` differs. No report-uri/report-to is
  // added because the app has no collection endpoint; violations surface in the
  // browser console, which is what the M2 validation relies on. Add a report-uri
  // here if a `/api/csp-report`-style sink is ever introduced.
  const reportOnlyCsp =
    !isAdmin && isProd && mode === "report"
      ? buildCsp(nonceScriptSrc, isProd, allowAnalytics, allowOtpWidget, allowTurnstile, vendors)
      : null;
  const headers = securityHeaders(csp, isProd);
  if (reportOnlyCsp) headers["Content-Security-Policy-Report-Only"] = reportOnlyCsp;
  if (isAdmin) {
    // Admin pages are never indexed or cached — also on the redirects below.
    headers["X-Robots-Tag"] = "noindex, nofollow";
    headers["Cache-Control"] = "no-store";
  }
  if (isPrivateCustomer) {
    // One customer's order: not stored by any cache, not indexed, and the URL
    // (a reference, or the /t landing) is not sent on to the next site.
    headers["Cache-Control"] = "private, no-store";
    headers["Referrer-Policy"] = "no-referrer";
    headers["X-Robots-Tag"] = "noindex, nofollow";
  }
  return { isAdmin, isPrivateCustomer, csp, reportOnlyCsp, headers };
}

/**
 * Whether this request gets the storefront-only script nonce
 * (`STOREFRONT_NONCE_HEADER`, src/lib/csp-mode.ts), which the root layout puts
 * on the Google tag scripts. Pure; exported for tests.
 *
 * Never in `off` (the layout reads no headers then, and the tags keep their
 * nonce-less markup). Never on /api (no HTML). Never on /admin, a private
 * customer route, or any other path the Google tag is never configured on
 * (`isGoogleTagExcludedPath`, which covers all three page families): under
 * 'strict-dynamic' a nonce is the only thing that lets a script run, so the
 * tag must not get one there. `x-nonce` cannot be used for this because on
 * /admin it IS the admin policy's nonce.
 */
export function allowsStorefrontNonce(pathname: string, mode: StorefrontCspMode): boolean {
  if (mode === "off") return false;
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  if (pathname.startsWith("/admin") || isPrivateCustomerPath(pathname)) return false;
  return !isGoogleTagExcludedPath(pathname);
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isProd = process.env.APP_ENV === "production" || process.env.NODE_ENV === "production";
  const nonce = btoa(crypto.randomUUID());
  const mode = storefrontCspMode(process.env.STOREFRONT_CSP_MODE);
  const { isAdmin, csp, reportOnlyCsp, headers } = edgePolicy({
    pathname,
    isProd,
    nonce,
    analyticsConfigured: Boolean(gaMeasurementId()),
    // Audit L10: the widget's hosts only while SMS codes are switched on; the browser never loads it otherwise.
    otpWidgetConfigured: smsOtpEnabled(process.env.SMS_OTP_ENABLED) && Boolean(process.env.NEXT_PUBLIC_MSG91_WIDGET_ID),
    turnstileConfigured: Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY),
    storefrontCspMode: mode,
    clarityConfigured: clarityProjectId() !== null,
    posthogConfigured: posthogKey() !== null,
  });

  // Request-side headers (x-nonce + the request CSP). Built BEFORE the early
  // rewrites below so a rewritten page renders with the same per-request nonce
  // the response policy carries. Under `enforce` the root layout reads x-nonce
  // and turns dynamic, so a rewrite target (/maintenance, /not-found) that
  // rendered without the request nonce would emit bare inline <script> tags
  // that the nonce-only response policy then blocks — a per-page white screen
  // (the failure recorded in security.md:16). Threaded into both rewrites and
  // the normal NextResponse.next path alike.
  //
  // Next learns the nonce from the CSP on the *request* headers and stamps its
  // own inline scripts with it (Next docs → "Content Security Policy → Nonces").
  // Only page routes render, so /api is skipped.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  // Storefront-only script nonce (MED-1): only on storefront pages where the
  // Google tag may run, and never in `off`. A client-sent copy is always dropped
  // first, so the layout only ever sees the value set here.
  requestHeaders.delete(STOREFRONT_NONCE_HEADER);
  if (allowsStorefrontNonce(pathname, mode)) requestHeaders.set(STOREFRONT_NONCE_HEADER, nonce);
  const isApi = pathname.startsWith("/api");
  if (isAdmin) {
    requestHeaders.set("Content-Security-Policy", csp);
  } else if (!isApi && mode === "enforce") {
    // Storefront enforce: the enforcing policy carries the nonce. Omitting this
    // is the exact mistake behind the earlier white screen (security.md:16):
    // dynamic pages would render bare <script> tags that the policy then blocks.
    requestHeaders.set("Content-Security-Policy", csp);
  } else if (!isApi && reportOnlyCsp) {
    // Storefront report: set ONLY the report-only CSP on the request. Next reads
    // the enforcing header first (get-script-nonce-from-header.js), and in
    // report mode that one still has 'unsafe-inline' and no nonce; giving Next
    // just the report-only header lets it stamp the nonce so the policy can be
    // validated against real traffic without breaking anything.
    requestHeaders.set("Content-Security-Policy-Report-Only", reportOnlyCsp);
  }
  // In `off` none of the branches run (not admin, mode is not enforce,
  // reportOnlyCsp is null) and no storefront nonce is set, so only x-nonce is
  // added (plus dropping any client-sent x-storefront-nonce) — exactly what the
  // normal NextResponse.next path already did, and the layout reads no request
  // header in `off`. The rewrites below therefore stay a no-op in `off`.

  // 3. Debug surfaces never ship to production by omission.
  if (pathname.startsWith("/design-system") && process.env.APP_ENV === "production" && process.env.FEATURE_DESIGN_SYSTEM_PAGE !== "true") {
    return withHeaders(NextResponse.rewrite(new URL("/not-found", req.url), { request: { headers: requestHeaders }, status: 404 }), headers);
  }

  // 4. Maintenance mode — storefront only; admin and API stay reachable.
  if (
    process.env.FEATURE_MAINTENANCE_MODE === "true" &&
    !isAdmin &&
    !pathname.startsWith("/api") &&
    !pathname.startsWith("/maintenance") &&
    !pathname.startsWith("/_next")
  ) {
    return withHeaders(NextResponse.rewrite(new URL("/maintenance", req.url), { request: { headers: requestHeaders }, status: 503 }), headers);
  }

  // 2. Admin gate.
  if (isAdmin) {
    const isAuthRoute = pathname === "/admin/login" || pathname === "/admin/verify" || pathname === "/admin/enrol";
    const ok = await hasValidSession(req);
    if (!ok && !isAuthRoute) {
      const hasPending = Boolean(req.cookies.get(PENDING_COOKIE)?.value);
      const url = new URL(hasPending ? "/admin/verify" : "/admin/login", req.url);
      if (!hasPending) url.searchParams.set("next", pathname);
      return withHeaders(NextResponse.redirect(url), headers);
    }
    if (ok && pathname === "/admin/login") {
      return withHeaders(NextResponse.redirect(new URL("/admin", req.url)), headers);
    }
  }

  // 5. Display currency. Written once and then left alone, so a visitor who
  // picks a currency by hand keeps it — including an Indian traveller sitting
  // in a Dubai hotel. Dynamic pages read it through cookies(); static pages
  // read it in the pre-paint script (see CURRENCY_BOOTSTRAP_SCRIPT).
  const existing = req.cookies.get(CURRENCY_COOKIE)?.value;
  // Pages only: API responses (private documents among them) never set this cookie.
  const currency = isDisplayCurrency(existing) || pathname.startsWith("/api") ? null : currencyForCountry(geoCountry(req));
  if (currency) requestHeaders.set("x-outlyy-currency", currency);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  if (currency) {
    res.cookies.set(CURRENCY_COOKIE, currency, {
      path: "/",
      maxAge: 365 * 24 * 60 * 60,
      sameSite: "lax",
      httpOnly: false, // the pre-paint script and the switcher both read it
      secure: isProd,
    });
  }
  return withHeaders(res, headers);
}

export const config = {
  // Everything except static assets. API routes get headers too.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt|sitemap.xml|manifest.webmanifest).*)"],
};
