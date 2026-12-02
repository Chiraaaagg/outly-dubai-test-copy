import { describe, expect, it, vi } from "vitest";
import { nextItemToReserve } from "../saga";

/**
 * Batch D (noUncheckedIndexedAccess): `reserve` picks its item through
 * nextItemToReserve. An empty item list now throws before the reserve
 * transaction opens, so the saga row (state, version) is never touched; it
 * used to fail with a TypeError inside that transaction. The database module
 * is replaced by an empty object.
 */

// An empty stand-in, as in saga-tick.unit.test.ts: the saga module loads, and any query would fail.
vi.mock("../../lib/db", () => ({ prisma: {}, TX_OPTIONS: {} }));

describe("nextItemToReserve", () => {
  it("throws for an empty list", () => {
    expect(() => nextItemToReserve([])).toThrow(new Error("payments.reserve: the saga has no order item to reserve"));
  });

  it("picks the first item without a booking", () => {
    const items = [
      { id: "a", booking: { state: "awaiting_payment" } },
      { id: "b", booking: null },
      { id: "c", booking: null },
    ];
    expect(nextItemToReserve(items).id).toBe("b");
  });

  it("falls back to the first item when every item has a booking", () => {
    const items = [
      { id: "a", booking: { state: "awaiting_payment" } },
      { id: "b", booking: { state: "confirmed" } },
    ];
    expect(nextItemToReserve(items).id).toBe("a");
  });
});
