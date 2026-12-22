import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Microsoft Clarity and PostHog CSP origins (analytics plan, O3 and O4):
 *
 *  - each vendor's origins appear only when its id or key is configured;
 *  - only on measured storefront pages: never /admin, never an unmeasured
 *    path (order and voucher pages, /t, reviews), never /api;
 *  - sensitive storefront pages keep them (PostHog sends explicit events
 *    there; Clarity must be able to resume after a client-side move);
 *  - nothing for Microsoft's advertising host (c.bing.com) or any ad host;
 *  - the report-only policy carries the same origins as the enforcing one;
 *  - no other directive changes.
 */

vi.mock("@/lib/catalog/server", () => ({ getActivities: async () => [], getCategories: async () => [] }));

const { buildCsp, edgePolicy, proxy } = await import("@/proxy");

const base = { isProd: true, nonce: "bm9uY2U=", analyticsConfigured: false, otpWidgetConfigured: false } as const;
const both = { clarityConfigured: true, posthogConfigured: true } as const;

const SYNTH_CLARITY = "synthclar1";
const SYNTH_POSTHOG = "phc_SyntheticProjectKeyForUnitTestsOnly";

function directive(csp: string, name: string): string[] {
  const d = csp.split("; ").find((x) => x.startsWith(`${name} `));
  return d ? d.split(" ").slice(1) : [];
}

const CLARITY = /clarity\.ms/;
const POSTHOG = /posthog\.com/;
const VENDOR = /clarity\.ms|posthog\.com|bing\.com/;

describe("buildCsp with Clarity and PostHog", () => {
  const off = buildCsp("'self' 'unsafe-inline'", true, false, false);
  const clarity = buildCsp("'self' 'unsafe-inline'", true, false, false, false, { clarity: true });
  const posthog = buildCsp("'self' 'unsafe-inline'", true, false, false, false, { posthog: true });
  const on = buildCsp("'self' 'unsafe-inline'", true, false, false, false, { clarity: true, posthog: true });

  it("adds nothing by default", () => {
    expect(off).not.toMatch(VENDOR);
    expect(buildCsp("'self' 'unsafe-inline'", true, false, false, false, {})).toBe(off);
  });

  it("Clarity adds its tag and collector hosts to script-src, img-src and connect-src", () => {
    expect(directive(clarity, "script-src")).toEqual(["'self'", "'unsafe-inline'", "https://www.clarity.ms", "https://*.clarity.ms"]);
    expect(directive(clarity, "img-src")).toEqual(["'self'", "data:", "blob:", "https:", "https://*.clarity.ms"]);
    expect(directive(clarity, "connect-src")).toEqual(["'self'", "https://*.clarity.ms"]);
    expect(clarity).not.toMatch(POSTHOG);
  });

  it("PostHog adds only the EU ingestion and assets hosts to connect-src (it is bundled: no script host)", () => {
    expect(directive(posthog, "connect-src")).toEqual(["'self'", "https://eu.i.posthog.com", "https://eu-assets.i.posthog.com"]);
    expect(directive(posthog, "script-src")).toEqual(directive(off, "script-src"));
    expect(directive(posthog, "img-src")).toEqual(directive(off, "img-src"));
    expect(posthog).not.toMatch(CLARITY);
    expect(posthog).not.toMatch(/us\.i\.posthog|app\.posthog/);
  });

  it("never allows Microsoft's advertising host, any ad host, eval or a bare wildcard", () => {
    expect(on).not.toMatch(/bing\.com|doubleclick|googlesyndication/);
    expect(on).not.toMatch(/'unsafe-eval'/);
    for (const name of ["script-src", "img-src", "connect-src"]) {
      const added = directive(on, name).filter((v) => !directive(off, name).includes(v));
      for (const v of added) expect(v, `${name} ${v}`).toMatch(/^https:\/\/(www\.clarity\.ms|\*\.clarity\.ms|eu\.i\.posthog\.com|eu-assets\.i\.posthog\.com)$/);
    }
  });

  it("changes no other directive", () => {
    const strip = (csp: string) =>
      csp
        .split("; ")
        .filter((d) => !/^(script-src|img-src|connect-src) /.test(d))
        .join("; ");
    expect(strip(on)).toBe(strip(off));
    for (const name of ["default-src", "style-src", "font-src", "frame-ancestors", "base-uri", "form-action", "object-src"]) {
      expect(directive(on, name).join(" "), name).not.toMatch(VENDOR);
    }
    expect(on).not.toMatch(/frame-src/);
  });
});

