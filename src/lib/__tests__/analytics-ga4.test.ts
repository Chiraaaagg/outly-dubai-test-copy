import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GA4 browser bridge (analytics plan, batch O1): the taxonomy-to-GA4 mapping,
 * URL scrubbing, GA id reading, the sign-in event cookie and the bridge
 * inside `track()`.
 */

let consentGranted = true;
vi.mock("@/lib/consent", async (orig) => {
  const real = await orig<typeof import("@/lib/consent")>();
  return { ...real, hasConsent: () => consentGranted };
});

const { toGa4Event } = await import("@/lib/analytics-ga4-map");
const { scrubUrl } = await import("@/lib/url-scrub");
const { clientIdFromGaCookie, sessionIdFromStreamCookie, gaIdsFromCookies, getGaIds } = await import("@/lib/ga-ids");
const analytics = await import("@/lib/analytics");
const { hasMeasurementConsent, CONSENT_VERSION } = await import("@/lib/consent");

const ctx = { pagePath: "/activities/desert-safari" };

describe("toGa4Event", () => {
  it("activity_viewed becomes view_item with an item, value and currency", () => {
    const e = toGa4Event("activity_viewed", { activity_slug: "desert-safari", activity_category: "tours", tier: "A", price: 250, currency: "INR", page_type: "adp" }, ctx);
    expect(e).toEqual({
      name: "view_item",
      params: { items: [{ item_id: "desert-safari", item_category: "tours", item_variant: "A", price: 250 }], value: 250, currency: "INR", page_type: "adp" },
    });
  });

  it("activity_card_viewed (a card click) becomes select_item with the list and index", () => {
    const e = toGa4Event("activity_card_viewed", { activity_slug: "a-b", position: 3, traffic_source: "home_rail" }, ctx);
    expect(e?.name).toBe("select_item");
    expect(e?.params).toMatchObject({ item_list_name: "home_rail", items: [{ item_id: "a-b", index: 3 }] });
  });

  it("page views are left to the Google tag itself", () => {
    expect(toGa4Event("page_view", { page_type: "home" }, ctx)).toBeNull();
    expect(toGa4Event("landing_page_view", { page_type: "home" }, ctx)).toBeNull();
  });

  it("server-only outcomes are never sent from the browser", () => {
    for (const n of ["booking_confirmed", "inquiry_won", "inquiry_lost"] as const) expect(toGa4Event(n, { value: 1, currency: "AED" }, ctx)).toBeNull();
  });

  it("checkout_started is begin_checkout only on the checkout page", () => {
    expect(toGa4Event("checkout_started", { value: 500, currency: "INR", result_count: 2 }, { pagePath: "/checkout" })).toEqual({
      name: "begin_checkout",
      params: { value: 500, currency: "INR", item_count: 2 },
    });
    expect(toGa4Event("checkout_started", { activity_slug: "x", value: 500, currency: "INR" }, ctx)).toBeNull();
  });

  it("inquiry_submitted becomes generate_lead without the reference, date or contact data", () => {
    const e = toGa4Event(
      "inquiry_submitted",
      { inquiry_reference: "INQ-12345", inquiry_source: "cart", item_count: 2, value: 900, currency: "INR", guest_count: 3, selected_date: "2026-12-24", rail: "assisted" },
      ctx,
    );
    expect(e?.name).toBe("generate_lead");
    expect(e?.params).toEqual({ lead_source: "inquiry", value: 900, currency: "INR", item_count: 2, inquiry_source: "cart" });
    expect(JSON.stringify(e)).not.toContain("INQ-12345");
    expect(JSON.stringify(e)).not.toContain("2026-12-24");
  });

  it("whatsapp_initiated drops the booking reference and date", () => {
    const e = toGa4Event("whatsapp_initiated", { whatsapp_context: "booking_help", booking_reference: "OUT-12345674", selected_date: "2026-12-24", page_type: "adp" }, ctx);
    expect(e?.params).toEqual({ cta_location: "adp", whatsapp_context: "booking_help" });
  });

  it("value without a valid currency is not sent", () => {
    expect(toGa4Event("add_to_cart", { activity_slug: "x", value: 10 }, ctx)?.params).not.toHaveProperty("value");
    expect(toGa4Event("add_to_cart", { activity_slug: "x", value: 10, currency: "inr" }, ctx)?.params).not.toHaveProperty("value");
  });

  it("free text never leaves through the generic path", () => {
    const e = toGa4Event("error_shown", { failure_reason: "Cannot read name of Jane Doe", page_type: "route_error", filters: "digest-123" }, ctx);
    expect(e).toEqual({ name: "error_shown", params: { page_type: "route_error" } });
    const coded = toGa4Event("checkout_field_error", { field: "phone", failure_reason: "invalid_phone" }, ctx);
    expect(coded?.params).toEqual({ field: "phone", error_code: "invalid_phone" });
  });

  it("error codes pass only in snake_case form", () => {
    expect(toGa4Event("error_shown", { failure_reason: "OUT-12345674", page_type: "route_error" }, ctx)?.params).not.toHaveProperty("error_code");
    expect(toGa4Event("payment_failed", { failure_reason: "card_declined" }, ctx)?.params).toMatchObject({ error_code: "card_declined" });
  });

  it("long digit runs (phone numbers, references) are dropped from search terms", () => {
    expect(toGa4Event("search_submitted", { filters: "ref 1234567" }, ctx)?.params).not.toHaveProperty("search_term");
    expect(toGa4Event("search_submitted", { filters: "2 day tour" }, ctx)?.params).toMatchObject({ search_term: "2 day tour" });
  });

  it("e-mail-like strings are dropped even on allowed keys", () => {
    expect(toGa4Event("search_submitted", { filters: "me@example.com" }, ctx)?.params).not.toHaveProperty("search_term");
    expect(toGa4Event("search_submitted", { filters: "desert safari" }, ctx)?.params).toMatchObject({ search_term: "desert safari" });
  });

  it("login and sign_up carry only the method", () => {
    expect(toGa4Event("login", { method: "google" }, ctx)).toEqual({ name: "login", params: { method: "google" } });
    expect(toGa4Event("sign_up", { method: "otp", email: "someone@example.com" }, ctx)).toEqual({ name: "sign_up", params: { method: "otp" } });
  });
});

