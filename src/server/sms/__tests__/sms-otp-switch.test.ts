import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Security audit L10: the SMS code switch `SMS_OTP_ENABLED` (owner decision:
 * MSG91 SMS codes off for now, reversibly).
 *
 *  - Off by default; only the exact string "true" turns it on.
 *  - Off with an MSG91 provider configured: the registry reports `sms_off`,
 *    no MSG91 adapter or widget config exists, /login hides the phone option,
 *    the phone code routes refuse with NOT_CONFIGURED before any rate-limit
 *    row, challenge or send, and checkout / recovery offer the email code.
 *  - Off: FEATURE_VERIFIED_INQUIRIES is ignored (fail safe), so inquiries are
 *    never blocked on a phone code that cannot be sent.
 *  - On: exactly the behaviour before the switch existed.
 *  - SMS_PROVIDER=log (development and tests) is never "switched off".
 *  - next.config.mjs inlines it for the browser, where the MSG91 widget is
 *    configured only while it is on.
 *
 * No database: the db module is replaced, and the rate limiter throws if it is
 * ever reached, which proves the refusals come first.
 */

vi.mock("@/server/lib/db", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("no database in this suite"); } }),
  TX_OPTIONS: {},
}));
vi.mock("@/server/lib/rate-limit", () => ({
  enforceRateLimit: vi.fn(async () => {
    throw new Error("the rate limiter must not be reached while SMS codes are switched off");
  }),
  rateLimit: vi.fn(async () => {
    throw new Error("the rate limiter must not be reached while SMS codes are switched off");
  }),
}));

const { smsOtpEnabled, smsOtpPublicFlag } = await import("@/lib/sms-otp-switch.mjs");
const { assertBootEnv, env, resetEnvCache } = await import("@/server/lib/env");
const registry = await import("@/server/sms/registry");
const { customerAuthService } = await import("@/server/services/customer-auth.service");
const { codeChannelsAvailable, contactVerificationService, deliveryReady, phoneCodesAvailable } = await import("@/server/services/contact-verification.service");
const { inquiryNeedsVerification, verifiedInquiriesEnforced } = await import("@/server/services/inquiry.service");

const RATE_LIMITER_REACHED = "the rate limiter must not be reached while SMS codes are switched off";
const SYNTHETIC_ID = "01936b2e-7c00-7000-8000-000000000001";

/** Synthetic, unit-only widget values: nothing here is a real credential, and egress is blocked. */
function stubWidgetProvider() {
  vi.stubEnv("SMS_PROVIDER", "msg91_widget");
  vi.stubEnv("MSG91_AUTH_KEY", ["unit", "only", "not", "a", "key"].join("-"));
  vi.stubEnv("NEXT_PUBLIC_MSG91_WIDGET_ID", "unit-widget-id");
  vi.stubEnv("NEXT_PUBLIC_MSG91_WIDGET_TOKEN", "unit-widget-token");
}

function stubServerProvider() {
  vi.stubEnv("SMS_PROVIDER", "msg91");
  vi.stubEnv("MSG91_AUTH_KEY", ["unit", "only", "not", "a", "key"].join("-"));
  vi.stubEnv("MSG91_SENDER_ID", "UNITXX");
  vi.stubEnv("MSG91_TEMPLATE_ID_OTP", "unit-template");
}

function reload() {
  resetEnvCache();
  registry.resetSmsAdapterCache();
}

beforeEach(() => {
  vi.stubEnv("APP_ENV", "development");
  vi.stubEnv("SMS_OTP_ENABLED", undefined);
  vi.stubEnv("SMS_PROVIDER", undefined);
  vi.stubEnv("FEATURE_CUSTOMER_AUTH", undefined);
  vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", undefined);
  vi.stubEnv("CUSTOMER_SUPABASE_AUTH_ENABLED", undefined);
  reload();
});

afterEach(() => {
  vi.unstubAllEnvs();
  reload();
});

