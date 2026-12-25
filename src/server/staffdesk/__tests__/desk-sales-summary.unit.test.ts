import { describe, expect, it } from "vitest";
import { salesRangeBounds } from "../desk-review.service";
import { sumByAgent, type CountedSale } from "../desk-sales-summary.service";

/** The pure rules of "Sales by agent". Synthetic amounts only. */

const sale = (staffId: string, over: Partial<CountedSale> = {}): CountedSale => ({ staffId, aedMinor: 45_000, byLink: false, cancelled: false, reviewed: true, ...over });

it("sums per agent and over all, highest value first, and keeps a cancelled sale in the value", () => {
  const { all, agents } = sumByAgent([sale("a"), sale("b", { aedMinor: 100_000, byLink: true, reviewed: false }), sale("a", { cancelled: true, byLink: true })]);
  expect([...agents]).toEqual([
    ["b", { sales: 1, valueAedMinor: 100_000, byQr: 0, byLink: 1, cancelled: 0, cancelledAedMinor: 0, notReviewed: 1 }],
    ["a", { sales: 2, valueAedMinor: 90_000, byQr: 1, byLink: 1, cancelled: 1, cancelledAedMinor: 45_000, notReviewed: 0 }],
  ]);
  expect(all).toEqual({ sales: 3, valueAedMinor: 190_000, byQr: 1, byLink: 2, cancelled: 1, cancelledAedMinor: 45_000, notReviewed: 1 });
  expect(sumByAgent([])).toMatchObject({ all: { sales: 0, valueAedMinor: 0 } });
});

describe("a range of Dubai days", () => {
  it("starts and ends at midnight in Dubai", () => {
    expect(salesRangeBounds({ from: "2026-12-01", to: "2026-12-25" })).toEqual({ gte: new Date("2026-11-30T20:00:00Z"), lt: new Date("2026-12-25T20:00:00Z") });
  });
  it("refuses more than 92 days, the wrong order and no date", () => {
    expect(() => salesRangeBounds({ from: "2026-09-25", to: "2026-12-25" })).not.toThrow();
    for (const range of [{ from: "2026-09-24", to: "2026-12-25" }, { from: "2026-12-25", to: "2026-12-24" }, { from: "soon", to: "2026-12-24" }]) expect(() => salesRangeBounds(range)).toThrow(expect.objectContaining({ code: "VALIDATION_FAILED" }));
  });
});
