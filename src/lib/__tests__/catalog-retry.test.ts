import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Catalogue read: "retry, then last good" (owner decision, 30 Nov 2026).
 *
 *  - a transient connection failure is retried twice (150 ms, 500 ms), only
 *    after a fast first failure, the retries ending within 1.9 s of the
 *    start; a deadline is never retried; other failures are not retried;
 *  - production: the first attempt has an 8 s deadline; with a last good
 *    copy a slow read is answered from it after 1.9 s and finishes in the
 *    background (kept alive with `after()`); a late success is kept; the
 *    last good copy never steps back to an older one;
 *  - production never serves the fixtures (failed read, unseeded database,
 *    no category rows): the last real snapshot of this instance, gated by
 *    the release switch, else a typed 503 error for the page; a 3 s
 *    cool-down after a failure (cleared by any success), and one shared
 *    read per instance; no deadline and no cool-down during `next build`;
 *  - outside production the fixtures fallback is unchanged (always inquiry),
 *    with a 30 s deadline per attempt.
 *
 * Pure: the database module is replaced and `unstable_cache` passes every
 * call through, so each read reaches the mocked queries.
 */

type Outcome = "ok" | Error;

const state = vi.hoisted(() => ({
  outcomes: [] as Outcome[],
  calls: 0,
  /** Per-call delay before the query answers, in call order; missing means no delay. */
  delays: [] as number[],
  /** Tasks handed to `after()`; `afterThrows` makes it throw as outside a request scope. */
  afterTasks: [] as unknown[],
  afterThrows: false,
  productCount: 1,
  products: null as unknown[] | null,
}));

/** A Prisma-shaped error, without importing the generated client. */
function prismaError(name: string, fields: Record<string, unknown>, message = "Can't reach database server at `pooler.example.test:6543`"): Error {
  return Object.assign(new Error(message), { name, ...fields });
}
const p1001 = () => prismaError("PrismaClientKnownRequestError", { code: "P1001" });

vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn((task: unknown) => {
    if (state.afterThrows) throw new Error("`after` was called outside a request scope");
    state.afterTasks.push(task);
  }),
}));

