import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Browser catalogue (record 121, review 123 H1): production never shows the
 * bundled sample listings, not as a first paint and not when `/api/catalog`
 * fails; it stays empty and says it is unavailable. Outside production the
 * fixtures stand in exactly as before. The build-time flag
 * NEXT_PUBLIC_CATALOG_FIXTURES ("off" when APP_ENV=production, set in
 * next.config.mjs) is stubbed here. `fetch` is replaced; nothing leaves the
 * process.
 */

const client = await import("../catalog/client");
const { activities: fixtureActivities } = await import("@/lib/data/activities");
const { categories: fixtureCategories } = await import("@/lib/data/categories");

const fetchMock = vi.fn<typeof fetch>();

function answer(status: number, body: unknown = {}) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

beforeEach(() => {
  client.resetClientCatalog();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("in production", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_CATALOG_FIXTURES", "off"));

  it("the flag turns the fixtures off", () => {
    expect(client.clientFixturesAllowed()).toBe(false);
  });

  it("a failed full fetch is empty and unavailable, never the fixtures", async () => {
    answer(503, { error: { code: "UNAVAILABLE" } });
    const c = await client.loadClientCatalog();
    expect(c).toEqual({ activities: [], categories: [], live: false, settled: true, unavailable: true });
  });

  it("a network failure is empty and unavailable too", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const c = await client.loadClientCatalog();
    expect(c.activities).toEqual([]);
    expect(c.unavailable).toBe(true);
  });

  it("a failed slim fetch leaves the header menu and search empty", async () => {
    answer(503);
    expect(await client.loadSlimCatalog()).toEqual({ categories: [], activities: [], generatedAt: "" });
  });

  it("a live answer without categories stays without them", async () => {
    answer(200, { activities: [], categories: [] });
    const c = await client.loadClientCatalog();
    expect(c).toMatchObject({ activities: [], categories: [], live: true, unavailable: false });
    answer(200, { activities: [], categories: [], generatedAt: "t" });
    expect((await client.loadSlimCatalog()).categories).toEqual([]);
  });
});

describe("outside production", () => {
  it("the flag defaults to on", () => {
    expect(client.clientFixturesAllowed()).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_CATALOG_FIXTURES", "on");
    expect(client.clientFixturesAllowed()).toBe(true);
  });

  it("a failed fetch falls back to the fixtures as before, and is not unavailable", async () => {
    answer(503);
    const c = await client.loadClientCatalog();
    expect(c.activities).toBe(fixtureActivities);
    expect(c.categories).toBe(fixtureCategories);
    expect(c).toMatchObject({ live: false, settled: true, unavailable: false });
    const slim = await client.loadSlimCatalog();
    expect(slim.activities.map((a) => a.slug)).toEqual(fixtureActivities.map((a) => a.slug));
    expect(slim.categories).toBe(fixtureCategories);
  });

  it("a live answer is authoritative", async () => {
    answer(200, { activities: [], categories: [{ slug: "tours" }] });
    const c = await client.loadClientCatalog();
    expect(c).toMatchObject({ activities: [], categories: [{ slug: "tours" }], live: true, settled: true, unavailable: false });
  });
});

describe("the production rule behind the flag (review 123b R4)", () => {
  it("APP_ENV decides when set; VERCEL_ENV only when it is not", async () => {
    const { catalogIsProduction } = await import("../catalog/production-env.mjs");
    expect(catalogIsProduction("production", undefined)).toBe(true);
    expect(catalogIsProduction("production", "preview")).toBe(true);
    expect(catalogIsProduction("development", "production")).toBe(false);
    expect(catalogIsProduction("staging", "production")).toBe(false);
    expect(catalogIsProduction(undefined, "production")).toBe(true);
    expect(catalogIsProduction("", "production")).toBe(true);
    expect(catalogIsProduction(undefined, "preview")).toBe(false);
    expect(catalogIsProduction(undefined, undefined)).toBe(false);
  });

  it("next.config.mjs turns the browser fixtures off for a production build, including one that only has VERCEL_ENV", async () => {
    async function flagWith(appEnv: string | undefined, vercelEnv: string | undefined): Promise<string | undefined> {
      vi.stubEnv("APP_ENV", "x");
      vi.stubEnv("VERCEL_ENV", "x");
      if (appEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = appEnv;
      if (vercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = vercelEnv;
      vi.resetModules();
      const { default: config } = await import("../../../next.config.mjs");
      return config.env?.NEXT_PUBLIC_CATALOG_FIXTURES;
    }
    expect(await flagWith("production", undefined)).toBe("off");
    expect(await flagWith(undefined, "production")).toBe("off");
    expect(await flagWith("development", undefined)).toBe("on");
    expect(await flagWith(undefined, "preview")).toBe("on");
  });
});