describe("the shared normaliser (src/lib/sms-otp-switch.mjs)", () => {
  it('is on only for exactly "true"', () => {
    expect(smsOtpEnabled("true")).toBe(true);
    for (const v of [undefined, "", "false", "1", "TRUE", "True", " true", "yes", "on"]) expect(smsOtpEnabled(v), String(v)).toBe(false);
  });

  it('gives the browser "on" or "off"', () => {
    expect(smsOtpPublicFlag("true")).toBe("on");
    expect(smsOtpPublicFlag(undefined)).toBe("off");
    expect(smsOtpPublicFlag("1")).toBe("off");
  });
});

describe("env SMS_OTP_ENABLED", () => {
  it("defaults to off", () => {
    expect(env().SMS_OTP_ENABLED).toBe(false);
  });

  it('is on only for "true"', () => {
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(env().SMS_OTP_ENABLED).toBe(true);
    vi.stubEnv("SMS_OTP_ENABLED", "1");
    reload();
    expect(env().SMS_OTP_ENABLED).toBe(false);
  });
});

describe("SMS registry", () => {
  it("default (SMS_PROVIDER=log, switch off) is the log adapter, never 'switched off'", () => {
    expect(registry.smsMode()).toBe("log");
    expect(registry.smsOtpSwitchedOff()).toBe(false);
    expect(registry.smsAdapter().provider).toBe("log");
  });

  it("widget configured but switched off: sms_off, no widget config, not a real provider", () => {
    stubWidgetProvider();
    reload();
    expect(registry.smsOtpSwitchedOff()).toBe(true);
    expect(registry.smsMode()).toBe("sms_off");
    expect(registry.widgetConfig()).toBeUndefined();
    expect(registry.isWidgetMode()).toBe(false);
    expect(registry.hasRealSmsProvider()).toBe(false);
  });

  it("widget configured and switched on: exactly as before", () => {
    stubWidgetProvider();
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(registry.smsOtpSwitchedOff()).toBe(false);
    expect(registry.smsMode()).toBe("msg91_widget");
    expect(registry.widgetConfig()).toMatchObject({ widgetId: "unit-widget-id", tokenAuth: "unit-widget-token" });
    expect(registry.isWidgetMode()).toBe(true);
    expect(registry.hasRealSmsProvider()).toBe(true);
  });

  it("server-owned MSG91 switched off: sms_off and the log adapter, so nothing can reach a phone", () => {
    stubServerProvider();
    reload();
    expect(registry.smsMode()).toBe("sms_off");
    expect(registry.smsAdapter().provider).toBe("log");
  });

  it("server-owned MSG91 switched on: the MSG91 adapter, as before", () => {
    stubServerProvider();
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(registry.smsMode()).toBe("msg91");
    expect(registry.smsAdapter().provider).toBe("msg91");
  });
});