describe("scrubUrl", () => {
  it.each([
    ["https://outlyy.com/inquiry/track?ref=INQ-12345", "https://outlyy.com/inquiry/track"],
    ["https://outlyy.com/login?next=%2Fbooking%2FOUT-1", "https://outlyy.com/login"],
    ["https://outlyy.com/?email=jane%40example.com&utm_source=mail", "https://outlyy.com/?utm_source=mail"],
    ["https://outlyy.com/?token=abc&reference=OUT-1&gclid=g1", "https://outlyy.com/?gclid=g1"],
    ["https://outlyy.com/t#Zk3n0bq8Xr2s9", "https://outlyy.com/t"],
    ["https://outlyy.com/search?q=desert&category=tours&sort=price", "https://outlyy.com/search?q=desert&category=tours&sort=price"],
    ["https://outlyy.com/?utm_content=jane%40example.com", "https://outlyy.com/"],
    ["https://outlyy.com/search?q=1234567&category=tours", "https://outlyy.com/search?category=tours"],
  ])("%s", (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });

  it("refuses non-http and malformed values", () => {
    expect(scrubUrl("javascript:alert(1)")).toBeUndefined();
    expect(scrubUrl("not a url")).toBeUndefined();
    expect(scrubUrl("")).toBeUndefined();
  });

  it("drops user-info", () => {
    expect(scrubUrl("https://user:secret@example.com/x")).toBe("https://example.com/x");
  });
});

