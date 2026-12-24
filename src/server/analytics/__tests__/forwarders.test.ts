import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The forwarder port (analytics plan batch O2, items d, g and h), with the
 * delivery store replaced by an in-memory one that keeps the same
 * claim semantics (a conditional flip of `forwarded_<x>`), `fetch` stubbed
 * and the environment stubbed. Proves: kill switches default off; nothing
 * outside production; browser rows and unlisted names never leave; consent
 * false never leaves; one send per row under concurrent callers; only a send
 * that certainly did not deliver releases the claim (a timeout keeps it);
 * only a failure the connector reported is retried at once, at most
 * `FORWARD_CONNECT_ATTEMPTS` attempts, and nothing after a connection is;
 * the destinations of one row are sent to in parallel;
 * the sweep stops at its time budget; PostHog events carry a deterministic
 * uuid; only EU PostHog hosts; the API secret is never logged. Synthetic
 * values only; network egress is blocked in this project. `undici`'s fetch
 * is routed to the stubbed global `fetch`; the real undici transport is
 * covered against loopback servers in `forwarders-transport.test.ts`.
 */

type Row = { eventId: string; forwardedGa4: boolean; forwardedPosthog: boolean };

const store = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  ctx: null as null | { analyticsConsent: boolean | null; gaClientId: string | null; gaSessionId: string | null; analyticsAid: string | null; itemCount: number | null },
  pending: [] as unknown[],
  contextReads: 0,
  env: {} as Record<string, unknown>,
}));

vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: (input: string, init?: RequestInit) => globalThis.fetch(input, init),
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
    async pending(column: "forwardedGa4" | "forwardedPosthog", _names: string[], _since: Date, _env: string, limit: number) {
      return (store.pending as { eventId: string }[]).filter((e) => store.rows.get(e.eventId)?.[column] === false).slice(0, limit);
    },
  },
}));
vi.mock("@/server/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/lib/env")>();
  return { ...real, env: () => ({ ...real.env(), ...store.env }) };
});

const { forwarders, posthogCaptureUrl, posthogEventUuid, __forwardersForTest } = await import("../forwarders");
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
  vi.mocked(log.info).mockClear();
  // No pause between connect attempts, so retries run in microseconds.
  __forwardersForTest.setConnectTiming(undefined, 0);
  seed();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  __forwardersForTest.setTimeoutMs();
  __forwardersForTest.setConnectTiming();
});