describe("edgePolicy vendor boundaries", () => {
  it("public storefront pages allow each vendor only when configured", () => {
    const page = "/activities/desert-safari";
    expect(edgePolicy({ ...base, pathname: page }).csp).not.toMatch(VENDOR);
    const c = edgePolicy({ ...base, pathname: page, clarityConfigured: true }).csp;
    expect(c).toMatch(CLARITY);
    expect(c).not.toMatch(POSTHOG);
    const p = edgePolicy({ ...base, pathname: page, posthogConfigured: true }).csp;
    expect(p).toMatch(POSTHOG);
    expect(p).not.toMatch(CLARITY);
    const cp = edgePolicy({ ...base, pathname: page, ...both }).csp;
    expect(cp).toMatch(CLARITY);
    expect(cp).toMatch(POSTHOG);
  });

  it.each(["/", "/activities", "/checkout", "/account", "/account/bookings", "/inquiry/track", "/inquiry/confirmation", "/login"])(
    "%s (measured storefront page) allows both when configured",
    (pathname) => {
      const csp = edgePolicy({ ...base, pathname, ...both }).csp;
      expect(csp).toMatch(CLARITY);
      expect(csp).toMatch(POSTHOG);
    },
  );

  it.each([
    "/admin",
    "/admin/orders",
    "/t",
    "/t/abc",
    "/booking/confirmation",
    "/booking/OUT-10000017",
    "/manage-booking",
    "/voucher/OUT-10000017",
    "/tickets/OUT-10000017",
    "/reviews/OUT-10000017",
    "/api/orders/OUT-10000017/status",
    "/api",
  ])("%s never allows Clarity or PostHog, even when both are configured", (pathname) => {
    const p = edgePolicy({ ...base, pathname, ...both });
    expect(p.csp).not.toMatch(VENDOR);
    const r = edgePolicy({ ...base, pathname, ...both, storefrontCspMode: "report" });
    expect(r.reportOnlyCsp ?? "").not.toMatch(VENDOR);
  });

  it("the report-only policy carries the same vendor origins as the enforcing one", () => {
    const p = edgePolicy({ ...base, pathname: "/", ...both, storefrontCspMode: "report" });
    expect(p.reportOnlyCsp).not.toBeNull();
    for (const name of ["img-src", "connect-src"]) expect(directive(p.reportOnlyCsp!, name)).toEqual(directive(p.csp, name));
    expect(directive(p.reportOnlyCsp!, "script-src")).toEqual(expect.arrayContaining(["https://www.clarity.ms", "https://*.clarity.ms"]));
  });

  it("enforce mode keeps the nonce and 'strict-dynamic' and adds the vendor hosts after them", () => {
    const p = edgePolicy({ ...base, pathname: "/", ...both, storefrontCspMode: "enforce" });
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'", "https://www.clarity.ms", "https://*.clarity.ms"]);
    expect(directive(p.csp, "script-src")).not.toContain("'unsafe-inline'");
  });
});

describe("proxy reads the two env names", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("opens no vendor origin when neither is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", "");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    expect(res.headers.get("content-security-policy")).not.toMatch(VENDOR);
  });

  it("opens each vendor's origins on a public page when its id or key is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", SYNTH_CLARITY);
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const c = (await proxy(new NextRequest("http://localhost:3000/terms"))).headers.get("content-security-policy") ?? "";
    expect(c).toMatch(CLARITY);
    expect(c).not.toMatch(POSTHOG);
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", "");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", SYNTH_POSTHOG);
    const p = (await proxy(new NextRequest("http://localhost:3000/terms"))).headers.get("content-security-policy") ?? "";
    expect(p).toMatch(POSTHOG);
    expect(p).not.toMatch(CLARITY);
  });

  it("treats a malformed id or key as unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", "<script>");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_");
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    expect(res.headers.get("content-security-policy")).not.toMatch(VENDOR);
  });

  it("never opens them on /admin", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", SYNTH_CLARITY);
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", SYNTH_POSTHOG);
    const res = await proxy(new NextRequest("http://localhost:3000/admin/login"));
    expect(res.headers.get("content-security-policy") ?? "").not.toMatch(VENDOR);
  });
});
