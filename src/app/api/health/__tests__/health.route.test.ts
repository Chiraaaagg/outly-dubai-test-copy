import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RATE } from "@/server/lib/guards";
import { resetEnvCache } from "@/server/lib/env";

/**
 * Final review MED-1: the L5 limiter on `GET /api/health` runs before the
 * guarded `assertBootEnv()`. Its key must not depend on `env()`, or an invalid
 * environment (here a too-short CRON_SECRET) throws inside the limiter and the
 * route answers a bare 500 instead of its diagnostic. The database is replaced
 * (`SELECT 1` succeeds); nothing leaves the process. Synthetic values only.
 */

vi.mock("@/server/lib/db", () => ({
  prisma: { $queryRaw: vi.fn(async () => [{ "?column?": 1 }]) },
  TX_OPTIONS: {},
}));

const HEALTH = "health-".padEnd(32, "h");
let ipSeq = 0;
/** A fresh documentation-range address per call site, so tests never share a bucket. */
function nextIp(): string {
  ipSeq += 1;
  return `203.0.113.${ipSeq}`;
}

async function get(ip: string, headers: Record<string, string> = {}) {
  const { GET } = await import("../route");
  return GET(new NextRequest("http://localhost/api/health", { headers: { "x-real-ip": ip, ...headers } }));
}

describe("GET /api/health with an invalid environment (MED-1)", () => {
  beforeEach(() => {
    // On Vercel clientIp() returns the caller's address, which is the path
    // that used to reach the env-peppered hashIp().
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("CRON_SECRET", "too-short");
    vi.stubEnv("HEALTH_DETAIL_TOKEN", HEALTH);
    resetEnvCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it("the environment really is invalid in this suite", async () => {
    const { env } = await import("@/server/lib/env");
    expect(() => env()).toThrow(/CRON_SECRET must be at least 32 characters/);
  });

  it("still answers the designed health payload, not a 500", async () => {
    const res = await get(nextIp());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ status: "ok", db: "ok", warningCount: 1 });
    expect(typeof body.time).toBe("string");
    // No token can be checked against an invalid env, so no warning texts.
    expect(body).not.toHaveProperty("warnings");
  });

  it("does not show the texts even to the detail-token holder while env() is invalid", async () => {
    const body = await (await get(nextIp(), { authorization: `Bearer ${HEALTH}` })).json();
    expect(body).toMatchObject({ status: "ok", warningCount: 1 });
    expect(body).not.toHaveProperty("warnings");
  });

  it("the limiter still trips after the budget, per caller address", async () => {
    const ip = nextIp();
    for (let i = 0; i < RATE.health.limit; i++) {
      expect((await get(ip)).status, `call ${i + 1}`).toBe(200);
    }
    const refused = await get(ip);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ status: "rate_limited" });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    // Another address has its own bucket.
    expect((await get(nextIp())).status).toBe(200);
  });
});

describe("GET /api/health with a valid environment", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("CRON_SECRET", "cron-".padEnd(32, "c"));
    vi.stubEnv("HEALTH_DETAIL_TOKEN", HEALTH);
    resetEnvCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it("shows the warning texts to the detail-token holder only", async () => {
    const anon = await (await get(nextIp())).json();
    expect(anon).not.toHaveProperty("warnings");
    const detail = await (await get(nextIp(), { authorization: `Bearer ${HEALTH}` })).json();
    expect(Array.isArray(detail.warnings)).toBe(true);
    expect(detail.warnings.length).toBe(detail.warningCount);
  });
});