const EMPTY = { sent: 0, failed: 0, unknown: 0, deferred: 0 };
const warned = (key: string) => vi.mocked(log.warn).mock.calls.filter((c) => c[0] === key);
const informed = (key: string) => vi.mocked(log.info).mock.calls.filter((c) => c[0] === key);
const netError = (code: string) => new TypeError("fetch failed (test)", { cause: Object.assign(new Error(`${code} (test)`), { code }) });
/** A network error as the real agent reports it when its connector failed (no byte of the request written). */
const connectError = (code: string) => __forwardersForTest.markConnectPhase(netError(code));
const flags = (eventId = `booking_confirmed:${ORDER_ID}`) => store.rows.get(eventId);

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
    expect(await forwarders.retryPending()).toEqual(EMPTY);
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

  it("a send that certainly failed (non-2xx, or connection refused) releases the claim; the sweep then sends it", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("mp/collect")) return new Response(null, { status: 500 });
      throw new TypeError("fetch failed (test)", { cause: Object.assign(new Error("connect (test)"), { code: "ECONNREFUSED" }) });
    });
    await forwarders.forward(event());
    expect(flags()).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
    expect(warned("analytics.forward_rejected")).toHaveLength(1);
    expect(warned("analytics.forward_not_sent")).toHaveLength(1);
    // A refused code that did not come through the connector is released, not retried at once; a non-2xx answer neither.
    expect(posthogCalls()).toHaveLength(1);
    expect(ga4Calls()).toHaveLength(1);
    fetchMock.mockClear();

    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    store.pending = [event()];
    expect(await forwarders.retryPending()).toEqual({ ...EMPTY, sent: 2 });
    expect(store.rows.get(`booking_confirmed:${ORDER_ID}`)).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    // A second sweep finds nothing left to send.
    fetchMock.mockClear();
    expect(await forwarders.retryPending()).toEqual(EMPTY);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a hung request is aborted by the timeout and the claim is kept: it may have landed, so it is never repeated", async () => {
    __forwardersForTest.setTimeoutMs(20);
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init!.signal!;
          signals.push(signal);
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    await forwarders.forward(event());
    expect(signals).toHaveLength(2);
    expect(signals.every((sig) => sig.aborted)).toBe(true);
    expect(flags()).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    expect(warned("analytics.forward_unknown").map((c) => (c[1] as { error: string }).error)).toEqual(["TimeoutError", "TimeoutError"]);

    // The sweep does not pick them up again.
    store.pending = [event()];
    fetchMock.mockClear();
    expect(await forwarders.retryPending()).toEqual(EMPTY);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("every address refused (an AggregateError cause): not sent, released; one attempt that got further: unknown, kept", async () => {
    const refusedEverywhere = () =>
      new TypeError("fetch failed (test)", {
        cause: Object.assign(new AggregateError([Object.assign(new Error("v6 (test)"), { code: "ENETUNREACH" }), Object.assign(new Error("v4 (test)"), { code: "ECONNREFUSED" })], "all refused (test)"), { code: "ECONNREFUSED" }),
      });
    fetchMock.mockImplementation(async () => {
      throw refusedEverywhere();
    });
    await forwarders.forward(event());
    expect(flags()).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
    expect(warned("analytics.forward_not_sent")).toHaveLength(2);

    fetchMock.mockImplementation(async () => {
      throw new TypeError("fetch failed (test)", {
        cause: Object.assign(new AggregateError([Object.assign(new Error("v6 (test)"), { code: "ECONNREFUSED" }), Object.assign(new Error("v4 (test)"), { code: "ECONNRESET" })], "mixed (test)"), { code: "ECONNREFUSED" }),
      });
    });
    await forwarders.forward(event());
    expect(flags()).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    expect(warned("analytics.forward_unknown").map((c) => (c[1] as { code: string }).code)).toEqual(["ECONNRESET", "ECONNRESET"]);
  });

  it("a reset after connecting keeps the claim too (outcome unknown), and is never retried", async () => {
    fetchMock.mockImplementation(async () => {
      throw new TypeError("fetch failed (test)", { cause: Object.assign(new Error("socket (test)"), { code: "ECONNRESET" }) });
    });
    await forwarders.forward(event());
    expect(flags()).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    expect(posthogCalls()).toHaveLength(1);
    expect(ga4Calls()).toHaveLength(1);
  });

  it("a connect that stalls past the connect timeout is retried at once and delivered once", async () => {
    let posthogAttempts = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("posthog") && ++posthogAttempts < 3) throw connectError("UND_ERR_CONNECT_TIMEOUT");
      return new Response(null, { status: 204 });
    });
    await forwarders.forward(event());
    expect(posthogCalls()).toHaveLength(3);
    expect(ga4Calls()).toHaveLength(1);
    expect(flags()).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    expect(informed("analytics.forward_connect_retry").map((c) => c[1])).toEqual([
      { forwarder: "posthog", code: "UND_ERR_CONNECT_TIMEOUT", attempt: 1 },
      { forwarder: "posthog", code: "UND_ERR_CONNECT_TIMEOUT", attempt: 2 },
    ]);
    expect(warned("analytics.forward_not_sent")).toHaveLength(0);
    expect(warned("analytics.forward_unknown")).toHaveLength(0);
  });

  it("the retries are bounded: still not connected after the last attempt is not sent, released for the sweep", async () => {
    const { FORWARD_CONNECT_ATTEMPTS } = await import("../forwarders");
    fetchMock.mockImplementation(async () => {
      throw connectError("UND_ERR_CONNECT_TIMEOUT");
    });
    await forwarders.forward(event());
    expect(FORWARD_CONNECT_ATTEMPTS).toBe(3);
    expect(posthogCalls()).toHaveLength(FORWARD_CONNECT_ATTEMPTS);
    expect(ga4Calls()).toHaveLength(FORWARD_CONNECT_ATTEMPTS);
    expect(flags()).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
    // The two destinations run in parallel, so their log lines may interleave.
    expect(warned("analytics.forward_not_sent").map((c) => c[1])).toEqual(
      expect.arrayContaining([
        { forwarder: "posthog", code: "UND_ERR_CONNECT_TIMEOUT", attempts: 3 },
        { forwarder: "ga4", code: "UND_ERR_CONNECT_TIMEOUT", attempts: 3 },
      ]),
    );
    expect(warned("analytics.forward_not_sent")).toHaveLength(2);
  });

  it("a not-connected code that did not come through the connector is released at once, without a retry", async () => {
    fetchMock.mockImplementation(async () => {
      throw netError("UND_ERR_CONNECT_TIMEOUT");
    });
    await forwarders.forward(event());
    expect(posthogCalls()).toHaveLength(1);
    expect(ga4Calls()).toHaveLength(1);
    expect(flags()).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
    expect(informed("analytics.forward_connect_retry")).toHaveLength(0);
    expect(warned("analytics.forward_not_sent")).toHaveLength(2);
  });

  it("one row's destinations are sent to in parallel, so a slow one never delays the other", async () => {
    let inFlight = 0;
    let most = 0;
    fetchMock.mockImplementation(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      return new Response(null, { status: 204 });
    });
    await forwarders.forward(event());
    expect(most).toBe(2);
    expect(posthogCalls()).toHaveLength(1);
    expect(ga4Calls()).toHaveLength(1);
    expect(flags()).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
  });

  it("nothing after a connection is retried: header or body timeout, socket closed, abort", async () => {
    for (const code of ["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_ABORTED"]) {
      seed();
      fetchMock.mockReset();
      fetchMock.mockImplementation(async () => {
        throw netError(code);
      });
      await forwarders.forward(event());
      expect(fetchMock, code).toHaveBeenCalledTimes(2);
      expect(flags(), code).toMatchObject({ forwardedGa4: true, forwardedPosthog: true });
    }
    expect(informed("analytics.forward_connect_retry")).toHaveLength(0);
  });

  it("a connect failure, then a refused answer: the claim is released after one answer, without a further attempt", async () => {
    let attempts = 0;
    fetchMock.mockImplementation(async () => {
      if (++attempts === 1) throw connectError("ECONNREFUSED");
      return new Response(null, { status: 503 });
    });
    store.env.ANALYTICS_FORWARD_GA4 = false;
    await forwarders.forward(event());
    expect(posthogCalls()).toHaveLength(2);
    expect(flags()).toMatchObject({ forwardedPosthog: false });
    expect(warned("analytics.forward_rejected")).toHaveLength(1);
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

describe("sweep time budget", () => {
  it("stops claiming once the budget is spent and reports the rest as deferred", async () => {
    store.env.ANALYTICS_FORWARD_POSTHOG = false;
    const rows = [1, 2, 3, 4, 5].map((n) => event({ eventId: `booking_confirmed:row-${n}` }));
    for (const r of rows) seed(r.eventId);
    store.pending = rows;
    // Each send takes 4 seconds; with a 10-second budget a fourth row is never claimed.
    let t = 0;
    fetchMock.mockImplementation(async () => {
      t += 4_000;
      return new Response(null, { status: 204 });
    });
    const result = await forwarders.retryPending(new Date(), { budgetMs: 10_000, clock: () => t });
    expect(result).toEqual({ ...EMPTY, sent: 3, deferred: 2 });
    expect(ga4Calls()).toHaveLength(3);
    expect(rows.slice(3).every((r) => flags(r.eventId)!.forwardedGa4 === false)).toBe(true);
  });

  it("splits the budget between destinations, so a slow first one cannot starve the second", async () => {
    const rows = [1, 2, 3].map((n) => event({ eventId: `booking_confirmed:row-${n}` }));
    for (const r of rows) seed(r.eventId);
    store.pending = rows;
    // Each send takes 4 s; budget 10 s. PostHog (first) may use 5 s plus one send in flight, then GA4 gets the rest.
    // Without the split PostHog would take all three rows and GA4 none.
    let t = 0;
    fetchMock.mockImplementation(async () => {
      t += 4_000;
      return new Response(null, { status: 204 });
    });
    const result = await forwarders.retryPending(new Date(), { budgetMs: 10_000, clock: () => t });
    expect(posthogCalls()).toHaveLength(2);
    expect(ga4Calls()).toHaveLength(1);
    expect(result).toEqual({ ...EMPTY, sent: 3, deferred: 3 });
  });

  it("the defaults keep a run well inside the sweep's 60-second maxDuration", async () => {
    const { FORWARD_RETRY_BUDGET_MS, FORWARD_TIMEOUT_MS, FORWARD_CONNECT_TIMEOUT_MS, FORWARD_SEND_MAX_MS, FORWARD_RETRY_LIMIT } = await import("../forwarders");
    // A stalled connect must fail at the connect timeout (retryable), never at the request timeout (unknown).
    expect(FORWARD_CONNECT_TIMEOUT_MS).toBeLessThan(FORWARD_TIMEOUT_MS);
    // Two connect timeouts, 250 + 500 ms of pauses, then one full request timeout.
    expect(FORWARD_SEND_MAX_MS).toBe(9_750);
    expect(FORWARD_RETRY_BUDGET_MS + FORWARD_SEND_MAX_MS).toBeLessThanOrEqual(25_000);
    expect(FORWARD_RETRY_LIMIT).toBeLessThanOrEqual(20);
  });
});

describe("PostHog", () => {
  it("only EU hosts; anything else falls back to the EU host with a warning", () => {
    expect(posthogCaptureUrl("https://eu.i.posthog.com")).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl("https://eu.i.posthog.com/")).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl("https://eu.posthog.com")).toBe("https://eu.posthog.com/i/v0/e/");
    expect(posthogCaptureUrl(undefined)).toBe("https://eu.i.posthog.com/i/v0/e/");
    expect(warned("analytics.posthog_host_refused")).toHaveLength(0);
    for (const bad of ["http://eu.i.posthog.com", "not a url", "https://us.i.posthog.com", "https://eu.i.posthog.com.attacker.test", "https://proxy.example.test", "https://eu.i.posthog.com:8443"]) {
      expect(posthogCaptureUrl(bad), bad).toBe("https://eu.i.posthog.com/i/v0/e/");
    }
    expect(warned("analytics.posthog_host_refused")).toHaveLength(6);
  });

  it("uuidv5 matches the RFC 4122 reference value", async () => {
    const { uuidv5 } = await import("@/server/lib/ids");
    expect(uuidv5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
  });

  it("each event carries a deterministic uuid (UUID v5 of our event id), the same on every send", async () => {
    await forwarders.forward(event());
    store.rows.get(`booking_confirmed:${ORDER_ID}`)!.forwardedPosthog = false;
    await forwarders.forward(event());
    const bodies = fetchMock.mock.calls.filter((c) => String(c[0]).includes("posthog")).map((c) => JSON.parse(String((c[1] as RequestInit).body)));
    expect(bodies).toHaveLength(2);
    expect(bodies[0].uuid).toBe(posthogEventUuid(`booking_confirmed:${ORDER_ID}`));
    expect(bodies[1].uuid).toBe(bodies[0].uuid);
    expect(bodies[0].uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(posthogEventUuid("booking_confirmed:other")).not.toBe(bodies[0].uuid);
  });
});
