import { describe, expect, it } from "vitest";
import { admitRead, DEFAULT_STAFF_READS_PER_MINUTE, READ_BUDGET, staffReadLimits, type ReadClass, type ReadWindow } from "../read-budget";

/**
 * The staff class of the read budget (plan 2.10): capped, with nothing set aside for it,
 * and never at the cost of a customer's quote or the engine.
 */

const FRESH: ReadWindow = { used: 0, quoteUsed: 0 };
const LIMITS = staffReadLimits();

function drain(window: ReadWindow, cls: ReadClass, limits = LIMITS) {
  let w = window;
  let n = 0;
  for (;;) {
    const next = admitRead(w, cls, limits, cls === "browse" ? "pickup_hotels" : undefined);
    if (!next) return { n, window: w };
    w = next;
    n += 1;
  }
}

describe("staff reads", () => {
  it("only the staff cap is added to the one budget, whatever the setting says", () => {
    for (const n of [0, 6, 600]) expect(staffReadLimits(n)).toMatchObject(READ_BUDGET);
    expect(staffReadLimits().staffCap).toBe(DEFAULT_STAFF_READS_PER_MINUTE);
    expect(staffReadLimits(600).staffCap).toBe(READ_BUDGET.browseCap);
    for (const n of [0, -1, Number.NaN]) expect(staffReadLimits(n).staffCap).toBe(0);
  });

  it("the cap is enforced: the seventh read in a minute is refused", () => {
    expect(drain(FRESH, "staff").n).toBe(6);
    expect(drain(FRESH, "staff", staffReadLimits(2)).n).toBe(2);
    expect(drain(FRESH, "staff", staffReadLimits(0)).n).toBe(0);
    // The website's own limits name no staff cap: a staff read under them is refused.
    expect(admitRead(FRESH, "staff", READ_BUDGET)).toBeNull();
  });

  it("staff never reduce the quote share, before or after the quotes read", () => {
    const staffFirst = drain(FRESH, "staff").window;
    expect(drain(staffFirst, "quote").n).toBe(READ_BUDGET.quoteCap);
    const quotesFirst = drain(FRESH, "quote").window;
    expect(drain(quotesFirst, "staff").n).toBe(6);
  });

  it("staff and browse share one room, so the engine keeps its reserve", () => {
    const { window: afterStaff } = drain(FRESH, "staff");
    const browse = drain(afterStaff, "browse");
    expect(browse.n).toBe(READ_BUDGET.browseCap! - 6);
    const customers = drain(browse.window, "quote").window;
    expect(drain(customers, "engine").n).toBe(READ_BUDGET.engineReserve);
    // The other way round: a browse flood leaves staff nothing.
    expect(drain(drain(FRESH, "browse").window, "staff").n).toBe(0);
  });

  it("staff yield when the engine has used the room the quotes still need", () => {
    const busy: ReadWindow = { used: READ_BUDGET.perMinute - READ_BUDGET.quoteCap, quoteUsed: 0 };
    expect(admitRead(busy, "staff", LIMITS)).toBeNull();
    expect(admitRead(busy, "quote", LIMITS)).not.toBeNull();
  });

  it("a window without a staff read is counted exactly as before the Desk", () => {
    const window: ReadWindow = { used: 3, quoteUsed: 1, browseUsed: 2, startTimesUsed: 1 };
    for (const cls of ["engine", "quote", "browse"] as const) {
      const next = admitRead(window, cls, READ_BUDGET);
      expect(next).not.toBeNull();
      expect(next).not.toHaveProperty("staffUsed");
    }
  });
});
