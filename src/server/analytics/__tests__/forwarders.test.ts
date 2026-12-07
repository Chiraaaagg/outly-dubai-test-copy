import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The forwarder port (analytics plan batch O2, items d, g and h), with the
 * delivery store replaced by an in-memory one that keeps the same
 * claim semantics (a conditional flip of `forwarded_<x>`), `fetch` stubbed
 * and the environment stubbed. Proves: kill switches default off; nothing
 * outside production; browser rows and unlisted names never leave; consent
 * false never leaves; one send per row under concurrent callers; a failed
 * send releases the claim and the sweep retries it; the API secret is never
 * logged. Synthetic values only; network egress is blocked in this project.
 */

type Row = { eventId: string; forwardedGa4: boolean; forwardedPosthog: boolean };

const store = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  ctx: null as null | { analyticsConsent: boolean | null; gaClientId: string | null; gaSessionId: string | null; analyticsAid: string | null; itemCount: number | null },
  pending: [] as unknown[],
  contextReads: 0,
  env: {} as Record<string, unknown>,
}));

vi.mock("@/server/lib/logger", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/server/lib/db", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("no database in this suite"); } }),
  TX_OPTIONS: {},
}));
vi.mock("@/server/repositories/analytics-forward.repo", () => ({
  analyticsForwardRepo: {
    async context() {
      store.contextReads++;
      return store.ctx;
    },
    async claim(eventId: string, column: "forwardedGa4" | "forwardedPosthog") {
      // Yield first, like a database round trip, so concurrent callers really interleave.
      await Promise.resolve();
      const row = store.rows.get(eventId);
      if (!row || row[column]) return false;
      row[column] = true;
      return true;
    },
    async release(eventId: string, column: "forwardedGa4" | "forwardedPosthog") {
      const row = store.rows.get(eventId);
      if (row) row[column] = false;
    },
    async pending(column: "forwardedGa4" | "forwardedPosthog") {
      return (store.pending as { eventId: string }[]).filter((e) => store.rows.get(e.eventId)?.[column] === false);
    },
  },
}));
vi.mock("@/server/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/lib/env")>();
  return { ...real, env: () => ({ ...real.env(), ...store.env }) };
});

const { forwarders, posthogCaptureUrl } = await import("../forwarders");
const { log } = await import("@/server/lib/logger");

const ORDER_ID = "0190a000-0000-7000-8000-0000000000d1";
const INQUIRY_ID = "0190a000-0000-7000-8000-0000000000e1";
const AID = "0190a000-0000-7000-8000-0000000000aa";
const SECRET = ["unit", "only", "mp", "secret"].join("-");
const POSTHOG_KEY = "unit-posthog-key";

function event(over: Record<string, unknown> = {}) {
  return {
    name: "booking_confirmed",
    eventId: `booking_confirmed:${ORDER_ID}`,
    source: "server" as const,
    environment: "production",
    occurredAt: new Date(),
    orderId: ORDER_ID,
    rail: "self_serve",
    valueMinor: 10000n,
    currency: "AED",
    props: { order_reference: "OUT-482913", agent_id: "0190a000-0000-7000-8000-0000000000ab" },
    ...over,
  };
}

function seed(eventId = `booking_confirmed:${ORDER_ID}`) {
  store.rows.set(eventId, { eventId, forwardedGa4: false, forwardedPosthog: false });
}

let fetchMock: ReturnType<typeof vi.fn>;
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
const ga4Calls = () => urls().filter((u) => u.startsWith("https://www.google-analytics.com/mp/collect?"));
const posthogCalls = () => urls().filter((u) => u.startsWith("https://eu.i.posthog.com/"));