describe("customer sign-in while switched off", () => {
  it("/login does not offer the phone, even with FEATURE_CUSTOMER_AUTH forced on", () => {
    stubWidgetProvider();
    vi.stubEnv("FEATURE_CUSTOMER_AUTH", "true");
    reload();
    expect(customerAuthService.options().phone).toBe(false);
  });

  it("the phone option comes back when switched on (outside production, as before)", () => {
    stubWidgetProvider();
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(customerAuthService.options().phone).toBe(true);
  });

  it("POST /api/auth/otp/request refuses with NOT_CONFIGURED before any rate limit, challenge or send", async () => {
    stubServerProvider();
    reload();
    await expect(customerAuthService.requestOtp({ phone: "9876543210", countryCode: "+91", ip: "203.0.113.7" })).rejects.toMatchObject({ status: 503, code: "NOT_CONFIGURED" });
  });

  it("POST /api/auth/otp/widget refuses with NOT_CONFIGURED before any rate limit or provider call", async () => {
    stubWidgetProvider();
    reload();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(customerAuthService.verifyWidget({ accessToken: "x".repeat(32), ip: "203.0.113.7" })).rejects.toMatchObject({ status: 503, code: "NOT_CONFIGURED" });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("POST /api/auth/otp/verify refuses with NOT_CONFIGURED before any rate limit or code lookup", async () => {
    for (const stub of [stubServerProvider, stubWidgetProvider]) {
      stub();
      reload();
      await expect(customerAuthService.verifyOtp({ challengeId: SYNTHETIC_ID, code: "123456", ip: "203.0.113.7" })).rejects.toMatchObject({
        status: 503,
        code: "NOT_CONFIGURED",
        message: expect.stringContaining("SMS sign-in codes"),
      });
    }
  });

  it("POST /api/auth/otp/verify reaches its rate limit again when switched on (as before)", async () => {
    stubServerProvider();
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    await expect(customerAuthService.verifyOtp({ challengeId: SYNTHETIC_ID, code: "123456", ip: "203.0.113.7" })).rejects.toThrow(RATE_LIMITER_REACHED);
  });
});

describe("checkout and booking recovery while switched off", () => {
  it("phone codes cannot be delivered in any environment; email remains", () => {
    stubWidgetProvider();
    reload();
    expect(deliveryReady("phone")).toBe(false);
    expect(phoneCodesAvailable()).toBe(false);
    expect(deliveryReady("email")).toBe(true);
    expect(codeChannelsAvailable()).toEqual(["email"]);
  });

  it("outside production with SMS_PROVIDER=log both channels stay available (dev and tests unchanged)", () => {
    expect(codeChannelsAvailable()).toEqual(["phone", "email"]);
  });

  const phoneStart = {
    quoteId: SYNTHETIC_ID,
    channel: "phone" as const,
    contact: "+919876543210",
    owner: { kind: "guest" as const, guestSessionId: SYNTHETIC_ID },
    ip: "203.0.113.7",
  };

  it("contactVerificationService.start for a phone refuses with NOT_CONFIGURED before any rate limit", async () => {
    for (const stub of [stubServerProvider, stubWidgetProvider]) {
      stub();
      reload();
      await expect(contactVerificationService.start(phoneStart)).rejects.toMatchObject({
        status: 503,
        code: "NOT_CONFIGURED",
        message: expect.stringContaining("Phone verification"),
      });
    }
  });

  it("contactVerificationService.start for a phone reaches its rate limits again when switched on (as before)", async () => {
    stubServerProvider();
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    await expect(contactVerificationService.start(phoneStart)).rejects.toThrow(RATE_LIMITER_REACHED);
  });
});

describe("FEATURE_VERIFIED_INQUIRIES fails safe while switched off", () => {
  const guest = null;
  const signedInWithoutPhone = { phoneE164: null };

  it("is ignored while switched off: no inquiry needs a phone code", () => {
    for (const stub of [stubWidgetProvider, stubServerProvider]) {
      stub();
      vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", "true");
      reload();
      expect(env().FEATURE_VERIFIED_INQUIRIES).toBe(true);
      expect(verifiedInquiriesEnforced()).toBe(false);
      expect(inquiryNeedsVerification(verifiedInquiriesEnforced(), guest)).toBe(false);
      expect(inquiryNeedsVerification(verifiedInquiriesEnforced(), signedInWithoutPhone)).toBe(false);
    }
  });

  it("is honoured when switched on, exactly as before", () => {
    stubWidgetProvider();
    vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", "true");
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(verifiedInquiriesEnforced()).toBe(true);
    expect(inquiryNeedsVerification(verifiedInquiriesEnforced(), guest)).toBe(true);
    expect(inquiryNeedsVerification(verifiedInquiriesEnforced(), signedInWithoutPhone)).toBe(true);
    expect(inquiryNeedsVerification(verifiedInquiriesEnforced(), { phoneE164: "+919876543210" })).toBe(false);
  });

  it("is honoured with SMS_PROVIDER=log (never switched off), and off stays off", () => {
    vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", "true");
    reload();
    expect(verifiedInquiriesEnforced()).toBe(true);
    vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", undefined);
    reload();
    expect(verifiedInquiriesEnforced()).toBe(false);
    stubWidgetProvider();
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(verifiedInquiriesEnforced()).toBe(false);
  });
});

describe("boot warnings", () => {
  it("flags the inquiry phone gate while SMS codes are switched off", () => {
    stubWidgetProvider();
    vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", "true");
    reload();
    const warning = assertBootEnv().find((p) => p.startsWith("FEATURE_VERIFIED_INQUIRIES is on but SMS_OTP_ENABLED is off"));
    expect(warning).toContain("the flag is ignored");
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(assertBootEnv().some((p) => p.startsWith("FEATURE_VERIFIED_INQUIRIES is on"))).toBe(false);
  });

  it("flags a production /login with no sign-in method while switched off", () => {
    const noMethod = "SMS_OTP_ENABLED is off and CUSTOMER_SUPABASE_AUTH_ENABLED is off";
    stubWidgetProvider();
    vi.stubEnv("APP_ENV", "production");
    reload();
    expect(assertBootEnv().some((p) => p.startsWith(noMethod))).toBe(true);
    vi.stubEnv("SMS_OTP_ENABLED", "true");
    reload();
    expect(assertBootEnv().some((p) => p.startsWith(noMethod))).toBe(false);
    vi.stubEnv("SMS_OTP_ENABLED", undefined);
    vi.stubEnv("APP_ENV", "development");
    reload();
    expect(assertBootEnv().some((p) => p.startsWith(noMethod))).toBe(false);
  });

  it("says nothing new for the default SMS_PROVIDER=log", () => {
    vi.stubEnv("FEATURE_VERIFIED_INQUIRIES", "true");
    reload();
    expect(assertBootEnv().some((p) => p.includes("SMS_OTP_ENABLED"))).toBe(false);
  });
});

describe("next.config.mjs inlines the switch for the browser", () => {
  async function inlined(raw: string | undefined): Promise<string | undefined> {
    vi.stubEnv("SMS_OTP_ENABLED", raw);
    vi.resetModules();
    const { default: config } = await import("../../../../next.config.mjs");
    return config.env?.NEXT_PUBLIC_SMS_OTP_ENABLED;
  }

  it('is "off" by default and for anything but "true"', async () => {
    expect(await inlined(undefined)).toBe("off");
    expect(await inlined("1")).toBe("off");
    expect(await inlined("true")).toBe("on");
  });
});

describe("the browser widget (src/lib/msg91-widget.ts)", () => {
  async function configuredWith(flag: string | undefined): Promise<boolean> {
    vi.stubEnv("NEXT_PUBLIC_SMS_OTP_ENABLED", flag);
    vi.stubEnv("NEXT_PUBLIC_MSG91_WIDGET_ID", "unit-widget-id");
    vi.stubEnv("NEXT_PUBLIC_MSG91_WIDGET_TOKEN", "unit-widget-token");
    vi.resetModules();
    const { widgetConfigured } = await import("@/lib/msg91-widget");
    return widgetConfigured();
  }

  it("is never configured while the switch is off, even with its id and token set", async () => {
    expect(await configuredWith(undefined)).toBe(false);
    expect(await configuredWith("off")).toBe(false);
  });

  it("is configured again when the switch is on", async () => {
    expect(await configuredWith("on")).toBe(true);
  });

  it("refuses to load while off, so no MSG91 script is ever requested", async () => {
    vi.stubEnv("NEXT_PUBLIC_SMS_OTP_ENABLED", "off");
    vi.stubEnv("NEXT_PUBLIC_MSG91_WIDGET_ID", "unit-widget-id");
    vi.stubEnv("NEXT_PUBLIC_MSG91_WIDGET_TOKEN", "unit-widget-token");
    vi.resetModules();
    const { loadWidget, preloadWidget } = await import("@/lib/msg91-widget");
    expect(() => preloadWidget()).not.toThrow();
    await expect(loadWidget()).rejects.toThrow("widget_not_configured");
  });
});
