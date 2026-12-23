import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Storefront CSP rollout flag STOREFRONT_CSP_MODE (security audit M2,
 * docs/security/csp-storefront-plan.md). The owner's decision is full dynamic +
 * nonce, dropping 'unsafe-inline' from the storefront script-src, gated by a
 * three-state flag that is OFF by default.
 *
 *  - off (default): exactly today — storefront keeps 'self' 'unsafe-inline',
 *    no nonce, no report-only header.
 *  - report: enforcing policy unchanged (still 'unsafe-inline'); the nonce +
 *    'strict-dynamic' policy ships as Content-Security-Policy-Report-Only.
 *  - enforce: the nonce + 'strict-dynamic' policy is enforced, no 'unsafe-inline'.
 *
 * Admin and development are never affected by the flag.
 */

vi.mock("@/lib/catalog/server", () => ({ getActivities: async () => [], getCategories: async () => [] }));

const { allowsStorefrontNonce, buildCsp, edgePolicy, proxy } = await import("@/proxy");
const { STOREFRONT_NONCE_HEADER, storefrontCspMode } = await import("@/lib/csp-mode");

const base = { isProd: true, nonce: "bm9uY2U=", analyticsConfigured: false, otpWidgetConfigured: false } as const;

function directive(csp: string, name: string): string[] {
  const d = csp.split("; ").find((x) => x.startsWith(`${name} `));
  return d ? d.split(" ").slice(1) : [];
}

describe("storefrontCspMode()", () => {
  it("accepts the three modes and fails safe to off", () => {
    expect(storefrontCspMode("off")).toBe("off");
    expect(storefrontCspMode("report")).toBe("report");
    expect(storefrontCspMode("enforce")).toBe("enforce");
    for (const v of [undefined, "", "ENFORCE", "on", "true", "report ", "1"]) expect(storefrontCspMode(v)).toBe("off");
  });
});

describe("edgePolicy storefront CSP modes", () => {
  it("off (default) keeps today's policy: 'unsafe-inline', no nonce, no report-only", () => {
    const p = edgePolicy({ ...base, pathname: "/" });
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(p.reportOnlyCsp).toBeNull();
    expect(p.headers["Content-Security-Policy-Report-Only"]).toBeUndefined();
    // explicit off is identical to the default
    expect(edgePolicy({ ...base, pathname: "/", storefrontCspMode: "off" }).csp).toBe(p.csp);
  });

  it("enforce drops 'unsafe-inline' for a per-request nonce + 'strict-dynamic'", () => {
    const p = edgePolicy({ ...base, pathname: "/", storefrontCspMode: "enforce" });
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'"]);
    expect(directive(p.csp, "script-src")).not.toContain("'unsafe-inline'");
    // style-src legitimately keeps 'unsafe-inline' (unchanged by M2)
    expect(directive(p.csp, "style-src")).toContain("'unsafe-inline'");
    expect(p.reportOnlyCsp).toBeNull();
    expect(p.headers["Content-Security-Policy-Report-Only"]).toBeUndefined();
  });

  it("report keeps the enforcing policy on 'unsafe-inline' and adds the nonce policy report-only", () => {
    const p = edgePolicy({ ...base, pathname: "/", storefrontCspMode: "report" });
    // enforcing policy is unchanged from off
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    // report-only carries the nonce policy with no 'unsafe-inline'
    expect(p.reportOnlyCsp).not.toBeNull();
    expect(directive(p.reportOnlyCsp!, "script-src")).toEqual(["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'"]);
    expect(p.headers["Content-Security-Policy-Report-Only"]).toBe(p.reportOnlyCsp);
    // report-only has no report-uri (no collection endpoint in the app yet)
    expect(p.reportOnlyCsp!).not.toMatch(/report-uri|report-to/);
    // every other directive matches the enforcing policy
    const strip = (c: string) => c.split("; ").filter((d) => !d.startsWith("script-src ")).join("; ");
    expect(strip(p.reportOnlyCsp!)).toBe(strip(p.csp));
  });

  it("report-only keeps the GA / OTP host sources the enforcing policy has", () => {
    const p = edgePolicy({ ...base, pathname: "/activities/x", storefrontCspMode: "report", analyticsConfigured: true, otpWidgetConfigured: true });
    expect(p.reportOnlyCsp!).toMatch(/https:\/\/\*\.googletagmanager\.com/);
    expect(p.reportOnlyCsp!).toMatch(/verify\.msg91\.com/);
  });

  it("private customer pages drop 'unsafe-inline' under enforce too (same root layout)", () => {
    const p = edgePolicy({ ...base, pathname: "/booking/OUT-10000017", storefrontCspMode: "enforce" });
    expect(p.isPrivateCustomer).toBe(true);
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'"]);
  });

  it.each(["report", "enforce"] as const)("admin is unaffected by mode %s and never gets a report-only header", (mode) => {
    const p = edgePolicy({ ...base, pathname: "/admin/orders", storefrontCspMode: mode });
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'"]);
    expect(p.reportOnlyCsp).toBeNull();
    expect(p.csp).toBe(buildCsp("'self' 'nonce-bm9uY2U=' 'strict-dynamic'", true, false, false));
  });

  it.each(["off", "report", "enforce"] as const)("development keeps eval and ignores mode %s", (mode) => {
    const p = edgePolicy({ ...base, isProd: false, pathname: "/", storefrontCspMode: mode });
    expect(directive(p.csp, "script-src")).toEqual(["'self'", "'unsafe-inline'", "'unsafe-eval'"]);
    expect(p.reportOnlyCsp).toBeNull();
  });
});

