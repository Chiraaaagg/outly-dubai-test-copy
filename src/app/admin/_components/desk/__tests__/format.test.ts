import { describe, expect, it } from "vitest";
import { addDays, dateKey, digitsOf, fmt12, fmtAed, fmtBps, fmtDayTime, fmtGuests, fmtKey, fmtLeft, fmtMinor, fmtTime, startMs } from "../format";

/** Shared Desk formatting: Dubai time whatever the machine's zone, fils to AED, the countdown. */

describe("Dubai dates and times", () => {
  it("prints an ISO moment, epoch milliseconds and a Date alike, in Dubai time", () => {
    const iso = "2026-12-25T11:00:00.000Z";
    for (const at of [iso, Date.parse(iso), new Date(iso)]) {
      expect(fmtTime(at)).toBe("15:00");
      expect(fmtDayTime(at)).toBe("Fri 25 Dec, 15:00");
    }
  });

  it("a late UTC evening is already the next day in Dubai", () => {
    expect(dateKey("2026-12-24T20:30:00.000Z")).toBe("2026-12-25");
    expect(fmtTime("2026-12-24T20:00:00.000Z")).toBe("00:00");
  });

  it("reads a service date and a start time as Dubai's", () => {
    expect(startMs("2026-12-25", "15:00")).toBe(Date.parse("2026-12-25T11:00:00.000Z"));
    expect(fmtKey("2026-12-25")).toBe("Fri 25 Dec");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect([fmt12("00:05"), fmt12("12:00"), fmt12("15:00")]).toEqual(["12:05 am", "12:00 pm", "3:00 pm"]);
  });
});

describe("money, time left and people", () => {
  it("prints fils as AED with two decimals, and another currency under its own code", () => {
    expect(fmtAed(250_000)).toBe("AED 2,500.00");
    expect(fmtAed(5)).toBe("AED 0.05");
    expect(fmtAed(-1_050)).toBe("-AED 10.50");
    expect(fmtMinor(5_600_000, "INR")).toBe("INR 56,000.00");
    expect(fmtBps(1540)).toBe("15.4%");
  });

  it("counts down in minutes and seconds, in hours above one hour, and stops at zero", () => {
    expect(fmtLeft(545_000)).toBe("9:05");
    expect(fmtLeft(3 * 3_600_000 + 20 * 60_000)).toBe("3 h 20 min");
    expect(fmtLeft(-1)).toBe("0:00");
  });

  it("names guests and keeps the digits of a phone", () => {
    expect(fmtGuests(1, 0)).toBe("1 adult");
    expect(fmtGuests(2, 1)).toBe("2 adults, 1 child");
    expect(fmtGuests(2, 3)).toBe("2 adults, 3 children");
    expect(digitsOf("+971 50 000 0177")).toBe("971500000177");
  });
});
