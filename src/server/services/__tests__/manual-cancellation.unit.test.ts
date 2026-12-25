import { describe, expect, it } from "vitest";
import { askedInTime, askedInTimeSnapshot, cancelMayHaveLanded, clientAskedWhileFree, handedOverSnapshot, lateCancelFound, lateReadDue, manualLockSnapshot, readManualLock, requestRefundMinor, withoutLateReads } from "../manual-cancellation";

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

describe("cancelMayHaveLanded", () => {
  it("only a request handed to our team at 100%: a step asked by hand never had a cancel sent", () => {
    expect(cancelMayHaveLanded({ ...full, ...manualLockSnapshot(100, null) })).toBe(true);
    for (const v of [null, {}, full, manualLockSnapshot(75, UNTIL), { mode: "manual" }]) expect(cancelMayHaveLanded(v)).toBe(false);
  });

  it("not for a client who asked in time: no cancel was sent, so the ticket stays and nobody says it is cancelled", () => {
    const inTime = { ...full, ...manualLockSnapshot(100, UNTIL), ...askedInTimeSnapshot() };
    expect(askedInTime(inTime)).toBe(true);
    expect(cancelMayHaveLanded(inTime)).toBe(false);
    expect(lateCancelFound({ reasonCode: "manual_supplier_cancel", eligibility: inTime })).toBe(false);
    // Anything but the exact mark at 100%, or a cancel that was sent, hides the ticket.
    for (const v of [{ ...inTime, askedInTime: "true" }, { ...inTime, askedInTime: null }, { ...inTime, ...handedOverSnapshot(new Date(UNTIL)) }]) {
      expect(askedInTime(v)).toBe(false);
      expect(cancelMayHaveLanded(v)).toBe(true);
    }
    for (const v of [null, {}, full, { ...full, askedInTime: true }, { ...inTime, lockedPercent: 75 }, { ...inTime, mode: "auto" }]) expect(askedInTime(v)).toBe(false);
  });
});

describe("clientAskedWhileFree", () => {
  it("the mark, or an ask stored before the free deadline, also once the request was handed to our team", () => {
    const ask = (clientAskedAt: unknown, over = {}) => ({ ...full, clientAskedAt, ...over });
    const BEFORE = "2030-01-14T05:59:59.999Z";
    expect(clientAskedWhileFree({ ...manualLockSnapshot(100, UNTIL), ...askedInTimeSnapshot() })).toBe(true);
    expect(clientAskedWhileFree(ask(BEFORE))).toBe(true);
    expect(clientAskedWhileFree(ask(BEFORE, { ...manualLockSnapshot(100, null), ...handedOverSnapshot(new Date(UNTIL)) }))).toBe(true);
    // On the deadline or later, an ordinary request, or anything unreadable.
    for (const v of [ask("2030-01-14T06:00:00.000Z"), ask("soon"), ask(null), ask(BEFORE, { freeCancellationUntilUtc: null }), full, null, "x"]) expect(clientAskedWhileFree(v)).toBe(false);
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

describe("lateReadDue", () => {
  const H = 3_600_000;
  const T0 = Date.parse("2030-01-10T08:00:00.000Z");
  const h = (n: number) => new Date(T0 + n * H);
  const e = { ...manualLockSnapshot(100, null), ...handedOverSnapshot(h(0)), serviceStartUtc: h(100).toISOString() };
  const read = (n: number, outcome = "still_booked") => ({ at: h(n), outcome });

  it("one read 1, 6 and 24 hours after the hand-over, and one 3 hours before the start", () => {
    const reads: ReturnType<typeof read>[] = [];
    for (let n = 0; n <= 300; n += 0.25) if (lateReadDue(e, null, reads, h(n))) reads.push(read(n));
    expect(reads.map((r) => (r.at.getTime() - T0) / H)).toEqual([1, 6, 24, 97]);
  });

  it("starts again when our team ends the request, and a run that comes late makes one read, not several", () => {
    expect(lateReadDue(e, h(30), [read(24)], h(30.5))).toBe(false);
    expect(lateReadDue(e, h(30), [read(24)], h(31))).toBe(true);
    expect(lateReadDue(e, h(30), [read(24), read(80)], h(81))).toBe(false);
  });

  it("no answer is tried again every 15 minutes for 2 hours, never without end", () => {
    const reads: ReturnType<typeof read>[] = [];
    for (let minute = 0; minute < 6 * 60; minute++) if (lateReadDue(e, null, reads, h(minute / 60))) reads.push(read(minute / 60, "read_failed"));
    expect(reads.length).toBeGreaterThan(5);
    expect(reads.length).toBeLessThanOrEqual(8);
    expect(reads.at(-1)!.at.getTime()).toBeLessThan(h(3).getTime());
  });

  it("an error of our own: every 15 minutes too, and for longer than 2 hours, because a due refund may hide behind it", () => {
    expect(lateReadDue(e, null, [read(1, "error")], h(1.2))).toBe(false);
    expect(lateReadDue(e, null, [read(1, "error")], h(1.25))).toBe(true);
    expect(lateReadDue(e, null, [read(1, "error"), read(4.9, "error")], h(5))).toBe(false);
    expect(lateReadDue(e, null, [read(1, "error"), read(4.7, "error")], h(5))).toBe(true);
    // The last read decides, whatever order they come in.
    expect(lateReadDue(e, null, [read(4.7, "read_failed"), read(1, "error")], h(5))).toBe(false);
  });

  it("cancelled while the payment was not at rest: tried again too", () => {
    expect(lateReadDue(e, null, [read(1, "payment_open")], h(1.1))).toBe(false);
    expect(lateReadDue(e, null, [read(1, "payment_open")], h(1.25))).toBe(true);
  });

  it("none after one that found it cancelled, none once the key is gone, and none for a request that had no API cancel", () => {
    expect(lateReadDue(e, null, [read(1, "cancelled")], h(6))).toBe(false);
    expect(lateReadDue(withoutLateReads(e), null, [], h(6))).toBe(false);
    for (const v of [null, {}, manualLockSnapshot(75, UNTIL), { handedOverAtUtc: "soon" }]) expect(lateReadDue(v, null, [], h(6))).toBe(false);
  });
});
