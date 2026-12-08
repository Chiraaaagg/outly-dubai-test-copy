import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Release O-R3 of the analytics plan: Microsoft Clarity (O3), PostHog (O4),
 * the account id for GA4 and PostHog (D4), withdrawal clean-up and the
 * consent version bump. Browser globals are small stand-ins: a cookie jar,
 * two Storage objects and a window with a location.
 *
 * All ids below are synthetic.
 */

const posthogLib = vi.hoisted(() => ({ init: vi.fn(), register: vi.fn(), get_property: vi.fn(), get_distinct_id: vi.fn() }));
vi.mock("posthog-js", () => ({ default: posthogLib }));

const consent = await import("@/lib/consent");
const { CONSENT_COOKIE, CONSENT_VERSION, CONSENT_ALL, CONSENT_NONE, getConsent, hasConsent, hasMeasurementConsent, setConsent } = consent;
const paths = await import("@/lib/unmeasured-paths");
const clarity = await import("@/lib/clarity");
const vendors = await import("@/lib/analytics-vendors");
const ph = await import("@/lib/posthog-client");
const identity = await import("@/lib/analytics-identity");
const analytics = await import("@/lib/analytics");

const ACCOUNT_ID = "3f2a9c1e-7b4d-4e8a-9c2f-a1b2c3d4e5f6";
const OTHER_ACCOUNT_ID = "9d8c7b6a-5e4f-4a3b-8c2d-f1e2d3c4b5a6";
const AID = "aid_synthetic_visitor_one";
const CLARITY_ID = "synthclar1";
const POSTHOG_KEY = "phc_SyntheticProjectKeyForUnitTestsOnly";

/* ------------------------------------------------------------------------- */

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
  keys() {
    return [...this.map.keys()];
  }
}

interface FakeScript {
  async?: boolean;
  src?: string;
  attrs: Record<string, string>;
  setAttribute(k: string, v: string): void;
  remove(): void;
}

let jar: Map<string, string>;
let local: MemoryStorage;
let session: MemoryStorage;
let scripts: FakeScript[];
let win: EventTarget & Record<string, unknown> & { location: { pathname: string; href: string; hostname: string; protocol: string } };

function setPath(pathname: string, search = "") {
  win.location.pathname = pathname;
  win.location.href = `https://outlyy.test${pathname}${search}`;
}

function installBrowser(pathname = "/") {
  jar = new Map();
  local = new MemoryStorage();
  session = new MemoryStorage();
  scripts = [];
  const doc = {
    get cookie() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(raw: string) {
      const [pair, ...attrs] = raw.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      if (attrs.some((a) => /max-age\s*=\s*0\s*$/i.test(a.trim()))) jar.delete(name);
      else jar.set(name, pair.slice(eq + 1));
    },
    referrer: "",
    visibilityState: "visible",
    addEventListener: () => {},
    createElement: () => {
      const el: FakeScript = {
        attrs: {},
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        remove() {
          scripts = scripts.filter((s) => s !== el);
        },
      };
      return el;
    },
    head: { appendChild: (el: FakeScript) => scripts.push(el) },
    body: null,
    querySelectorAll: (sel: string) => (sel === "script[data-outlyy-clarity]" ? scripts.filter((s) => "data-outlyy-clarity" in s.attrs) : []),
  };
  win = Object.assign(new EventTarget(), {
    location: { pathname, href: `https://outlyy.test${pathname}`, hostname: "outlyy.test", protocol: "https:" },
    localStorage: local,
    sessionStorage: session,
    innerWidth: 1280,
    setTimeout,
    clearTimeout,
  }) as unknown as typeof win;
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
}

const grant = () => setConsent(CONSENT_ALL);
const consentCookie = (record: object) => encodeURIComponent(JSON.stringify(record));
/** The gtag commands pushed to dataLayer, as plain arrays for comparison. */
const gtagCalls = () => ((win.dataLayer as unknown[] | undefined) ?? []).filter((e) => Object.prototype.toString.call(e) === "[object Arguments]").map((e) => Array.from(e as ArrayLike<unknown>));