beforeEach(() => {
  store.rows.clear();
  store.pending = [];
  store.contextReads = 0;
  store.ctx = { analyticsConsent: true, gaClientId: "1234567890.1700000000", gaSessionId: "1700000123", analyticsAid: AID, itemCount: 1 };
  store.env = {
    APP_ENV: "production",
    ANALYTICS_FORWARD_GA4: true,
    ANALYTICS_FORWARD_POSTHOG: true,
    GA4_API_SECRET: SECRET,
    NEXT_PUBLIC_POSTHOG_KEY: POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
  };
  vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-UNITTEST01");
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(log.warn).mockClear();
  vi.mocked(log.error).mockClear();
  seed();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("kill switches (ANALYTICS_FORWARD_GA4, ANALYTICS_FORWARD_POSTHOG)", () => {
  it("default off in the real environment parser; only the exact string true turns one on", async () => {
    const real = await vi.importActual<typeof import("@/server/lib/env")>("@/server/lib/env");
    for (const [value, expected] of [[undefined, false], ["", false], ["false", false], ["1", false], ["TRUE", false], ["true", true]] as const) {
      vi.stubEnv("ANALYTICS_FORWARD_GA4", value);
      vi.stubEnv("ANALYTICS_FORWARD_POSTHOG", value);
      real.resetEnvCache();
      expect(real.env().ANALYTICS_FORWARD_GA4, String(value)).toBe(expected);
      expect(real.env().ANALYTICS_FORWARD_POSTHOG, String(value)).toBe(expected);
    }
    real.resetEnvCache();
  });

  it("off: nothing is read, claimed or sent, and the adapters report disabled", async () => {
    store.env.ANALYTICS_FORWARD_GA4 = false;
    store.env.ANALYTICS_FORWARD_POSTHOG = false;
    await forwarders.forward(event());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.contextReads).toBe(0);
    expect(store.rows.get(`booking_confirmed:${ORDER_ID}`)).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
    expect(forwarders.list().filter((f) => f.enabled)).toEqual([]);
  });

  it("one switch on sends to that destination only", async () => {
    store.env.ANALYTICS_FORWARD_POSTHOG = false;
    await forwarders.forward(event());
    expect(ga4Calls()).toHaveLength(1);
    expect(posthogCalls()).toHaveLength(0);
  });

  it("on without credentials: disabled", async () => {
    store.env.GA4_API_SECRET = undefined;
    store.env.NEXT_PUBLIC_POSTHOG_KEY = undefined;
    await forwarders.forward(event());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("what may leave", () => {
  it("a consented production purchase goes to GA4 (as purchase) and PostHog once each, and both flags are set", async () => {
    await forwarders.forward(event());
    expect(ga4Calls()).toHaveLength(1);
    expect(posthogCalls()).toEqual(["https://eu.i.posthog.com/i/v0/e/"]);
    const ga = JSON.parse(String((fetchMock.mock.calls.find((c) => String(c[0]).includes("mp/collect"))![1] as RequestInit).body));
    expect(ga.events[0]).toMatchObject({ name: "purchase", params: { transaction_id: ORDER_ID, value: 100, currency: "AED" } });
    expect(ga4Calls()[0]).toContain("measurement_id=G-UNITTEST01");
    expect(store.rows.get(`booking_confirmed:${ORDER_ID}`)).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
  });

  it("request bodies never carry the props (references, agent id)", async () => {
    await forwarders.forward(event());
    for (const c of fetchMock.mock.calls) {
      const body = String((c[1] as RequestInit).body);
      expect(body).not.toContain("OUT-482913");
      expect(body).not.toContain("0190a000-0000-7000-8000-0000000000ab");
    }
  });

  it("inquiry_won and inquiry_lost go to GA4 only", async () => {
    for (const name of ["inquiry_won", "inquiry_lost"]) {
      seed(`${name}-1`);
      await forwarders.forward(event({ name, eventId: `${name}-1`, rail: "assisted", inquiryId: INQUIRY_ID, orderId: name === "inquiry_won" ? ORDER_ID : undefined }));
    }
    expect(ga4Calls()).toHaveLength(2);
    expect(posthogCalls()).toHaveLength(0);
  });

  it("browser rows are never forwarded, whatever their name", async () => {
    await forwarders.forward(event({ source: "client" }));
    await forwarders.forward(event({ source: "client", name: "add_to_cart" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.contextReads).toBe(0);
  });

  it("names outside a forwarder's list are never forwarded (the five verified events, the browser funnel)", async () => {
    for (const name of ["payment_authorized", "payment_captured", "supplier_confirmed", "ticket_ready", "order_partially_fulfilled", "inquiry_submitted", "inquiry_quoted"]) {
      seed(`${name}-1`);
      await forwarders.forward(event({ name, eventId: `${name}-1` }));
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("nothing in non-production: neither a staging row nor a non-production process", async () => {
    await forwarders.forward(event({ environment: "staging" }));
    store.env.APP_ENV = "staging";
    await forwarders.forward(event());
    expect(await forwarders.retryPending()).toEqual({ sent: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("consent snapshot false or missing: nothing claimed or sent", async () => {
    for (const analyticsConsent of [false, null]) {
      store.ctx = { ...store.ctx!, analyticsConsent };
      await forwarders.forward(event());
    }
    store.ctx = null;
    await forwarders.forward(event());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.rows.get(`booking_confirmed:${ORDER_ID}`)).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
  });

  it("GA4 is skipped without a GA client id; PostHog still goes with the aid", async () => {
    store.ctx = { ...store.ctx!, gaClientId: null };
    await forwarders.forward(event());
    expect(ga4Calls()).toHaveLength(0);
    expect(posthogCalls()).toHaveLength(1);
  });
});

describe("delivery: claim, send, release (at most once)", () => {
  it("two concurrent callers for the same row send once per destination", async () => {
    await Promise.all([forwarders.forward(event()), forwarders.forward(event()), forwarders.retryPending()]);
    expect(ga4Calls()).toHaveLength(1);
    expect(posthogCalls()).toHaveLength(1);
  });

  it("a row already claimed is not sent again", async () => {
    store.rows.get(`booking_confirmed:${ORDER_ID}`)!.forwardedGa4 = true;
    await forwarders.forward(event());
    expect(ga4Calls()).toHaveLength(0);
    expect(posthogCalls()).toHaveLength(1);
  });

  it("a failed send (non-2xx or a thrown error) releases the claim; the sweep then sends it", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("mp/collect")) return new Response(null, { status: 500 });
      throw new TypeError("network down (test)");
    });
    await forwarders.forward(event());
    expect(store.rows.get(`booking_confirmed:${ORDER_ID}`)).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });

    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    store.pending = [event()];
    expect(await forwarders.retryPending()).toEqual({ sent: 2, failed: 0 });
    expect(store.rows.get(`booking_confirmed:${ORDER_ID}`)).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    // A second sweep finds nothing left to send.
    fetchMock.mockClear();
    expect(await forwarders.retryPending()).toEqual({ sent: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws, and never logs the API secret or the request URL", async () => {
    fetchMock.mockImplementation(async () => {
      throw new Error(`boom with ${SECRET}`);
    });
    await expect(forwarders.forward(event())).resolves.toBeUndefined();
    const logged = JSON.stringify([...vi.mocked(log.warn).mock.calls, ...vi.mocked(log.error).mock.calls]);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain("api_secret");
  });
});

describe("PostHog host", () => {
  it("uses the configured https origin, else the EU host", () => {
    expect(posthogCaptureUrl("https://eu.i.posthog.com")).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl("https://eu.i.posthog.com/")).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl(undefined)).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl("http://eu.i.posthog.com")).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl("not a url")).toBe("https://eu.i.posthog.com/i/v0/e/");
  });
});
