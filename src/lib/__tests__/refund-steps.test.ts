import { describe, expect, it } from "vitest";
import { currentRefundStep, partialRefundMinor, partialRefundSteps, readRefundSteps, type RefundRule } from "../refund-steps";
import { freeCancellationCopy } from "../utils";

/** 12 Jan 2027, 21:00 in Dubai: the cruise of the test-system run. */
const START = "2027-01-12T17:00:00.000Z";
const FULL = "2027-01-09T17:00:00.000Z";
const NOW = new Date("2026-12-25T08:00:00Z");
const TICKET: RefundRule[] = [
  { moreThanHours: 24, refundPercent: 50 },
  { moreThanHours: 48, refundPercent: 75 },
  { moreThanHours: 72, refundPercent: 100 },
];
const steps = (rules: RefundRule[] | null, over: { fullUntilUtc?: string | null; now?: Date } = {}) =>
  partialRefundSteps({ rules, startUtc: START, basis: "slot_start", fullUntilUtc: FULL, now: NOW, ...over });
const short = (s: ReturnType<typeof steps>) => s?.steps.map((x) => `${x.percent}@${x.moreThanHours}`) ?? null;

describe("partialRefundSteps", () => {
  it("reads the ticket's steps in any order", () => {
    expect(steps(TICKET)).toEqual({
      v: 1,
      basis: "slot_start",
      startUtc: START,
      steps: [
        { percent: 75, moreThanHours: 48, untilUtc: "2027-01-10T17:00:00.000Z" },
        { percent: 50, moreThanHours: 24, untilUtc: "2027-01-11T17:00:00.000Z" },
      ],
    });
    expect(steps([...TICKET].reverse())).toEqual(steps(TICKET));
  });

  it.each<[string, RefundRule[] | null]>([
    ["no policy", null],
    ["an empty policy", []],
    ["only a full refund", [{ moreThanHours: 72, refundPercent: 100 }]],
    ["0 hours, 0 percent", [{ moreThanHours: 0, refundPercent: 0 }]],
    ["a percent above 100", [...TICKET, { moreThanHours: 12, refundPercent: 150 }]],
    ["a negative percent", [...TICKET, { moreThanHours: 12, refundPercent: -5 }]],
    ["negative hours", [...TICKET, { moreThanHours: -1, refundPercent: 25 }]],
    ["part hours", [{ moreThanHours: 24.5, refundPercent: 50 }]],
    ["no number", [{ moreThanHours: Number.NaN, refundPercent: 50 }]],
  ])("promises nothing for %s", (_name, rules) => {
    expect(steps(rules)).toBeNull();
  });

  it("takes the lower percent of two rules for the same hours", () => {
    expect(short(steps([{ moreThanHours: 24, refundPercent: 50 }, { moreThanHours: 24, refundPercent: 25 }]))).toEqual(["25@24"]);
  });

  it("never pays more nearer the start than further away", () => {
    expect(short(steps([{ moreThanHours: 48, refundPercent: 50 }, { moreThanHours: 24, refundPercent: 75 }]))).toEqual(["50@24"]);
    expect(steps([{ moreThanHours: 48, refundPercent: 0 }, { moreThanHours: 24, refundPercent: 50 }])).toBeNull();
  });

  it("leaves out a step that ends no later than the full refund, or is already over", () => {
    expect(short(steps(TICKET, { fullUntilUtc: "2027-01-10T17:00:00.000Z" }))).toEqual(["50@24"]);
    expect(short(steps(TICKET, { fullUntilUtc: null, now: new Date("2027-01-10T17:00:00Z") }))).toEqual(["50@24"]);
    expect(steps(TICKET, { now: new Date("2027-01-11T17:00:00Z") })).toBeNull();
  });
});

describe("currentRefundStep", () => {
  const s = steps(TICKET);
  it("gives the highest step still open; the deadline itself is too late", () => {
    expect(currentRefundStep(s, new Date("2027-01-10T16:59:59.999Z"))?.percent).toBe(75);
    expect(currentRefundStep(s, new Date("2027-01-10T17:00:00.000Z"))?.percent).toBe(50);
    expect(currentRefundStep(s, new Date("2027-01-11T17:00:00.000Z"))).toBeNull();
    expect(currentRefundStep(null, NOW)).toBeNull();
  });
});

describe("partialRefundMinor", () => {
  it("rounds down to a whole fil or paisa", () => {
    expect(partialRefundMinor(22900n, 75)).toBe(17175n);
    expect(partialRefundMinor(22999n, 75)).toBe(17249n);
    expect(partialRefundMinor(1n, 50)).toBe(0n);
    expect(partialRefundMinor(0n, 50)).toBe(0n);
  });
  it("refuses a percent that is not one", () => {
    for (const p of [0, -1, 101, 12.5, Number.NaN]) expect(() => partialRefundMinor(100n, p)).toThrow(RangeError);
  });
});

describe("readRefundSteps", () => {
  it("reads back what was stored", () => {
    expect(readRefundSteps(JSON.parse(JSON.stringify(steps(TICKET))))).toEqual(steps(TICKET));
  });
  it("refuses anything else", () => {
    const good = steps(TICKET)!;
    const [a, b] = good.steps as [(typeof good.steps)[0], (typeof good.steps)[0]];
    for (const bad of [undefined, null, {}, "x", { ...good, v: 2 }, { ...good, steps: [] }, { ...good, steps: [b, a] }, { ...good, startUtc: "soon" }, { ...good, steps: [{ ...a, percent: 100 }] }, { ...good, steps: [{ ...a, untilUtc: b.untilUtc }] }]) {
      expect(readRefundSteps(bad)).toBeNull();
    }
  });
});

describe("freeCancellationCopy with steps", () => {
  it("says the ticket's steps in Dubai time", () => {
    expect(freeCancellationCopy(FULL, steps(TICKET))).toBe(
      "Free cancellation until Sat 9 Jan 2027, 21:00 Dubai time. Then up to 75% back until Sun 10 Jan 2027, 21:00, then up to 50% back until Mon 11 Jan 2027, 21:00. After that, no refund.",
    );
    expect(freeCancellationCopy(null, steps(TICKET))).toBe(
      "If you cancel, you get up to 75% back until Sun 10 Jan 2027, 21:00, then up to 50% back until Mon 11 Jan 2027, 21:00, Dubai time. After that, no refund.",
    );
  });
  it("keeps the old words when there are none", () => {
    expect(freeCancellationCopy(FULL)).toBe("Free cancellation until Sat 9 Jan 2027, 21:00 Dubai time. After that, the booking is non-refundable.");
    expect(freeCancellationCopy(null)).toBe("This booking is non-refundable once confirmed.");
  });
});
