import { describe, expect, it } from "vitest";
import { RATE } from "../guards";
import { memoryRateLimit } from "../rate-limit";

/**
 * Audit L5 — the budgets added for the previously unlimited public paths
 * (image proxy and Google OAuth move to the Postgres-backed limiter; /api/health
 * gets a cheap in-memory limit). The limiter wiring itself (publicRateLimitDb /
 * publicRateLimit) is exercised against stores in the db/route suites; here we
 * check the budgets exist, are well-formed, and actually block after the limit.
 */

describe("public rate-limit budgets (L5)", () => {
  it.each(["imageProxy", "oauth", "health"] as const)("%s is a positive fixed-window budget", (name) => {
    const b = RATE[name];
    expect(b.limit).toBeGreaterThan(0);
    expect(b.windowSeconds).toBeGreaterThan(0);
  });

  it("a budget blocks once its limit is exceeded in a window", () => {
    const key = `pub:test:${Math.random()}`;
    const budget = RATE.health;
    let lastAllowed = true;
    for (let i = 0; i < budget.limit; i++) {
      lastAllowed = memoryRateLimit({ key, ...budget }).allowed;
    }
    expect(lastAllowed).toBe(true); // the limit-th call is still allowed
    expect(memoryRateLimit({ key, ...budget }).allowed).toBe(false); // the next one is refused
  });
});
