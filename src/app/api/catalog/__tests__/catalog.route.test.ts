import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { activities as fixtureActivities } from "@/lib/data/activities";
import { categories as fixtureCategories } from "@/lib/data/categories";

/**
 * `GET /api/catalog` (security audit M3b, review LOW-6): the public snapshot
 * never carries the server-only `supplier` block (id, name, source,
 * reliability, verifiedSince), on any activity, while every other field the
 * browser reads is passed through unchanged. The snapshot read and the rate
 * limit are replaced with the bundled synthetic fixtures; nothing reaches a
 * database.
 */

vi.mock("@/server/lib/logger", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/server/lib/guards", () => ({
  RATE: { publicRead: { limit: 600, windowSeconds: 60 } },
  publicRateLimit: vi.fn(async () => {}),
}));
vi.mock("@/lib/catalog/server", () => ({
  getCatalogSnapshot: vi.fn(async () => ({
    activities: fixtureActivities,
    categories: fixtureCategories,
    generatedAt: "2026-12-03T08:00:00.000Z",
    source: "fixtures",
  })),
}));

const { GET } = await import("../route");
const call = () => GET(new NextRequest("http://localhost/api/catalog"), { params: Promise.resolve({}) });

describe("GET /api/catalog", () => {
  it("returns no supplier key on any activity", async () => {
    // The fixtures must carry a supplier, or the test proves nothing.
    expect(fixtureActivities.length).toBeGreaterThan(0);
    for (const a of fixtureActivities) expect(a.supplier).toBeDefined();

    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { activities: Record<string, unknown>[] };
    expect(body.activities).toHaveLength(fixtureActivities.length);
    for (const a of body.activities) expect(Object.keys(a)).not.toContain("supplier");
    // Not nested anywhere else either: no field of the supplier block appears in the body.
    const text = JSON.stringify(body);
    expect(text).not.toContain('"reliability"');
    expect(text).not.toContain('"verifiedSince"');
  });

  it("keeps every other field exactly as the snapshot had it", async () => {
    const body = (await (await call()).json()) as { activities: Record<string, unknown>[]; categories: unknown[]; generatedAt: string; source: string };
    const expected = fixtureActivities.map((a) => {
      const rest: Record<string, unknown> = { ...a };
      delete rest.supplier;
      return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
    });
    expect(body.activities).toEqual(expected);
    expect(body.categories).toEqual(JSON.parse(JSON.stringify(fixtureCategories)));
    expect(body.generatedAt).toBe("2026-12-03T08:00:00.000Z");
    expect(body.source).toBe("fixtures");
  });

  it("does not change the in-process snapshot, which server-side ranking still reads", async () => {
    await call();
    for (const a of fixtureActivities) expect(a.supplier).toBeDefined();
  });

  it("keeps the one-minute shared cache", async () => {
    const res = await call();
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60, stale-while-revalidate=300");
  });
});
