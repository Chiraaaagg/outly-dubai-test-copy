import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Security audit L10: the storefront CSP opens the MSG91 widget and hCaptcha
 * hosts only while SMS codes are switched on (`SMS_OTP_ENABLED=true`) and the
 * widget is configured (`NEXT_PUBLIC_MSG91_WIDGET_ID`). Off, the default,
 * the storefront policy carries none of them; nothing else changes, M2's
 * STOREFRONT_CSP_MODE logic is untouched and /admin never gets them.
 */

vi.mock("@/lib/catalog/server", () => ({ getActivities: async () => [], getCategories: async () => [] }));

const { buildCsp, edgePolicy, proxy } = await import("@/proxy");

const OTP_HOSTS = /msg91\.com|phone91\.com|hcaptcha\.com/;
const SCRIPT_HOSTS = ["https://verify.msg91.com", "https://verify.phone91.com", "https://hcaptcha.com", "https://*.hcaptcha.com"];
const CONNECT_HOSTS = ["https://control.msg91.com", "https://verify.msg91.com", "https://verify.phone91.com", "https://hcaptcha.com", "https://*.hcaptcha.com"];
const HCAPTCHA = ["https://hcaptcha.com", "https://*.hcaptcha.com"];

function directive(csp: string, name: string): string[] {
  const d = csp.split("; ").find((x) => x.startsWith(`${name} `));
  return d ? d.split(" ").slice(1) : [];
}

describe("buildCsp OTP widget hosts", () => {
  const on = buildCsp("'self' 'unsafe-inline'", true, false, true);
  const off = buildCsp("'self' 'unsafe-inline'", true, false, false);

  it("on: MSG91 + hCaptcha in script-src, connect-src, style-src and frame-src", () => {
    expect(directive(on, "script-src")).toEqual(["'self'", "'unsafe-inline'", ...SCRIPT_HOSTS]);
    expect(directive(on, "connect-src")).toEqual(["'self'", ...CONNECT_HOSTS]);
    expect(directive(on, "style-src")).toEqual(["'self'", "'unsafe-inline'", ...HCAPTCHA]);
    expect(directive(on, "frame-src")).toEqual(HCAPTCHA);
  });

  it("off: none of those hosts, and no frame-src at all", () => {
    expect(off).not.toMatch(OTP_HOSTS);
    expect(directive(off, "script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directive(off, "connect-src")).toEqual(["'self'"]);
    expect(directive(off, "style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(off).not.toMatch(/frame-src/);
  });

  it("only those four directives differ between the two states", () => {
    const strip = (csp: string) =>
      csp
        .split("; ")
        .filter((d) => !/^(script-src|connect-src|style-src|frame-src) /.test(d))
        .join("; ");
    expect(strip(on)).toBe(strip(off));
  });
});

describe("proxy() reads SMS_OTP_ENABLED", () => {
  const KEYS = ["APP_ENV", "SMS_OTP_ENABLED", "NEXT_PUBLIC_MSG91_WIDGET_ID", "STOREFRONT_CSP_MODE", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "NEXT_PUBLIC_GA_MEASUREMENT_ID", "NEXT_PUBLIC_GA4_MEASUREMENT_ID"] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function cspFor(path: string, env: { sms?: string; widget?: boolean; mode?: string }) {
    process.env.APP_ENV = "production";
    if (env.sms === undefined) delete process.env.SMS_OTP_ENABLED;
    else process.env.SMS_OTP_ENABLED = env.sms;
    if (env.widget) process.env.NEXT_PUBLIC_MSG91_WIDGET_ID = "unit-widget-id";
    else delete process.env.NEXT_PUBLIC_MSG91_WIDGET_ID;
    if (env.mode === undefined) delete process.env.STOREFRONT_CSP_MODE;
    else process.env.STOREFRONT_CSP_MODE = env.mode;
    // Only the OTP hosts vary here: no Turnstile, no analytics.
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    delete process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
    delete process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID;
    const res = await proxy(new NextRequest(`http://localhost:3000${path}`));
    return { csp: res.headers.get("content-security-policy")!, reportOnly: res.headers.get("content-security-policy-report-only") };
  }

  it("default (switch unset) with the widget configured: no MSG91 or hCaptcha host on the storefront", async () => {
    const { csp } = await cspFor("/login", { widget: true });
    expect(csp).not.toMatch(OTP_HOSTS);
    expect(csp).not.toMatch(/frame-src/);
  });

  it.each(["false", "1", "TRUE", ""])("SMS_OTP_ENABLED=%j counts as off", async (sms) => {
    expect((await cspFor("/inquiry", { sms, widget: true })).csp).not.toMatch(OTP_HOSTS);
  });

  it('SMS_OTP_ENABLED="true" with the widget configured: the hosts are back exactly as before', async () => {
    const { csp } = await cspFor("/login", { sms: "true", widget: true });
    expect(directive(csp, "script-src")).toEqual(["'self'", "'unsafe-inline'", ...SCRIPT_HOSTS]);
    expect(directive(csp, "connect-src")).toEqual(["'self'", ...CONNECT_HOSTS]);
    expect(directive(csp, "style-src")).toEqual(["'self'", "'unsafe-inline'", ...HCAPTCHA]);
    expect(directive(csp, "frame-src")).toEqual(HCAPTCHA);
  });

  it('SMS_OTP_ENABLED="true" without a widget id still opens nothing', async () => {
    expect((await cspFor("/login", { sms: "true", widget: false })).csp).not.toMatch(OTP_HOSTS);
  });

  it("M2 report mode: the report-only policy follows the same switch", async () => {
    const off = await cspFor("/login", { widget: true, mode: "report" });
    expect(off.reportOnly).not.toBeNull();
    expect(off.reportOnly!).not.toMatch(OTP_HOSTS);
    const on = await cspFor("/login", { sms: "true", widget: true, mode: "report" });
    expect(on.reportOnly!).toMatch(/verify\.msg91\.com/);
    expect(on.reportOnly!).toMatch(/hcaptcha\.com/);
  });

  it("/admin never gets the hosts, switch on or off", async () => {
    for (const sms of [undefined, "true"]) {
      const { csp } = await cspFor("/admin/orders", { sms, widget: true });
      expect(csp).not.toMatch(OTP_HOSTS);
      expect(csp).toBe(edgePolicy({ pathname: "/admin/orders", isProd: true, nonce: /'nonce-([^']+)'/.exec(csp)![1], analyticsConfigured: false, otpWidgetConfigured: false }).csp);
    }
  });
});
