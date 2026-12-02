import { describe, expect, it } from "vitest";
import { periodBounds, periodLabel, previousPeriod } from "../fiscal-export-csv";

// Batch D: a malformed period used to give "NaN-NaN", an invalid Date or "Invalid Date" silently.
describe("fiscal export periods refuse a malformed period", () => {
  const malformed = ["", "2026", "2026-", "-11", "2026-xx", "abcd-11", "2026-11-01", "2026-00", "2026-13", "2026-1.5"];

  it.each(malformed)("previousPeriod(%j) throws", (period) => {
    expect(() => previousPeriod(period)).toThrow("Malformed fiscal period");
  });

  it.each(malformed)("periodBounds(%j) throws", (period) => {
    expect(() => periodBounds(period)).toThrow("Malformed fiscal period");
  });

  it.each(malformed)("periodLabel(%j) throws", (period) => {
    expect(() => periodLabel(period)).toThrow("Malformed fiscal period");
  });

  it("keeps well-formed periods as before", () => {
    expect(previousPeriod("2027-01")).toBe("2026-12");
    expect(previousPeriod("2026-10")).toBe("2026-09");
    expect(periodBounds("2026-01")).toEqual({ from: new Date("2025-12-31T20:00:00Z"), to: new Date("2026-01-31T20:00:00Z") });
    expect(periodLabel("2026-02")).toBe("February 2026");
  });
});
