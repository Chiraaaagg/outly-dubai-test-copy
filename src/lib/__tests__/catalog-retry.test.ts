import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Catalogue read: "retry, then last good" (owner decision, 30 Nov 2026).
 *
 *  - a transient connection failure is retried twice (150 ms, 500 ms) inside
 *    a 2 s budget; other failures are not retried;
 *  - production never serves the fixtures on a failed read: the last real
 *    snapshot of this instance, else a typed 503 error for the page;
 *  - outside production the fixtures fallback is unchanged (always inquiry).
 *
 * Pure: the database module is replaced and `unstable_cache` passes every
 * call through, so each read reaches the mocked queries.
 */

type Outcome = "ok" | Error;

const state = vi.hoisted(() => ({
  outcomes: [] as Outcome[],
  calls: 0,
  delayMs: 0,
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

vi.mock("@/server/lib/db", () => ({
  prisma: {
    product: {
      findMany: vi.fn(async () => {
        state.calls += 1;
        if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
        const next = state.outcomes.shift() ?? "ok";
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

const { getCatalogSnapshot, CatalogUnavailableError, isTransientDbError, orWhenCatalogUnavailable, resetLastGoodSnapshot } = catalog;

const realProduct = { id: "product-1", slug: fixtureActivities[0].slug, content: fixtureActivities[0], eligibility: null, listingLink: null };

/** Run a read to completion under fake timers; the outcome is captured so a rejection is never left unhandled. */
async function read(): Promise<{ value?: Awaited<ReturnType<typeof getCatalogSnapshot>>; error?: unknown }> {
  const settled = getCatalogSnapshot().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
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
  state.outcomes = [];
  state.calls = 0;
  state.delayMs = 0;
  state.productCount = 1;
  state.products = [realProduct];
  resetLastGoodSnapshot();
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
    const started = Date.now();
    await read();
    expect(Date.now() - started).toBe(650);
  });

  it("a non-transient failure is not retried", async () => {
    state.outcomes = [prismaError("PrismaClientKnownRequestError", { code: "P2010" }, "Raw query failed")];
    const { value } = await read();
    expect(state.calls).toBe(1);
    expect(retryLogs()).toEqual([]);
    expect(value?.source).toBe("fixtures");
  });

  it("a slow failure is not retried past the 2 s budget", async () => {
    state.delayMs = 1_900;
    state.outcomes = [p1001()];
    await read();
    expect(state.calls).toBe(1);
    expect(retryLogs()).toEqual([]);
  });

  it("classifies connection failures as transient and everything else as not", () => {
    expect(isTransientDbError(p1001())).toBe(true);
    for (const code of ["P1002", "P1008", "P1017"]) expect(isTransientDbError(prismaError("PrismaClientKnownRequestError", { code }))).toBe(true);
    expect(isTransientDbError(prismaError("PrismaClientInitializationError", { errorCode: "P1001" }))).toBe(true);
    expect(isTransientDbError(prismaError("PrismaClientInitializationError", {}))).toBe(true);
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
