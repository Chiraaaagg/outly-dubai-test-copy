import { describe, expect, it } from "vitest";
import { manualLockSnapshot, readManualLock, requestRefundMinor } from "../manual-cancellation";

/** The lock of a cancellation TravelDesk operations make by hand (doc 32): it fails closed. */

const UNTIL = "2030-01-12T06:00:00.000Z";
const full = { evaluatedAt: "2030-01-10T08:00:00.000Z", outcome: "eligible", freeCancellationUntilUtc: "2030-01-14T06:00:00.000Z" };

describe("readManualLock", () => {
  it("a request without the keys is not a manual one", () => {
    for (const v of [full, {}, null, undefined, "manual", 75]) expect(readManualLock(v)).toBeNull();
  });

  it("reads back what it wrote", () => {
    expect(readManualLock({ ...full, ...manualLockSnapshot(75, UNTIL) })).toEqual({ percent: 75, stepUntilUtc: UNTIL });
    // A full cancellation handed to our team, on a booking with no stored deadline.
    expect(readManualLock({ ...full, ...manualLockSnapshot(100, null) })).toEqual({ percent: 100, stepUntilUtc: null });
  });

  it("any one key makes it manual, and a percent it cannot trust is null", () => {
    const broken: unknown[] = [
      { mode: "manual" },
      { lockedPercent: 75 },
      { lockedStepUntilUtc: UNTIL },
      { mode: null, lockedPercent: 75 },
      { mode: "auto", lockedPercent: 75 },
      ...[null, "75", 0, 101, -5, 74.5].map((lockedPercent) => ({ mode: "manual", lockedPercent, lockedStepUntilUtc: UNTIL })),
    ];
    for (const e of broken) expect(readManualLock(e), JSON.stringify(e)).toMatchObject({ percent: null });
    expect(readManualLock({ mode: "manual", lockedPercent: 50, lockedStepUntilUtc: "soon" })).toEqual({ percent: 50, stepUntilUtc: null });
  });
});

describe("requestRefundMinor", () => {
  it("the whole payable without a lock, the locked percent with one, rounded down", () => {
    expect(requestRefundMinor(full, 22_900n)).toBe(22_900n);
    expect(requestRefundMinor(manualLockSnapshot(100, null), 22_901n)).toBe(22_901n);
    expect(requestRefundMinor(manualLockSnapshot(75, UNTIL), 22_900n)).toBe(17_175n);
    expect(requestRefundMinor(manualLockSnapshot(50, UNTIL), 101n)).toBe(50n);
  });

  it("a lock it cannot read, or nothing to pay, gives no amount and never the full one", () => {
    expect(requestRefundMinor({ mode: "manual" }, 22_900n)).toBeNull();
    expect(requestRefundMinor({ ...full, lockedPercent: 75 }, 22_900n)).toBeNull();
    expect(requestRefundMinor(manualLockSnapshot(1, UNTIL), 10n)).toBeNull();
    for (const p of [null, 0n, -1n]) expect(requestRefundMinor(full, p)).toBeNull();
  });
});