// MED-1 (final review): the Google tag must not get a usable nonce on /admin or
// a private customer page. x-nonce is set on every page (on /admin it IS the
// admin nonce), so the tag reads a separate storefront-only header instead.
describe("allowsStorefrontNonce()", () => {
  it.each(["report", "enforce"] as const)("%s: storefront pages yes; admin, private customer, unmeasured and API paths no", (mode) => {
    for (const path of ["/", "/terms", "/activities/desert-safari", "/login", "/maintenance", "/tours"]) {
      expect(allowsStorefrontNonce(path, mode), path).toBe(true);
    }
    for (const path of [
      "/admin",
      "/admin/login",
      "/admin/orders/OUT-10000017",
      "/t",
      "/t/abc",
      "/booking/OUT-10000017",
      "/manage-booking",
      "/voucher/OUT-10000017",
      "/tickets",
      "/tickets/OUT-10000017",
      "/api/health",
      "/api/orders/OUT-10000017",
    ]) {
      expect(allowsStorefrontNonce(path, mode), path).toBe(false);
    }
  });

  it("off: never, on any path", () => {
    for (const path of ["/", "/terms", "/admin", "/booking/OUT-10000017"]) expect(allowsStorefrontNonce(path, "off")).toBe(false);
  });
});

describe("proxy() applies the flag to real responses", () => {
  const saved = {
    app: process.env.APP_ENV,
    mode: process.env.STOREFRONT_CSP_MODE,
    maintenance: process.env.FEATURE_MAINTENANCE_MODE,
    designSystem: process.env.FEATURE_DESIGN_SYSTEM_PAGE,
  };
  const restore = (key: "APP_ENV" | "STOREFRONT_CSP_MODE" | "FEATURE_MAINTENANCE_MODE" | "FEATURE_DESIGN_SYSTEM_PAGE", value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  afterEach(() => {
    restore("APP_ENV", saved.app);
    restore("STOREFRONT_CSP_MODE", saved.mode);
    restore("FEATURE_MAINTENANCE_MODE", saved.maintenance);
    restore("FEATURE_DESIGN_SYSTEM_PAGE", saved.designSystem);
    vi.restoreAllMocks();
  });

  /**
   * The request-side headers Next reads to stamp its own inline scripts with
   * the nonce. NextResponse.next()/rewrite() with a `request.headers` override
   * surfaces every request header on the response as `x-middleware-request-<name>`
   * (and lists the overridden keys in `x-middleware-override-headers`); that is
   * the mechanism the proxy uses, so it is what these assertions read.
   */
  const reqHeader = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

  it("off: storefront response keeps 'unsafe-inline' and has no report-only header", async () => {
    process.env.APP_ENV = "production";
    delete process.env.STOREFRONT_CSP_MODE;
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self' 'unsafe-inline'/);
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
  });

  it("enforce: storefront response CSP has a nonce + 'strict-dynamic' and no 'unsafe-inline' in script-src", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "enforce";
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    const csp = res.headers.get("content-security-policy")!;
    const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "))!;
    expect(scriptSrc).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
  });

  it("report: enforcing CSP still has 'unsafe-inline', and a report-only header carries the nonce policy", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "report";
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self' 'unsafe-inline'/);
    const ro = res.headers.get("content-security-policy-report-only")!;
    expect(ro.split("; ").find((d) => d.startsWith("script-src "))!).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
  });

  it("two requests get different nonces in enforce mode", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "enforce";
    const n = async () => /'nonce-([^']+)'/.exec((await proxy(new NextRequest("http://localhost:3000/terms"))).headers.get("content-security-policy")!)?.[1];
    expect(await n()).not.toBe(await n());
  });

  // Finding 4 (review of 95cbd97): assert the REQUEST-side CSP / nonce, not just
  // the response policy. Without the request nonce a dynamic page renders bare
  // inline scripts that the nonce-only response policy blocks (the white screen).

  it("enforce: the REQUEST Content-Security-Policy carries the nonce + 'strict-dynamic'", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "enforce";
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    const reqCsp = reqHeader(res, "content-security-policy")!;
    const reqScriptSrc = reqCsp.split("; ").find((d) => d.startsWith("script-src "))!;
    expect(reqScriptSrc).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
    // only script-src drops 'unsafe-inline'; style-src legitimately keeps it
    expect(reqScriptSrc).not.toContain("'unsafe-inline'");
    // the request policy is the exact enforcing response policy (same nonce)
    expect(reqCsp).toBe(res.headers.get("content-security-policy"));
    // enforce never sets a report-only header on the request
    expect(reqHeader(res, "content-security-policy-report-only")).toBeNull();
  });

  it("report: ONLY the request Content-Security-Policy-Report-Only is set (no enforcing request CSP)", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "report";
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    // the enforcing policy still carries 'unsafe-inline', so Next must NOT read a
    // nonce from the request enforcing header — it is deliberately absent.
    expect(reqHeader(res, "content-security-policy")).toBeNull();
    const reqRo = reqHeader(res, "content-security-policy-report-only")!;
    expect(reqRo.split("; ").find((d) => d.startsWith("script-src "))!).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
  });

  it("enforce: /api paths get no request CSP (page routes only)", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "enforce";
    const res = await proxy(new NextRequest("http://localhost:3000/api/health"));
    expect(reqHeader(res, "content-security-policy")).toBeNull();
    expect(reqHeader(res, "content-security-policy-report-only")).toBeNull();
  });

  it("enforce: the maintenance rewrite carries the request nonce + CSP", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "enforce";
    process.env.FEATURE_MAINTENANCE_MODE = "true";
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    expect(res.headers.get("x-middleware-rewrite")).toMatch(/\/maintenance$/);
    expect(reqHeader(res, "x-nonce")).toBeTruthy();
    const reqCsp = reqHeader(res, "content-security-policy")!;
    expect(reqCsp).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
    expect(reqCsp).toBe(res.headers.get("content-security-policy"));
  });

  it("enforce: the /design-system → /not-found rewrite carries the request nonce + CSP", async () => {
    process.env.APP_ENV = "production";
    process.env.STOREFRONT_CSP_MODE = "enforce";
    delete process.env.FEATURE_DESIGN_SYSTEM_PAGE;
    const res = await proxy(new NextRequest("http://localhost:3000/design-system"));
    expect(res.headers.get("x-middleware-rewrite")).toMatch(/\/not-found$/);
    expect(reqHeader(res, "x-nonce")).toBeTruthy();
    expect(reqHeader(res, "content-security-policy")!).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
  });

  it("off: the maintenance rewrite sets no request CSP (unchanged from today)", async () => {
    process.env.APP_ENV = "production";
    delete process.env.STOREFRONT_CSP_MODE;
    process.env.FEATURE_MAINTENANCE_MODE = "true";
    const res = await proxy(new NextRequest("http://localhost:3000/terms"));
    expect(res.headers.get("x-middleware-rewrite")).toMatch(/\/maintenance$/);
    // off adds only x-nonce (the layout never reads it in off); no request CSP.
    expect(reqHeader(res, "content-security-policy")).toBeNull();
    expect(reqHeader(res, "content-security-policy-report-only")).toBeNull();
    // the response still carries today's enforcing storefront policy
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self' 'unsafe-inline'/);
  });
  describe("storefront-only script nonce (MED-1)", () => {
    const SF = STOREFRONT_NONCE_HEADER;

    it.each(["report", "enforce"] as const)("%s: a storefront page gets it, equal to the page nonce", async (mode) => {
      process.env.APP_ENV = "production";
      process.env.STOREFRONT_CSP_MODE = mode;
      const res = await proxy(new NextRequest("http://localhost:3000/terms"));
      const nonce = reqHeader(res, "x-nonce");
      expect(nonce).toBeTruthy();
      expect(reqHeader(res, SF)).toBe(nonce);
    });

    it.each(["report", "enforce"] as const)("%s: /admin does not get it, while x-nonce (the admin nonce) is still set", async (mode) => {
      process.env.APP_ENV = "production";
      process.env.STOREFRONT_CSP_MODE = mode;
      // /admin/login renders without a session (no redirect), so the request headers are forwarded.
      const res = await proxy(new NextRequest("http://localhost:3000/admin/login"));
      expect(res.headers.get("location")).toBeNull();
      expect(reqHeader(res, "x-nonce")).toBeTruthy();
      expect(reqHeader(res, SF)).toBeNull();
    });

    it.each(["report", "enforce"] as const)("%s: a private customer page does not get it", async (mode) => {
      process.env.APP_ENV = "production";
      process.env.STOREFRONT_CSP_MODE = mode;
      for (const path of ["/booking/OUT-10000017", "/t/abc", "/voucher/OUT-10000017"]) {
        const res = await proxy(new NextRequest(`http://localhost:3000${path}`));
        expect(reqHeader(res, "x-nonce"), path).toBeTruthy();
        expect(reqHeader(res, SF), path).toBeNull();
      }
    });

    it("off: no page gets it", async () => {
      process.env.APP_ENV = "production";
      delete process.env.STOREFRONT_CSP_MODE;
      for (const path of ["/terms", "/admin/login", "/booking/OUT-10000017"]) {
        expect(reqHeader(await proxy(new NextRequest(`http://localhost:3000${path}`)), SF), path).toBeNull();
      }
    });

    it.each(["off", "report", "enforce"] as const)("%s: a client-sent copy is dropped on /admin and private pages", async (mode) => {
      process.env.APP_ENV = "production";
      process.env.STOREFRONT_CSP_MODE = mode;
      for (const path of ["/admin/login", "/booking/OUT-10000017"]) {
        const res = await proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { [SF]: "c3Bvb2Y=" } }));
        expect(reqHeader(res, SF), path).toBeNull();
      }
    });

    it("enforce: a client-sent copy on a storefront page is replaced by the real nonce", async () => {
      process.env.APP_ENV = "production";
      process.env.STOREFRONT_CSP_MODE = "enforce";
      const res = await proxy(new NextRequest("http://localhost:3000/terms", { headers: { [SF]: "c3Bvb2Y=" } }));
      expect(reqHeader(res, SF)).not.toBe("c3Bvb2Y=");
      expect(reqHeader(res, SF)).toBe(reqHeader(res, "x-nonce"));
    });
  });
});
