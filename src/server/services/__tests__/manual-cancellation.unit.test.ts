import { describe, expect, it } from "vitest";
import { askedInTime, askedInTimeSnapshot, cancelMayHaveLanded, handedOverSnapshot, lateCancelFound, lateReadDue, manualLockSnapshot, maxRefundMinor, readManualLock, readReturned, requestRefundMinor, returnedSnapshot, withoutLateReads } from "../manual-cancellation";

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

const returned = (max: number, percent: unknown) => ({ ...full, ...manualLockSnapshot(max, UNTIL), returnedPercent: percent });

describe("readReturned", () => {
  it("reads back what was recorded, with who and when, and 0 is an answer", () => {
    const at = new Date("2030-01-10T09:00:00.000Z");
    expect(returnedSnapshot(40, "staff-1", at)).toEqual({ returnedPercent: 40, returnedBy: "staff-1", returnedAtUtc: at.toISOString() });
    for (const p of [0, 1, 40, 75]) expect(readReturned({ ...manualLockSnapshot(75, UNTIL), ...returnedSnapshot(p, "staff-1", at) })).toBe(p);
  });

  it("nobody recorded one, or it cannot be trusted: null, and never above the lock", () => {
    for (const p of [undefined, null, "", "40", 40.5, -1, 76, 100, Number.NaN]) expect(readReturned(returned(75, p)), String(p)).toBeNull();
    // Without a lock that can be read there is nothing it could be a part of.
    for (const v of [null, {}, full, { ...full, returnedPercent: 40 }, { mode: "manual", returnedPercent: 0 }]) expect(readReturned(v)).toBeNull();
  });
});

describe("maxRefundMinor", () => {
  it("the whole payable without a lock, the locked percent with one, rounded down", () => {
    expect(maxRefundMinor(full, 22_900n)).toBe(22_900n);
    expect(maxRefundMinor(manualLockSnapshot(100, null), 22_901n)).toBe(22_901n);
    expect(maxRefundMinor(manualLockSnapshot(75, UNTIL), 22_900n)).toBe(17_175n);
    expect(maxRefundMinor(manualLockSnapshot(50, UNTIL), 101n)).toBe(50n);
  });

  it("a lock it cannot read, or nothing to pay, gives no amount and never the full one", () => {
    expect(maxRefundMinor({ mode: "manual" }, 22_900n)).toBeNull();
    expect(maxRefundMinor({ ...full, lockedPercent: 75 }, 22_900n)).toBeNull();
    expect(maxRefundMinor(manualLockSnapshot(1, UNTIL), 10n)).toBeNull();
    for (const p of [null, 0n, -1n]) expect(maxRefundMinor(full, p)).toBeNull();
  });
});

describe("requestRefundMinor", () => {
  it("an ordinary request owes the whole payable, with no record needed", () => {
    expect(requestRefundMinor(full, 22_900n)).toBe(22_900n);
    for (const p of [null, 0n, -1n]) expect(requestRefundMinor(full, p)).toBeNull();
  });

  it("a manual one owes the percent TravelDesk returns: not known before it is recorded, also at 100%", () => {
    expect(requestRefundMinor(manualLockSnapshot(75, UNTIL), 22_900n)).toBeNull();
    expect(requestRefundMinor(manualLockSnapshot(100, null), 22_900n)).toBeNull();
    expect(requestRefundMinor(returned(75, 40), 22_900n)).toBe(9_160n);
    expect(requestRefundMinor(returned(75, 75), 22_900n)).toBe(17_175n);
    expect(requestRefundMinor(returned(100, 50), 101n)).toBe(50n);
    expect(requestRefundMinor(returned(100, 0), 22_900n)).toBe(0n);
  });

  it("a record it cannot trust, or a payable it cannot tell, is never read as nothing owed", () => {
    expect(requestRefundMinor(returned(75, 76), 22_900n)).toBeNull();
    expect(requestRefundMinor({ mode: "manual", returnedPercent: 0 }, 22_900n)).toBeNull();
    for (const p of [null, 0n]) expect(requestRefundMinor(returned(75, 0), p)).toBeNull();
  });
});

describe("withoutLateReads", () => {
  it("a new request does not take over what was recorded on the ended one", () => {
    const at = new Date(UNTIL);
    const ended = { ...full, ...manualLockSnapshot(100, null), ...handedOverSnapshot(at), ...returnedSnapshot(100, "staff-1", at) };
    expect(withoutLateReads(ended)).toEqual({ ...full, ...manualLockSnapshot(100, null) });
    expect(requestRefundMinor(withoutLateReads(ended), 22_900n)).toBeNull();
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
