import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env, resetEnvCache } from "../env";

/** The Desk switches are on for the exact string "true" only, so a typo leaves the Desk off (doc 31 §2.23). */
describe("staff Desk switches", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    resetEnvCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it.each(["STAFF_DESK_ENABLED", "STAFF_DESK_LINKS_ENABLED"] as const)("%s is off unless it is exactly true", (name) => {
    for (const [value, on] of [[undefined, false], ["", false], ["false", false], ["1", false], ["yes", false], ["true", true]] as const) {
      vi.stubEnv(name, value);
      resetEnvCache();
      expect(env()[name], String(value)).toBe(on);
    }
  });

  it("no rail is reserved for the Desk by default", () => {
    vi.stubEnv("STRIPE_DESK_ONLY_RAILS", undefined);
    resetEnvCache();
    expect(env().STRIPE_DESK_ONLY_RAILS || "").toBe("");
  });
});
