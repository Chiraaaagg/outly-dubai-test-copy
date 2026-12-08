import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Bricolage_Grotesque, Plus_Jakarta_Sans } from "next/font/google";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { AppProvider } from "@/components/providers/app-provider";
import { Toaster } from "@/components/ui/toaster";
import "./globals.css";
import { GoogleAnalytics } from "@/components/analytics/google-analytics";
import { Clarity } from "@/components/analytics/clarity";
import { Posthog } from "@/components/analytics/posthog";
import { AnalyticsIdentity } from "@/components/analytics/analytics-identity";
import { CookieBanner } from "@/components/layout/cookie-banner";
import { StorefrontOnly } from "@/components/layout/storefront-only";
import { DirhamSignDefs } from "@/components/commerce/dirham-sign";
import { CURRENCY_BOOTSTRAP_SCRIPT } from "@/lib/currency";
import { googleTagBootstrap, googleTagSrc } from "@/lib/google-tag";
import { gaMeasurementId } from "@/lib/ga-config";
import { siteVerificationMetadata } from "@/lib/site-verification";
import { STOREFRONT_NONCE_HEADER, storefrontCspMode } from "@/lib/csp-mode";

/**
 * Type pairing:
 *  Bricolage Grotesque — display. Slightly quirky, high-contrast, modern. It
 *    carries the "playful but not childish" half of the brief.
 *  Plus Jakarta Sans — body. Warm, wide apertures, excellent at 14–16px on
 *    mid-range Android, which is the device this product is designed for.
 * Both are variable fonts loaded with `display: swap`, subset to latin.
 */
const display = Bricolage_Grotesque({
  subsets: ["latin", "latin-ext"],
  variable: "--font-bricolage",
  display: "swap",
  weight: ["600", "700", "800"],
});

const body = Plus_Jakarta_Sans({
  subsets: ["latin", "latin-ext"],
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://outlyy.com"),
  title: {
    default: "OUTLYY | Dubai Experiences, Tours & Tickets",
    template: "%s | OUTLYY",
  },
  description:
    "Find Dubai attractions, tours and things to do. Browse by hotel pickup or Jain and vegetarian options, then check availability for your dates.",
  openGraph: {
    type: "website",
    siteName: "OUTLYY",
    locale: "en_IN",
  },
  alternates: {
    canonical: "/",
    languages: { "en-IN": "/", "en-AE": "/?currency=AED" },
  },
  robots: { index: true, follow: true },
  // Search Console HTML-tag fallback (DNS TXT is preferred): adds
  // verification.google only for a valid GOOGLE_SITE_VERIFICATION token, read
  // at build time; the key is omitted otherwise. No request-time API, so the
  // layout stays static (src/lib/site-verification.ts).
  ...siteVerificationMetadata(process.env.GOOGLE_SITE_VERIFICATION),
};

export const viewport: Viewport = {
  themeColor: "#FFF8F0",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/** One name for the GA4 id across the tag, the CSP and the forwarder (src/lib/ga-config.ts). */
const GA_ID = gaMeasurementId();

/**
 * The per-request CSP nonces for the hand-written scripts below (security audit
 * M2, src/lib/csp-mode.ts). React does not stamp author-written <script> tags,
 * so the nonces the proxy generated are read from request headers:
 *
 *   - `page` (`x-nonce`): set on every page request, admin included (where it is
 *     the admin policy's nonce). Only for scripts that must run everywhere: the
 *     currency bootstrap.
 *   - `analytics` (`STOREFRONT_NONCE_HEADER`): set by the proxy only on
 *     storefront pages where the Google tag may run (allowsStorefrontNonce in
 *     src/proxy.ts). Never on /admin or a private customer page, so under
 *     'strict-dynamic' the Google tag cannot run there (MED-1).
 *
 * Returns null when STOREFRONT_CSP_MODE is `off` (the default). Then this must
 * NOT call headers(): a request-time API in the single root layout would make
 * every storefront route dynamic and drop static/ISR for all 36 prerendered
 * patterns. With null every `nonce` below is undefined, which renders no
 * attribute, and the Google tag condition reduces to `GA_ID && ...` exactly as
 * before, so off mode emits byte-identical HTML. `process.env` is read (not
 * `env()`) so `off` never forces a full environment validation during
 * `next build`.
 */
async function scriptNonces(): Promise<{ page: string | undefined; analytics: string | undefined } | null> {
  if (storefrontCspMode(process.env.STOREFRONT_CSP_MODE) === "off") return null;
  const h = await headers();
  return { page: h.get("x-nonce") ?? undefined, analytics: h.get(STOREFRONT_NONCE_HEADER) ?? undefined };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonces = await scriptNonces();
  const nonce = nonces?.page;
  const analyticsNonce = nonces?.analytics;
  // `off` (nonces === null): the tag renders wherever GA_ID is set, as before.
  // `report`/`enforce`: only where the proxy granted the analytics nonce; on
  // /admin and private customer pages it is left out of the HTML entirely.
  const renderGoogleTag = nonces === null || analyticsNonce !== undefined;
  return (
    // `suppressHydrationWarning` covers this element's own attributes and nothing
    // else — children still report mismatches normally. It is required because
    // the script below writes `data-ccy` here before React hydrates, so the
    // server HTML and the live DOM genuinely differ by that one attribute.
    <html lang="en-IN" className={`${display.variable} ${body.variable}`} suppressHydrationWarning>
      <head>
        {/*
          Sets data-ccy from the currency cookie before the first paint, so a
          statically prerendered page shows the visitor's currency with no
          flash and no layout shift. React diffs attributes on the hydration
          root, so this is the mismatch `suppressHydrationWarning` above exists
          to allow. See src/lib/currency.ts.
        */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: CURRENCY_BOOTSTRAP_SCRIPT }} />

        {/*
          Google tag (gtag.js) — one per page, in the head, on every page, which
          is both what Google's instructions say and what their verifier looks
          for. The consent defaults are queued first and deliberately so; see
          src/lib/google-tag.ts for why the gate moved from "do not load" to
          "load denied". No measurement id configured means no tag at all,
          rather than a preview deployment polluting production analytics.
          Under STOREFRONT_CSP_MODE report/enforce it is left out of /admin and
          private customer pages and nonced only with the storefront nonce.
        */}
        {GA_ID && renderGoogleTag && (
          <>
            <script nonce={analyticsNonce} dangerouslySetInnerHTML={{ __html: googleTagBootstrap(GA_ID) }} />
            <script nonce={analyticsNonce} async src={googleTagSrc(GA_ID)} />
          </>
        )}
      </head>
      <body>
        {/* The Dirham sign's outline, once per page; every price's sign points at it (record 117). */}
        <DirhamSignDefs />
        <AppProvider>
          <Header />
          <main id="main">{children}</main>
          <Footer />
          <CookieBanner />
          {/*
            Storefront only: staff screens carry customer PII and are never measured.
            Clarity and PostHog load nothing until measurement consent, need their
            NEXT_PUBLIC_* id or key, and apply the path classes of
            src/lib/unmeasured-paths.ts themselves (analytics plan, O3, O4, D4).
          */}
          <StorefrontOnly>
            <GoogleAnalytics />
            <Clarity />
            <Posthog />
            <AnalyticsIdentity />
          </StorefrontOnly>
          <Toaster />
        </AppProvider>
      </body>
    </html>
  );
}