describe("GA ids", () => {
  it("parses _ga and both stream cookie formats", () => {
    expect(clientIdFromGaCookie("GA1.1.123456789.1700000000")).toBe("123456789.1700000000");
    expect(clientIdFromGaCookie("garbage")).toBeNull();
    expect(sessionIdFromStreamCookie("GS1.1.1700000123.3.1.1700000200.0.0.0")).toBe("1700000123");
    expect(sessionIdFromStreamCookie("GS2.1.s1700000456$o3$g1$t1700000500$j60$l0$h0")).toBe("1700000456");
    expect(sessionIdFromStreamCookie("XX")).toBeNull();
    expect(gaIdsFromCookies("a=b; _ga=GA1.1.111111.222222; _ga_ABC123=GS2.1.s1700000456$o1", "G-ABC123")).toEqual({ clientId: "111111.222222", sessionId: "1700000456" });
  });

  describe("getGaIds", () => {
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-ABC123");
      consentGranted = true;
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.useRealTimers();
    });

    it("resolves within the timeout when gtag never calls back (ad blocker), falling back to cookies", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("window", { gtag: () => {} });
      vi.stubGlobal("document", { cookie: "_ga=GA1.1.111111.222222" });
      const p = getGaIds(300);
      await vi.advanceTimersByTimeAsync(300);
      await expect(p).resolves.toEqual({ clientId: "111111.222222", sessionId: null });
    });

    it("uses the gtag answer when it arrives", async () => {
      vi.stubGlobal("window", {
        gtag: (_cmd: string, _id: string, field: string, cb: (v: unknown) => void) => cb(field === "client_id" ? "999999.888888" : 1700000777),
      });
      vi.stubGlobal("document", { cookie: "" });
      await expect(getGaIds()).resolves.toEqual({ clientId: "999999.888888", sessionId: "1700000777" });
    });

    it("returns nulls without measurement consent", async () => {
      consentGranted = false;
      vi.stubGlobal("window", { gtag: () => {} });
      vi.stubGlobal("document", { cookie: "_ga=GA1.1.111111.222222" });
      await expect(getGaIds()).resolves.toEqual({ clientId: null, sessionId: null });
    });
  });
});

describe("sign-in event cookie", () => {
  it("parses only the known shapes", () => {
    expect(analytics.parseAuthEvent("login.google")).toEqual({ name: "login", method: "google" });
    expect(analytics.parseAuthEvent("sign_up.otp")).toEqual({ name: "sign_up", method: "otp" });
    expect(analytics.parseAuthEvent("sign_up.evil")).toBeNull();
    expect(analytics.parseAuthEvent("purchase.google")).toBeNull();
    expect(analytics.parseAuthEvent(undefined)).toBeNull();
  });

  it("the server reads measurement consent from the raw cookie", () => {
    const yes = encodeURIComponent(JSON.stringify({ v: CONSENT_VERSION, measurement: true, marketing: false, at: "2026-12-07T00:00:00Z" }));
    const no = encodeURIComponent(JSON.stringify({ v: CONSENT_VERSION, measurement: false, marketing: true, at: "2026-12-07T00:00:00Z" }));
    const old = encodeURIComponent(JSON.stringify({ v: CONSENT_VERSION - 1, measurement: true, marketing: true }));
    expect(hasMeasurementConsent(yes)).toBe(true);
    expect(hasMeasurementConsent(no)).toBe(false);
    expect(hasMeasurementConsent(old)).toBe(false);
    expect(hasMeasurementConsent("{broken")).toBe(false);
    expect(hasMeasurementConsent(undefined)).toBe(false);
  });
});

