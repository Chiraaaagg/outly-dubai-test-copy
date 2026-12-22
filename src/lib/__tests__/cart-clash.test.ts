import { describe, expect, it } from "vitest";
import { CLASH_WINDOW_MINUTES, clashSentence, findClashes, shortDay, startMinutes, type ClashLine } from "../cart-clash";

/**
 * Cart clash check (frontend review 140, B4-2, preview P14). Real times are
 * compared in minutes; the old check compared the hour digits only. Synthetic
 * lines.
 */

const line = (id: string, time: string, over: Partial<ClashLine> = {}): ClashLine => ({
  id,
  title: `Synthetic ${id}`,
  date: "2026-12-05",
  time,
  durationMinutes: 60,
  ...over,
});

describe("shortDay", () => {
  it("writes the day as the preview does", () => {
    expect(shortDay("2026-12-05")).toBe("Sat 5 Dec");
    expect(shortDay("2027-01-01")).toBe("Fri 1 Jan");
  });
});

describe("startMinutes", () => {
  it("reads 24-hour and 12-hour clock times", () => {
    expect(startMinutes("09:00")).toBe(540);
    expect(startMinutes("9:30")).toBe(570);
    expect(startMinutes("17:00")).toBe(1020);
    expect(startMinutes("5:30 pm")).toBe(1050);
    expect(startMinutes("12:15 AM")).toBe(15);
    expect(startMinutes("12:00 pm")).toBe(720);
  });

  it("returns null for anything that is not a clock time", () => {
    expect(startMinutes("Flexible")).toBeNull();
    expect(startMinutes("We'll sequence your slots")).toBeNull();
    expect(startMinutes("")).toBeNull();
    expect(startMinutes("25:00")).toBeNull();
    expect(startMinutes("10:75")).toBeNull();
    expect(startMinutes("13:00 pm")).toBeNull();
  });
});

describe("findClashes", () => {
  it("uses a four-hour window", () => {
    expect(CLASH_WINDOW_MINUTES).toBe(240);
  });

  it("flags the preview's pair, 09:00 and 12:30 on one day", () => {
    const clashes = findClashes([line("frame", "09:00"), line("cruise", "12:30")]);
    expect(clashes).toHaveLength(1);
    expect(clashes[0].first.id).toBe("frame");
    expect(clashes[0].second.id).toBe("cruise");
  });

  it("compares minutes, not hour digits", () => {
    // 3 h 01 min apart: the old hour-digit check (9 vs 13) missed this.
    expect(findClashes([line("a", "09:59"), line("b", "13:00")])).toHaveLength(1);
    // Exactly four hours apart and the first is over: no clash.
    expect(findClashes([line("a", "09:00"), line("b", "13:00")])).toHaveLength(0);
  });

  it("flags a later start while the earlier line is still running", () => {
    const safari = line("safari", "14:00", { durationMinutes: 360 });
    expect(findClashes([safari, line("dinner", "19:00")])).toHaveLength(1);
    expect(findClashes([safari, line("dinner", "20:00")])).toHaveLength(0);
  });

  it("never pairs lines on different days or lines without a clock time", () => {
    expect(findClashes([line("a", "09:00"), line("b", "10:00", { date: "2026-12-06" })])).toHaveLength(0);
    expect(findClashes([line("a", "09:00"), line("b", "Flexible")])).toHaveLength(0);
  });

  it("orders each pair by start time, whatever the input order", () => {
    const [c] = findClashes([line("late", "11:00"), line("early", "10:00")]);
    expect(c.first.id).toBe("early");
    expect(c.second.id).toBe("late");
  });
});

describe("clashSentence", () => {
  it("names both lines, both times and the day", () => {
    const [c] = findClashes([
      line("frame", "09:00", { title: "Dubai Frame" }),
      line("cruise", "12:30", { title: "Marina cruise" }),
    ]);
    expect(clashSentence(c)).toBe("Dubai Frame at 09:00 and Marina cruise at 12:30 are close together on Sat 5 Dec.");
  });
});