vi.mock("@/server/lib/db", () => ({
  prisma: {
    product: {
      findMany: vi.fn(async () => {
        state.calls += 1;
        // Outcome and delay are both taken when the call starts, so a slow call keeps its own.
        const delay = state.delays.shift() ?? 0;
        const next = state.outcomes.shift() ?? "ok";
        if (delay) await new Promise((r) => setTimeout(r, delay));
        if (next !== "ok") throw next;
        return state.products ?? [];
      }),
      count: vi.fn(async () => state.productCount),
    },
    category: { findMany: vi.fn(async () => []) },
    productEligibility: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("@/server/lib/logger", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const catalog = await import("../catalog/server");
const { CATALOG_UNAVAILABLE_DIGEST } = await import("../catalog/unavailable");
const { activities: fixtureActivities } = await import("@/lib/data/activities");
const { log } = await import("@/server/lib/logger");
const { resetEnvCache } = await import("@/server/lib/env");
const { isAppError } = await import("@/server/lib/errors");
const { READINESS_RULES_VERSION } = await import("@/server/services/readiness.service");

const { getCatalogSnapshot, CatalogUnavailableError, isTransientDbError, orWhenCatalogUnavailable, resetCatalogReadState, CATALOG_READ_BUDGET_MS, CATALOG_COOL_DOWN_MS, CATALOG_FIRST_ATTEMPT_MS, CATALOG_LAST_GOOD_AFTER_MS } = catalog;

const realProduct = { id: "product-1", slug: fixtureActivities[0].slug, content: fixtureActivities[0], eligibility: null, listingLink: null };

/**
 * Run a read to completion under fake timers. The outcome is captured so a
 * rejection is never left unhandled, with the fake time it settled at
 * (`runAllTimersAsync` also runs abandoned attempts' timers afterwards).
 */
async function read(): Promise<{ value?: Awaited<ReturnType<typeof getCatalogSnapshot>>; error?: unknown; tookMs: number }> {
  const started = Date.now();
  const settled = getCatalogSnapshot().then(
    (value) => ({ value, tookMs: Date.now() - started }),
    (error: unknown) => ({ error, tookMs: Date.now() - started }),
  );
  await vi.runAllTimersAsync();
  return settled;
}

function setEnv(appEnv: "production" | "development") {
  vi.stubEnv("APP_ENV", appEnv);
  resetEnvCache();
}

function retryLogs() {
  return vi.mocked(log.warn).mock.calls.filter(([event]) => event === "catalog.load_retry");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(log.warn).mockClear();
  vi.mocked(log.error).mockClear();
  vi.mocked(log.info).mockClear();
  state.outcomes = [];
  state.calls = 0;
  state.delays = [];
  state.afterTasks = [];
  state.afterThrows = false;
  state.productCount = 1;
  state.products = [realProduct];
  resetCatalogReadState();
  setEnv("development");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("retries", () => {
  it("a read that succeeds first time is not retried", async () => {
    const { value } = await read();
    expect(state.calls).toBe(1);
    expect(value?.source).toBe("db");
    expect(value?.activities.map((a) => a.slug)).toEqual([realProduct.slug]);
    expect(retryLogs()).toEqual([]);
  });

  it("a transient failure is retried once and the retry is logged with the attempt and error code only", async () => {
    state.outcomes = [p1001()];
    const { value } = await read();
    expect(state.calls).toBe(2);
    expect(value?.source).toBe("db");
    expect(retryLogs()).toEqual([["catalog.load_retry", { attempt: 1, errorCode: "P1001" }]]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("two transient failures are retried twice, then the read succeeds", async () => {
    state.outcomes = [p1001(), prismaError("PrismaClientInitializationError", { errorCode: "P1001" })];
    const { value } = await read();
    expect(state.calls).toBe(3);
    expect(value?.source).toBe("db");
    expect(retryLogs().map(([, f]) => f)).toEqual([
      { attempt: 1, errorCode: "P1001" },
      { attempt: 2, errorCode: "P1001" },
    ]);
  });

  it("waits 150 ms, then 500 ms, between attempts", async () => {
    state.outcomes = [p1001(), p1001()];
    const { value, tookMs } = await read();
    expect(value?.source).toBe("db");
    expect(tookMs).toBe(650);
  });

  it("a non-transient failure is not retried", async () => {
    state.outcomes = [prismaError("PrismaClientKnownRequestError", { code: "P2010" }, "Raw query failed")];
    const { value } = await read();
    expect(state.calls).toBe(1);
    expect(retryLogs()).toEqual([]);
    expect(value?.source).toBe("fixtures");
  });

  it("a slow failure is not retried once the budget is spent", async () => {
    state.delays = [1_800];
    state.outcomes = [p1001()];
    const { value } = await read();
    expect(state.calls).toBe(1);
    expect(retryLogs()).toEqual([]);
    expect(value?.source).toBe("fixtures");
  });

  it("concurrent reads share one database read", async () => {
    state.delays = [100];
    const both = Promise.all([getCatalogSnapshot(), getCatalogSnapshot()]);
    await vi.runAllTimersAsync();
    const [a, b] = await both;
    expect(state.calls).toBe(1);
    expect(a.source).toBe("db");
    expect(b.source).toBe("db");
  });

  it("classifies connection failures as transient and everything else as not", () => {
    expect(isTransientDbError(p1001())).toBe(true);
    for (const code of ["P1002", "P1008", "P1017"]) expect(isTransientDbError(prismaError("PrismaClientKnownRequestError", { code }))).toBe(true);
    expect(isTransientDbError(prismaError("PrismaClientInitializationError", { errorCode: "P1001" }))).toBe(true);
    expect(isTransientDbError(prismaError("PrismaClientInitializationError", {}))).toBe(true);
    // A deadline is never retried: its time is spent (review 123b R6).
    expect(isTransientDbError(new catalog.CatalogReadDeadlineError(1_900))).toBe(false);
    expect(isTransientDbError(new Error("Can't reach database server at `host:6543`"))).toBe(true);
    expect(isTransientDbError(prismaError("PrismaClientInitializationError", { errorCode: "P1000" }, "Authentication failed"))).toBe(false);
    expect(isTransientDbError(prismaError("PrismaClientKnownRequestError", { code: "P2002" }, "Unique constraint failed"))).toBe(false);
    expect(isTransientDbError(new TypeError("cannot read properties of undefined"))).toBe(false);
    expect(isTransientDbError(undefined)).toBe(false);
  });
});

describe("outside production", () => {
  it("a final failure serves the fixtures, all inquiry, and says so", async () => {
    state.outcomes = [p1001(), p1001(), p1001()];
    const { value } = await read();
    expect(state.calls).toBe(3);
    expect(value?.source).toBe("fixtures");
    expect(value?.activities.length).toBe(fixtureActivities.length);
    expect(value?.activities.every((a) => a.fulfilmentMode === "inquiry")).toBe(true);
    expect(vi.mocked(log.error).mock.calls[0]?.[0]).toBe("catalog.load_failed — serving fixtures");
    expect(vi.mocked(log.error).mock.calls[0]?.[1]).toMatchObject({ attempts: 3, errorCode: "P1001" });
  });

  it("no category rows fall back to the bundled categories", async () => {
    const { value } = await read();
    expect(value?.source).toBe("db");
    expect(value?.categories.length).toBeGreaterThan(0);
  });

  it("a failed read is not followed by a cool-down: the next read tries the database again", async () => {
    state.outcomes = [p1001(), p1001(), p1001()];
    await read();
    const { value } = await read();
    expect(state.calls).toBe(4);
    expect(value?.source).toBe("db");
  });

  it("a slow but healthy read is not cut by a deadline (cold dev server, CI runner)", async () => {
    state.delays = [3_000];
    const { value, tookMs } = await read();
    expect(tookMs).toBe(3_000);
    expect(value?.source).toBe("db");
  });

  it("an unseeded database still serves the fixtures, and an empty seeded one stays empty", async () => {
    state.products = [];
    state.productCount = 0;
    expect((await read()).value?.source).toBe("fixtures");
    state.productCount = 5;
    const { value } = await read();
    expect(value?.source).toBe("db");
    expect(value?.activities).toEqual([]);
  });
});

describe("in production", () => {
  beforeEach(() => setEnv("production"));

  it("a first attempt that fails slowly (a 5 s connect timeout) keeps its own error and is not retried", async () => {
    state.delays = [5_000];
    state.outcomes = [p1001()];
    const { error, tookMs } = await read();
    expect(tookMs).toBe(5_000);
    expect(state.calls).toBe(1);
    expect(retryLogs()).toEqual([]);
    expect(error).toBeInstanceOf(CatalogUnavailableError);
    expect(vi.mocked(log.error).mock.calls[0]?.[1]).toMatchObject({ attempts: 1, errorCode: "P1001" });
  });

  it("a first attempt that hangs past 8 s is cut there and not retried", async () => {
    state.delays = [20_000];
    const { error, tookMs } = await read();
    expect(tookMs).toBe(CATALOG_FIRST_ATTEMPT_MS);
    expect(state.calls).toBe(1);
    expect(retryLogs()).toEqual([]);
    expect(error).toBeInstanceOf(CatalogUnavailableError);
    expect(vi.mocked(log.error).mock.calls[0]?.[1]).toMatchObject({ attempts: 1, errorCode: "CATALOG_DEADLINE" });
  });

  it("a read that finishes after its deadline is kept as the last good copy and ends the cool-down", async () => {
    state.delays = [10_000];
    expect((await read()).error).toBeInstanceOf(CatalogUnavailableError);
    // The abandoned read finished at 10 s, inside the cool-down that started at 8 s.
    expect(vi.mocked(log.info).mock.calls.map(([event]) => event)).toContain("catalog.late_read_kept");
    state.outcomes = [p1001(), p1001(), p1001()];
    const { value } = await read();
    expect(state.calls).toBe(4);
    expect(value?.source).toBe("db");
    expect(value?.activities.map((a) => a.slug)).toEqual([realProduct.slug]);
  });

  it("a retried attempt that hangs cannot take the read past the budget", async () => {
    state.delays = [0, 5_000];
    state.outcomes = [p1001(), p1001()];
    const { error, tookMs } = await read();
    expect(state.calls).toBe(2);
    expect(tookMs).toBe(CATALOG_READ_BUDGET_MS);
    expect(tookMs).toBeLessThan(2_000);
    expect(retryLogs().map(([, f]) => f)).toEqual([{ attempt: 1, errorCode: "P1001" }]);
    expect(error).toBeInstanceOf(CatalogUnavailableError);
  });

  it("a slow but healthy first read (3 s, cold instance, no last good) is served, not cut", async () => {
    state.delays = [3_000];
    const { value, tookMs } = await read();
    expect(tookMs).toBe(3_000);
    expect(value?.source).toBe("db");
  });

  it("with a last good copy, a slow read answers from it after 1.9 s and still completes", async () => {
    const first = await read();
    vi.advanceTimersByTime(60_000);
    state.delays = [3_000];
    const slow = await read();
    expect(slow.tookMs).toBe(CATALOG_LAST_GOOD_AFTER_MS);
    expect(slow.value?.generatedAt).toBe(first.value?.generatedAt);
    expect(vi.mocked(log.warn).mock.calls.find(([event]) => event === "catalog.serving_last_good")?.[1]).toMatchObject({ reason: "read_slow", ageMinutes: 1 });
    expect(state.calls).toBe(2);
    // The read left behind was handed to after() so the platform keeps the function alive for it.
    expect(state.afterTasks).toHaveLength(1);
    expect(state.afterTasks[0]).toBeInstanceOf(Promise);
    // The slow read finished in the background and is now the last good copy.
    state.outcomes = [p1001(), p1001(), p1001()];
    const later = await read();
    expect(later.value?.source).toBe("db");
    expect(later.value?.generatedAt).not.toBe(first.value?.generatedAt);
  });

  it("outside a request scope after() throws, and the slow-read answer is still the last good copy", async () => {
    await read();
    state.afterThrows = true;
    state.delays = [3_000];
    const slow = await read();
    expect(slow.error).toBeUndefined();
    expect(slow.tookMs).toBe(CATALOG_LAST_GOOD_AFTER_MS);
    expect(slow.value?.source).toBe("db");
  });

  it("the last good copy never steps back to an older one", async () => {
    const first = await read();
    // A read that hangs past its 8 s deadline (answered from last good at 1.9 s) and still succeeds at 13 s.
    state.delays = [13_000];
    const hung = getCatalogSnapshot();
    await vi.advanceTimersByTimeAsync(11_500);
    expect((await hung).generatedAt).toBe(first.value?.generatedAt);
    // The cool-down from the deadline ended at 11 s. A new slow read starts and fails at 16.5 s;
    // it is answered from last good (still the first copy) at 13.4 s, after the late read was kept at 13 s.
    state.delays = [5_000];
    state.outcomes = [p1001()];
    const slow = getCatalogSnapshot();
    await vi.advanceTimersByTimeAsync(1_900);
    expect((await slow).generatedAt).toBe(first.value?.generatedAt);
    await vi.runAllTimersAsync();
    // Serving the older copy at 13.4 s did not replace the newer one kept at 13 s.
    const later = await read();
    expect(later.value?.source).toBe("db");
    expect(later.value?.generatedAt).not.toBe(first.value?.generatedAt);
    expect(Date.parse(later.value?.generatedAt ?? "") - Date.parse(first.value?.generatedAt ?? "")).toBe(13_000);
  });

  it("during the build there is no deadline, no early last-good answer and no cool-down", async () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await read();
    state.delays = [10_000];
    const slow = await read();
    expect(slow.tookMs).toBe(10_000);
    expect(slow.value?.source).toBe("db");
    resetCatalogReadState();
    state.outcomes = [p1001(), p1001(), p1001()];
    expect((await read()).error).toBeInstanceOf(CatalogUnavailableError);
    // No cool-down: the next read goes to the database at once.
    expect((await read()).value?.source).toBe("db");
    expect(state.calls).toBe(6);
  });

  it("a successful read with no category rows has no categories, never the bundled ones", async () => {
    const { value } = await read();
    expect(value?.source).toBe("db");
    expect(value?.categories).toEqual([]);
  });

  it("an unseeded database is unavailable, never the fixtures", async () => {
    state.products = [];
    state.productCount = 0;
    const { value, error } = await read();
    expect(value).toBeUndefined();
    expect(error).toBeInstanceOf(CatalogUnavailableError);
    expect(state.calls).toBe(1);
    expect(vi.mocked(log.error).mock.calls.map(([event]) => event)).toContain("catalog.unseeded_db — production, treating the catalogue as unavailable");
  });

  it("an unseeded database answers with the last real snapshot when there is one", async () => {
    await read();
    state.products = [];
    state.productCount = 0;
    const { value } = await read();
    expect(value?.source).toBe("db");
    expect(value?.activities.map((a) => a.slug)).toEqual([realProduct.slug]);
  });

  it("after a failure the database is left alone for the cool-down, then tried again", async () => {
    state.outcomes = [p1001(), p1001(), p1001()];
    expect((await read()).error).toBeInstanceOf(CatalogUnavailableError);
    expect(state.calls).toBe(3);
    const during = await read();
    expect(during.error).toBeInstanceOf(CatalogUnavailableError);
    expect(during.tookMs).toBe(0);
    expect(state.calls).toBe(3);
    vi.advanceTimersByTime(CATALOG_COOL_DOWN_MS);
    const after = await read();
    expect(after.value?.source).toBe("db");
    expect(state.calls).toBe(4);
  });

  it("the last real snapshot is still gated by the live release switch", async () => {
    vi.stubEnv("INSTANT_RELEASE_ENABLED", "true");
    resetEnvCache();
    state.products = [{ ...realProduct, eligibility: { effectiveMode: "instant", readinessVersion: READINESS_RULES_VERSION } }];
    expect((await read()).value?.activities[0]?.fulfilmentMode).toBe("instant");
    vi.stubEnv("INSTANT_RELEASE_ENABLED", "false");
    resetEnvCache();
    state.outcomes = [p1001(), p1001(), p1001()];
    const { value } = await read();
    expect(value?.source).toBe("db");
    expect(value?.activities[0]?.fulfilmentMode).toBe("inquiry");
  });

  it("a final failure serves the last real snapshot of this instance, never the fixtures", async () => {
    const first = await read();
    expect(first.value?.source).toBe("db");
    state.outcomes = [p1001(), p1001(), p1001()];
    const { value, error } = await read();
    expect(error).toBeUndefined();
    expect(value?.source).toBe("db");
    expect(value?.activities.map((a) => a.slug)).toEqual([realProduct.slug]);
    expect(vi.mocked(log.error).mock.calls[0]?.[0]).toBe("catalog.load_failed — serving the previous catalogue, no fixtures");
    expect(vi.mocked(log.warn).mock.calls.some(([event]) => event === "catalog.serving_last_good")).toBe(true);
  });

  it("VERCEL_ENV=production counts as production when APP_ENV is unset, and APP_ENV wins when set", async () => {
    // APP_ENV is stubbed by the suite, so unstubAllEnvs restores it after this delete.
    delete process.env.APP_ENV;
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvCache();
    state.outcomes = [p1001(), p1001(), p1001()];
    expect((await read()).error).toBeInstanceOf(CatalogUnavailableError);
    resetCatalogReadState();
    vi.stubEnv("APP_ENV", "development");
    resetEnvCache();
    state.outcomes = [p1001(), p1001(), p1001()];
    expect((await read()).value?.source).toBe("fixtures");
  });

  it("a final failure with no last good snapshot throws a typed 503 error for the page", async () => {
    state.outcomes = [p1001(), p1001(), p1001()];
    const { value, error } = await read();
    expect(value).toBeUndefined();
    expect(error).toBeInstanceOf(CatalogUnavailableError);
    const e = error as InstanceType<typeof CatalogUnavailableError>;
    expect(isAppError(e)).toBe(true);
    expect(e.status).toBe(503);
    expect(e.code).toBe("UNAVAILABLE");
    expect(e.digest).toBe(CATALOG_UNAVAILABLE_DIGEST);
    expect(vi.mocked(log.error).mock.calls.map(([event]) => event)).toContain("catalog.unavailable — no last good snapshot, showing the try-again page");
  });

  it("a non-transient failure is not retried and does not serve the fixtures either", async () => {
    state.outcomes = [prismaError("PrismaClientKnownRequestError", { code: "P2010" }, "Raw query failed")];
    const { error } = await read();
    expect(state.calls).toBe(1);
    expect(error).toBeInstanceOf(CatalogUnavailableError);
  });

  it("the footer and 404 helpers render nothing when the catalogue is unavailable, and still throw anything else", async () => {
    await expect(orWhenCatalogUnavailable(Promise.reject(new CatalogUnavailableError()), [])).resolves.toEqual([]);
    await expect(orWhenCatalogUnavailable(Promise.resolve(["x"]), [])).resolves.toEqual(["x"]);
    await expect(orWhenCatalogUnavailable(Promise.reject(new TypeError("boom")), [])).rejects.toThrow("boom");
  });
});