describe("track() GA4 bridge", () => {
  let cookies: Record<string, string>;
  let gtag: ReturnType<typeof vi.fn>;

  function at(pathname: string, search = "", opts: { gtag?: boolean } = { gtag: true }) {
    const location = { pathname, href: `https://outlyy.com${pathname}${search}`, protocol: "https:" };
    gtag = vi.fn();
    vi.stubGlobal("location", location);
    vi.stubGlobal("window", {
      location,
      innerWidth: 1200,
      dataLayer: [] as Record<string, unknown>[],
      gtag: opts.gtag ? gtag : undefined,
      localStorage: { getItem: () => null },
      addEventListener: () => {},
    });
    vi.stubGlobal("document", {
      addEventListener: () => {},
      referrer: "https://www.google.com/search?q=jane%40example.com",
      get cookie() {
        return Object.entries(cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; ");
      },
      set cookie(v: string) {
        const [pair] = v.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i);
        if (/Max-Age=0/.test(v)) delete cookies[name];
        else cookies[name] = pair.slice(i + 1);
      },
    });
  }

  beforeEach(() => {
    cookies = {};
    consentGranted = true;
    // No collector endpoint: the first-party queue stays idle, only the bridge is under test.
    vi.stubEnv("NEXT_PUBLIC_ANALYTICS_ENDPOINT", "");
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends the mapped event with scrubbed page location and referrer", () => {
    at("/activities/desert-safari", "?ref=INQ-1&utm_source=ig");
    analytics.track("activity_viewed", { activity_slug: "desert-safari", price: 100, currency: "INR" });
    expect(gtag).toHaveBeenCalledTimes(1);
    const [cmd, name, params] = gtag.mock.calls[0];
    expect(cmd).toBe("event");
    expect(name).toBe("view_item");
    expect(params).toMatchObject({
      event_source: "browser",
      page_location: "https://outlyy.com/activities/desert-safari?utm_source=ig",
      page_referrer: "https://www.google.com/search",
      value: 100,
      currency: "INR",
    });
    expect(JSON.stringify(params)).not.toContain("INQ-1");
    expect(JSON.stringify(params)).not.toContain("example.com");
  });

  it("keeps the dataLayer push", () => {
    at("/tours");
    analytics.track("search_submitted", { filters: "dhow" });
    const dl = (globalThis.window as unknown as { dataLayer: Record<string, unknown>[] }).dataLayer;
    expect(dl[0]).toMatchObject({ event: "search_submitted" });
    expect(gtag).toHaveBeenCalledWith("event", "search", expect.objectContaining({ search_term: "dhow" }));
  });

  it("nothing without measurement consent", () => {
    consentGranted = false;
    at("/tours");
    analytics.track("search_submitted", { filters: "dhow" });
    expect(gtag).not.toHaveBeenCalled();
  });

  it("nothing on /admin, unmeasured paths, or when the tag is not on the page", () => {
    at("/admin/orders");
    analytics.track("error_shown", { page_type: "route_error" });
    expect(gtag).not.toHaveBeenCalled();
    at("/reviews/OUT-12345674");
    analytics.track("error_shown", { page_type: "route_error" });
    expect(gtag).not.toHaveBeenCalled();
    at("/tours", "", { gtag: false });
    expect(() => analytics.track("search_submitted", { filters: "dhow" })).not.toThrow();
  });

  it("page views are not double-sent", () => {
    at("/tours");
    analytics.track("page_view", { page_type: "listing" });
    expect(gtag).not.toHaveBeenCalled();
  });

  it("consumeAuthEvent sends login or sign_up once and deletes the cookie", () => {
    at("/account");
    cookies[analytics.AUTH_EVENT_COOKIE] = "sign_up.google";
    analytics.consumeAuthEvent();
    analytics.consumeAuthEvent();
    expect(cookies[analytics.AUTH_EVENT_COOKIE]).toBeUndefined();
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledWith("event", "sign_up", expect.objectContaining({ method: "google" }));
  });

  it("on an unmeasured page the cookie is kept for the next measured page", () => {
    at("/manage-booking");
    cookies[analytics.AUTH_EVENT_COOKIE] = "login.google";
    analytics.consumeAuthEvent();
    expect(cookies[analytics.AUTH_EVENT_COOKIE]).toBe("login.google");
    expect(gtag).not.toHaveBeenCalled();
  });

  it("an unknown cookie value is deleted and sends nothing", () => {
    at("/account");
    cookies[analytics.AUTH_EVENT_COOKIE] = "purchase.google";
    analytics.consumeAuthEvent();
    expect(cookies[analytics.AUTH_EVENT_COOKIE]).toBeUndefined();
    expect(gtag).not.toHaveBeenCalled();
  });
});