function fakePosthog() {
  const calls: { method: string; args: unknown[] }[] = [];
  const record =
    (method: string, ret?: unknown) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      return ret;
    };
  const fake = {
    capture: record("capture"),
    identify: record("identify"),
    reset: record("reset"),
    register: record("register"),
    opt_out_capturing: record("opt_out_capturing"),
    opt_in_capturing: record("opt_in_capturing"),
    set_config: record("set_config"),
    has_opted_out_capturing: () => false,
    get_property: (key: string): unknown => ({} as Record<string, unknown>)[key],
    get_distinct_id: () => "anonymous" as string,
  };
  return { fake, calls, of: (m: string) => calls.filter((c) => c.method === m).map((c) => c.args) };
}

beforeEach(() => {
  installBrowser();
  ph.setPosthogForTests(null);
  identity.resetIdentityForTests();
  clarity.resetClarityForTests();
  posthogLib.init.mockReset();
  posthogLib.register.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------------- */

describe("path classes (plan section 2.7)", () => {
  it.each([
    ["/", "public"],
    ["/activities/desert-safari", "public"],
    ["/tours", "public"],
    ["/login", "public"],
    ["/inquiry", "public"],
    ["/checkout", "sensitive"],
    ["/account/bookings", "sensitive"],
    ["/inquiry/track", "sensitive"],
    ["/inquiry/confirmation", "sensitive"],
    ["/admin", "unmeasured"],
    ["/admin/orders", "unmeasured"],
    ["/t", "unmeasured"],
    ["/booking/OUT-ABCDEFGH", "unmeasured"],
    ["/manage-booking", "unmeasured"],
    ["/voucher/OUT-ABCDEFGH", "unmeasured"],
    ["/tickets/abc", "unmeasured"],
    ["/reviews/abc", "unmeasured"],
  ])("%s is %s", (pathname, cls) => {
    expect(paths.pathClass(pathname)).toBe(cls);
  });

  it("an unmeasured path is cut back to its bare prefix; others are kept", () => {
    expect(paths.measurablePath("/booking/OUT-ABCDEFGH/confirmation")).toBe("/booking");
    expect(paths.measurablePath("/admin/customers/x")).toBe("/admin");
    expect(paths.measurablePath("/activities/desert-safari")).toBe("/activities/desert-safari");
  });
});

describe("CONSENT_VERSION 1 to 2", () => {
  const v1 = { v: 1, measurement: true, marketing: true, at: "2026-11-01T00:00:00.000Z" };

  it("is 2", () => {
    expect(CONSENT_VERSION).toBe(2);
  });

  it("a version 1 record is no decision: banner shows, every switch off, nothing granted", () => {
    jar.set(CONSENT_COOKIE, consentCookie(v1));
    // The banner renders exactly when getConsent() is null (src/components/layout/cookie-banner.tsx).
    expect(getConsent()).toBeNull();
    expect(hasConsent("measurement")).toBe(false);
    expect(hasConsent("marketing")).toBe(false);
    expect(hasMeasurementConsent(consentCookie(v1))).toBe(false);
  });

  it("with a version 1 record nothing is tracked and no identifier is written", () => {
    jar.set(CONSENT_COOKIE, consentCookie(v1));
    const { fake, calls } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    analytics.track("search_submitted", { filters: "desert" });
    expect(calls).toHaveLength(0);
    expect(jar.has("outlyy_aid")).toBe(false);
    expect(win.dataLayer).toBeUndefined();
  });

  it("a new choice is written as version 2 and counts", () => {
    jar.set(CONSENT_COOKIE, consentCookie(v1));
    grant();
    expect(JSON.parse(decodeURIComponent(jar.get(CONSENT_COOKIE)!)).v).toBe(2);
    expect(hasConsent("measurement")).toBe(true);
    expect(hasMeasurementConsent(jar.get(CONSENT_COOKIE))).toBe(true);
  });
});

describe("withdrawal clean-up", () => {
  it("deletes Clarity cookies, PostHog cookies and storage, and the stored account id, and nothing else", () => {
    grant();
    for (const name of ["_clck", "_clsk", "_ga", "_ga_SYNTH0001", "ph_phc_x_posthog", "outlyy_ccy"]) jar.set(name, "1");
    local.setItem("ph_phc_x_posthog", "{}");
    local.setItem("__ph_opt_in_out_phc_x", "1");
    local.setItem("outlyy_uid", ACCOUNT_ID);
    local.setItem("outlyy.cart.v1", "[]");
    session.setItem("ph_phc_x_window_id", "w");
    session.setItem("ph_phc_x_primary_window_exists", "true");

    setConsent(CONSENT_NONE);

    for (const name of ["_clck", "_clsk", "_ga", "_ga_SYNTH0001", "ph_phc_x_posthog", "outlyy_aid", "outlyy_sid"]) expect(jar.has(name), name).toBe(false);
    expect(jar.has("outlyy_ccy")).toBe(true);
    expect(local.keys()).toEqual(["outlyy.cart.v1"]);
    expect(session.keys()).toEqual([]);
  });

  it("keeps measurement storage when only advertising is refused", () => {
    grant();
    local.setItem("ph_phc_x_posthog", "{}");
    setConsent({ measurement: true, marketing: false });
    expect(local.getItem("ph_phc_x_posthog")).toBe("{}");
  });

  it("PostHog is opted out after a reset (reset clears its consent state), stops persisting, and its storage is gone", () => {
    grant();
    const { fake, calls } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    local.setItem("__ph_opt_in_out_phc_x", "0");
    ph.posthogWithdraw();
    expect(calls.map((c) => c.method)).toEqual(["set_config", "reset", "opt_out_capturing"]);
    expect(calls[0].args[0]).toEqual({ disable_persistence: true });
    expect(local.keys()).toEqual([]);
    // Nothing is captured or identified afterwards.
    ph.posthogCapture("search_submitted", { filters: "desert" }, "/search");
    ph.posthogIdentify(ACCOUNT_ID);
    expect(calls).toHaveLength(3);
  });

  it("Clarity: advertising and analytics denied, stopped, tag removed, cookies deleted", () => {
    grant();
    clarity.startClarity(CLARITY_ID);
    jar.set("_clck", "x");
    jar.set("_clsk", "y");
    clarity.withdrawClarity();
    const q = (win.clarity as unknown as { q: ArrayLike<unknown>[] }).q.map((a) => Array.from(a));
    expect(q).toContainEqual(["consentv2", { ad_Storage: "denied", analytics_Storage: "denied" }]);
    expect(q).toContainEqual(["consent", false]);
    expect(q[q.length - 1]).toEqual(["stop"]);
    expect(scripts).toHaveLength(0);
    expect(jar.has("_clck")).toBe(false);
    expect(jar.has("_clsk")).toBe(false);
  });
});

describe("Clarity (O3)", () => {
  it("project id: only a valid id counts, so no id means no tag and no CSP origin", () => {
    expect(vendors.cleanClarityId(CLARITY_ID)).toBe(CLARITY_ID);
    for (const bad of [undefined, "", "  ", "<script>", "abc", "has space1"]) expect(vendors.cleanClarityId(bad)).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", "");
    expect(vendors.clarityProjectId()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_CLARITY_ID", CLARITY_ID);
    expect(vendors.clarityProjectId()).toBe(CLARITY_ID);
  });

  it("runs only with an id, measurement consent and a public page", () => {
    expect(clarity.shouldRunClarity(CLARITY_ID, true, "/activities/desert-safari")).toBe(true);
    expect(clarity.shouldRunClarity(null, true, "/")).toBe(false);
    expect(clarity.shouldRunClarity(CLARITY_ID, false, "/")).toBe(false);
    for (const p of ["/checkout", "/account", "/inquiry/track", "/inquiry/confirmation", "/admin", "/booking/OUT-ABCDEFGH", "/t", "/tickets/x", "/reviews/x", "/manage-booking", "/voucher/x"]) {
      expect(clarity.shouldRunClarity(CLARITY_ID, true, p), p).toBe(false);
    }
  });

  it("queues consent v2 (analytics granted, advertising denied) before the tag, and loads the tag once", () => {
    clarity.startClarity(CLARITY_ID);
    const q = (win.clarity as unknown as { q: ArrayLike<unknown>[] }).q;
    expect(Object.prototype.toString.call(q[0])).toBe("[object Arguments]");
    expect(Array.from(q[0])).toEqual(["consentv2", { ad_Storage: "denied", analytics_Storage: "granted" }]);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(`https://www.clarity.ms/tag/${CLARITY_ID}`);
    expect(scripts[0].async).toBe(true);
    clarity.startClarity(CLARITY_ID);
    expect(scripts).toHaveLength(1);
  });

  it("stops on a page it must not see and resumes on a public one", () => {
    clarity.startClarity(CLARITY_ID);
    clarity.stopClarity();
    expect(clarity.clarityState()).toBe("stopped");
    clarity.startClarity(CLARITY_ID);
    const q = (win.clarity as unknown as { q: ArrayLike<unknown>[] }).q.map((a) => Array.from(a));
    expect(q).toContainEqual(["stop"]);
    expect(q[q.length - 1]).toEqual(["start"]);
    expect(scripts).toHaveLength(1);
  });

  it("never runs the advertising signal as granted", () => {
    expect(clarity.clarityConsentSignals(true).ad_Storage).toBe("denied");
    expect(clarity.clarityConsentSignals(false).ad_Storage).toBe("denied");
  });
});

describe("PostHog (O4)", () => {
  it("key: only a phc_ project key counts", () => {
    expect(vendors.cleanPosthogKey(POSTHOG_KEY)).toBe(POSTHOG_KEY);
    for (const bad of [undefined, "", "phc_", "phx_SyntheticProjectKeyForUnitTests", "phc_short"]) expect(vendors.cleanPosthogKey(bad)).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    expect(vendors.posthogKey()).toBeNull();
  });

  it("initialises only with a key, measurement consent and a measured page", () => {
    expect(ph.shouldInitPosthog(POSTHOG_KEY, true, "/")).toBe(true);
    expect(ph.shouldInitPosthog(POSTHOG_KEY, true, "/checkout")).toBe(true);
    expect(ph.shouldInitPosthog(null, true, "/")).toBe(false);
    expect(ph.shouldInitPosthog(POSTHOG_KEY, false, "/")).toBe(false);
    for (const p of ["/admin", "/booking/OUT-ABCDEFGH", "/t", "/tickets/x", "/reviews/x", "/manage-booking", "/voucher/x"]) expect(ph.shouldInitPosthog(POSTHOG_KEY, true, p), p).toBe(false);
  });

  it("config: EU host, no external scripts, identified-only profiles, no replay, masked autocapture, aid as distinct id", () => {
    const c = ph.posthogConfig(AID);
    expect(c.api_host).toBe("https://eu.i.posthog.com");
    expect(c.disable_external_dependency_loading).toBe(true);
    expect(c.advanced_disable_flags).toBe(true);
    expect(c.person_profiles).toBe("identified_only");
    expect(c.persistence).toBe("localStorage");
    expect(c.bootstrap).toEqual({ distinctID: AID });
    expect(c.disable_session_recording).toBe(true);
    expect(c.disable_surveys).toBe(true);
    expect(c.mask_all_text).toBe(true);
    expect(c.mask_all_element_attributes).toBe(true);
    expect(c.autocapture).toEqual({ dom_event_allowlist: ["click"], element_allowlist: ["a", "button"] });
    expect(c.capture_pageview).toBe("history_change");
    expect(c.capture_heatmaps).toBe(false);
    expect(typeof c.before_send).toBe("function");
    expect(ph.posthogConfig(undefined).bootstrap).toBeUndefined();
  });

  it("nothing is loaded or initialised without consent, even if init is asked for", async () => {
    await ph.initPosthog(POSTHOG_KEY, AID);
    expect(posthogLib.init).not.toHaveBeenCalled();
    expect(ph.posthogInstance()).toBeNull();
  });

  it("with consent: init with the config, aid registered, and capture works straight away (no wait on remote config)", async () => {
    grant();
    const inst = await ph.initPosthog(POSTHOG_KEY, AID);
    expect(inst).toBe(posthogLib);
    expect(posthogLib.init).toHaveBeenCalledTimes(1);
    expect(posthogLib.init.mock.calls[0][0]).toBe(POSTHOG_KEY);
    expect(posthogLib.init.mock.calls[0][1]).toMatchObject({ api_host: "https://eu.i.posthog.com", bootstrap: { distinctID: AID } });
    expect(posthogLib.register).toHaveBeenCalledWith({ aid: AID });
    await ph.initPosthog(POSTHOG_KEY, AID);
    expect(posthogLib.init).toHaveBeenCalledTimes(1);
  });

  it("track() sends our event name with the GA4 allow-list only, never page views, server events or PII", () => {
    grant();
    setPath("/activities/desert-safari");
    const { fake, of } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    analytics.track("add_to_cart", { activity_slug: "desert-safari", value: 250, currency: "AED", booking_reference: "OUT-ABCDEFGH", email: "someone@example.com", name: "Jane" });
    analytics.track("page_view", { page_type: "adp" });
    analytics.track("booking_confirmed", { value: 1, currency: "AED" });
    const captured = of("capture");
    expect(captured).toHaveLength(1);
    expect(captured[0][0]).toBe("add_to_cart");
    expect(captured[0][1]).toMatchObject({ value: 250, currency: "AED", event_source: "browser", items: [{ item_id: "desert-safari", quantity: 1 }] });
    const sent = JSON.stringify(captured);
    for (const pii of ["OUT-ABCDEFGH", "someone@example.com", "Jane"]) expect(sent).not.toContain(pii);
  });

  it("track() sends nothing to PostHog without consent or on an unmeasured page", () => {
    const { fake, calls } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    analytics.track("search_submitted", { filters: "desert" });
    grant();
    setPath("/booking/OUT-ABCDEFGH");
    analytics.track("search_submitted", { filters: "desert" });
    expect(calls).toHaveLength(0);
  });

  describe("before_send", () => {
    const ev = (event: string, properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ uuid: "u", event, properties, ...extra });
    const run = (e: ReturnType<typeof ev>, pathname: string, consented = true) => ph.filterPosthogEvent(e as never, { pathname, consented });

    it("drops everything without consent at send time", () => {
      expect(run(ev("$pageview"), "/", false)).toBeNull();
      expect(run(ev("add_to_cart", { event_source: "browser" }), "/", false)).toBeNull();
    });

    it("drops everything on unmeasured pages", () => {
      for (const p of ["/booking/OUT-ABCDEFGH", "/admin/orders", "/t", "/reviews/x"]) {
        expect(run(ev("add_to_cart", { event_source: "browser" }), p), p).toBeNull();
        expect(run(ev("$identify", {}), p), p).toBeNull();
      }
    });

    it("on sensitive pages keeps only our own events and the sign-in merge; no autocapture, heatmaps or page views", () => {
      for (const p of ["/checkout", "/account/profile", "/inquiry/track", "/inquiry/confirmation"]) {
        for (const auto of ["$pageview", "$pageleave", "$autocapture", "$rageclick", "$dead_click", "$$heatmap", "$copy_autocapture"]) {
          expect(run(ev(auto, { event_source: "browser" }), p), `${p} ${auto}`).toBeNull();
        }
        expect(run(ev("checkout_started", { event_source: "browser" }), p)).not.toBeNull();
        expect(run(ev("$identify"), p)).not.toBeNull();
      }
    });

    it("keeps autocapture and page views on public pages", () => {
      expect(run(ev("$autocapture"), "/")).not.toBeNull();
      expect(run(ev("$pageview"), "/activities/desert-safari")).not.toBeNull();
    });

    it("scrubs ?email=, ?reference= and ?token= from every URL property, in $set and $set_once too", () => {
      const dirty = "https://outlyy.test/search?q=desert&email=someone%40example.com&reference=OUT-ABCDEFGH&token=abc&utm_source=google#frag";
      const out = run(
        ev("$pageview", { $current_url: dirty, $referrer: dirty, $initial_current_url: dirty, $session_entry_url: dirty }, { $set: { $current_url: dirty }, $set_once: { $initial_current_url: dirty, $initial_referrer: dirty } }),
        "/search",
      )!;
      const json = JSON.stringify(out);
      for (const bad of ["email", "someone", "reference", "OUT-ABCDEFGH", "token", "frag"]) expect(json).not.toContain(bad);
      expect(out.properties.$current_url).toBe("https://outlyy.test/search?q=desert&utm_source=google");
      expect(out.$set_once?.$initial_referrer).toBe("https://outlyy.test/search?q=desert&utm_source=google");
    });

    it("cuts booking links out of autocaptured element data", () => {
      const out = run(
        ev("$autocapture", {
          $elements_chain: 'a.btn:attr__href="/booking/OUT-ABCDEFGH?result=success"href="/booking/OUT-ABCDEFGH?result=success"nth-child="1";div:attr__href="https://outlyy.test/voucher/OUT-ABCDEFGH"',
          $elements_chain_href: "/booking/OUT-ABCDEFGH",
          $external_click_url: "mailto:someone@example.com",
          $elements: [{ tag_name: "a", attr__href: "/booking/OUT-ABCDEFGH", href: "/booking/OUT-ABCDEFGH" }],
        }),
        "/cart",
      )!;
      const json = JSON.stringify(out);
      for (const bad of ["OUT-ABCDEFGH", "someone", "result=success"]) expect(json).not.toContain(bad);
      expect(out.properties.$elements_chain_href).toBe("/booking");
      expect(out.properties.$external_click_url).toBeUndefined();
      expect(out.properties.$elements_chain).toContain('attr__href="/booking"href="/booking"');
      expect(out.properties.$elements_chain).toContain('attr__href="https://outlyy.test/voucher"');
      expect(ph.scrubHref("/activities/desert-safari?date=x")).toBe("/activities/desert-safari");
      expect(ph.scrubHref("tel:000")).toBeUndefined();
    });

    it("cuts an unmeasured path in a URL or pathname property back to its bare prefix", () => {
      const out = run(ev("$pageview", { $prev_pageview_pathname: "/booking/OUT-ABCDEFGH", $referrer: "https://outlyy.test/voucher/OUT-ABCDEFGH?x=1", $pathname: "/" }), "/")!;
      expect(out.properties.$prev_pageview_pathname).toBe("/booking");
      expect(out.properties.$referrer).toBe("https://outlyy.test/voucher");
      expect(out.properties.$pathname).toBe("/");
    });
  });

  it("the live hook reads consent and the path at send time", async () => {
    grant();
    await ph.initPosthog(POSTHOG_KEY, AID);
    const hook = posthogLib.init.mock.calls[0][1].before_send as (cr: unknown) => unknown;
    setPath("/");
    expect(hook({ uuid: "u", event: "$pageview", properties: {} })).not.toBeNull();
    setPath("/admin");
    expect(hook({ uuid: "u", event: "$pageview", properties: {} })).toBeNull();
    setPath("/");
    setConsent(CONSENT_NONE);
    expect(hook({ uuid: "u", event: "$pageview", properties: {} })).toBeNull();
  });
});

describe("account id for GA4 and PostHog (D4)", () => {
  const signIn = () => jar.set("outlyy_customer", "1");
  const fetchReturning = (value: unknown) => vi.fn(async () => value);

  it("identifies only the opaque account id, never an email or phone", () => {
    expect(ph.cleanCustomerId(ACCOUNT_ID)).toBe(ACCOUNT_ID);
    for (const bad of ["someone@example.com", "+00 phone", "Jane Doe", "", null, 42, `${ACCOUNT_ID}x`]) expect(ph.cleanCustomerId(bad)).toBeNull();
    const { fake, of } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    grant();
    ph.posthogIdentify("someone@example.com");
    ph.posthogIdentify(ACCOUNT_ID);
    expect(of("identify")).toEqual([[ACCOUNT_ID]]);
  });

  it("without measurement consent: no lookup, no user_id, no identify", async () => {
    signIn();
    const fetchId = fetchReturning(ACCOUNT_ID);
    const { fake, calls } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    await identity.syncAnalyticsIdentity(fetchId);
    expect(fetchId).not.toHaveBeenCalled();
    expect(gtagCalls()).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(local.getItem("outlyy_uid")).toBeNull();
  });

  it("with consent and a sign-in: GA4 user_id and PostHog identify get the id, as gtag arguments objects", async () => {
    grant();
    signIn();
    const { fake, of } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    const fetchId = fetchReturning(ACCOUNT_ID);
    await identity.syncAnalyticsIdentity(fetchId);
    expect(gtagCalls()).toContainEqual(["set", { user_id: ACCOUNT_ID }]);
    expect(gtagCalls()).toContainEqual(["set", "user_properties", { customer_type: "account" }]);
    for (const e of (win.dataLayer as unknown[]) ?? []) expect(Array.isArray(e)).toBe(false);
    expect(of("identify")).toEqual([[ACCOUNT_ID]]);
    expect(local.getItem("outlyy_uid")).toBe(ACCOUNT_ID);
    // Later pages use the stored id: no second request.
    await identity.syncAnalyticsIdentity(fetchId);
    expect(fetchId).toHaveBeenCalledTimes(1);
  });

  it("a lookup that returns anything but a UUID sets nothing", async () => {
    grant();
    signIn();
    await identity.syncAnalyticsIdentity(fetchReturning("someone@example.com"));
    expect(gtagCalls().filter((c) => c[0] === "set")).toEqual([]);
    expect(local.getItem("outlyy_uid")).toBeNull();
  });

  it("identify resets an earlier account still in PostHog's storage before switching to the new one", () => {
    grant();
    const { fake, calls } = fakePosthog();
    const stored: Record<string, unknown> = { $user_state: "identified", aid: AID };
    fake.get_property = (k: string) => stored[k];
    fake.get_distinct_id = () => OTHER_ACCOUNT_ID;
    ph.setPosthogForTests(fake as never);
    ph.posthogIdentify(ACCOUNT_ID);
    expect(calls.map((c) => c.method)).toEqual(["reset", "register", "identify"]);
    expect(calls[0].args).toEqual([{ bootstrap: { distinctID: AID } }]);
    expect(calls[2].args).toEqual([ACCOUNT_ID]);
  });

  it("an identify asked for before PostHog has loaded is applied right after init", async () => {
    grant();
    signIn();
    await identity.syncAnalyticsIdentity(fetchReturning(ACCOUNT_ID));
    const identify = vi.fn();
    Object.assign(posthogLib, { identify });
    await ph.initPosthog(POSTHOG_KEY, AID);
    expect(identify).toHaveBeenCalledWith(ACCOUNT_ID);
  });

  it("sign-out (hint gone) clears user_id, the stored id and the PostHog identity, keeping aid as the anonymous id", async () => {
    grant();
    signIn();
    const { fake, of } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    await identity.syncAnalyticsIdentity(fetchReturning(ACCOUNT_ID));
    jar.delete("outlyy_customer");
    await identity.syncAnalyticsIdentity(fetchReturning(ACCOUNT_ID));
    expect(gtagCalls()).toContainEqual(["set", { user_id: null }]);
    expect(gtagCalls()).toContainEqual(["set", "user_properties", { customer_type: null }]);
    expect(local.getItem("outlyy_uid")).toBeNull();
    const aid = jar.get("outlyy_aid");
    expect(of("reset")).toEqual([[{ bootstrap: { distinctID: aid } }]]);
    expect(of("register").at(-1)).toEqual([{ aid }]);
  });

  it("a fresh sign-in looks the id up again and switches to the new account", async () => {
    grant();
    signIn();
    const { fake, of } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    await identity.syncAnalyticsIdentity(fetchReturning(ACCOUNT_ID));
    await identity.syncAnalyticsIdentity(fetchReturning(OTHER_ACCOUNT_ID), { refresh: true });
    expect(local.getItem("outlyy_uid")).toBe(OTHER_ACCOUNT_ID);
    expect(of("identify")).toEqual([[ACCOUNT_ID], [OTHER_ACCOUNT_ID]]);
    expect(gtagCalls()).toContainEqual(["set", { user_id: OTHER_ACCOUNT_ID }]);
  });

  it("a new page load never trusts the stored id: it asks the server, and resets an earlier account first", async () => {
    grant();
    signIn();
    // Left by an earlier account on this device; the sign-in event fired before the listener existed.
    local.setItem("outlyy_uid", OTHER_ACCOUNT_ID);
    const { fake, of } = fakePosthog();
    ph.setPosthogForTests(fake as never);
    const fetchId = fetchReturning(ACCOUNT_ID);
    await identity.syncAnalyticsIdentity(fetchId);
    expect(fetchId).toHaveBeenCalledTimes(1);
    expect(of("identify")).toEqual([[ACCOUNT_ID]]);
    expect(gtagCalls()).not.toContainEqual(["set", { user_id: OTHER_ACCOUNT_ID }]);
    expect(gtagCalls()).toContainEqual(["set", { user_id: ACCOUNT_ID }]);
    expect(local.getItem("outlyy_uid")).toBe(ACCOUNT_ID);
  });

  it("does nothing on an unmeasured page", async () => {
    grant();
    signIn();
    setPath("/booking/OUT-ABCDEFGH");
    const fetchId = fetchReturning(ACCOUNT_ID);
    await identity.syncAnalyticsIdentity(fetchId);
    expect(fetchId).not.toHaveBeenCalled();
    expect(gtagCalls()).toEqual([]);
  });

  it("withdrawal deletes the stored id with the rest of the measurement storage", async () => {
    grant();
    signIn();
    await identity.syncAnalyticsIdentity(fetchReturning(ACCOUNT_ID));
    setConsent(CONSENT_NONE);
    identity.clearAnalyticsIdentity();
    expect(local.getItem("outlyy_uid")).toBeNull();
    expect(gtagCalls()).toContainEqual(["set", { user_id: null }]);
  });
});
