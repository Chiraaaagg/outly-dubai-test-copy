import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { comboSavings, resolvedPartCount } from "../catalog/combo-savings";
import type { Activity, Combo } from "../types";

/**
 * Combo saving from today's part prices (frontend review 140, FR-2; owner
 * change 3; build plan 07 §1.3). The hand-typed separate price is never read.
 */

type Part = Pick<Activity, "slug" | "price">;
const part = (slug: string, inr: number, aed: number): Part => ({ slug, price: { adult: { inr, aed } } });

/** A combo whose `separatePrice` throws if anything reads it. */
function combo(includedSlugs: string[], bundlePrice: { inr: number; aed: number }): Pick<Combo, "includedSlugs" | "bundlePrice"> {
  const c = { includedSlugs, bundlePrice };
  Object.defineProperty(c, "separatePrice", {
    enumerable: true,
    get() {
      throw new Error("separatePrice must not be read");
    },
  });
  return c;
}

const parts = [part("frame", 1200, 55), part("aquarium", 2600, 120), part("dhow", 2400, 110)];

describe("comboSavings", () => {
  it("an unresolved slug → incomplete", () => {
    expect(comboSavings(combo(["frame", "gone-fixture"], { inr: 3000, aed: 140 }), parts)).toEqual({ state: "incomplete" });
  });

  it("a part with no price → incomplete", () => {
    expect(comboSavings(combo(["frame", "free"], { inr: 1000, aed: 45 }), [...parts, part("free", 0, 0)])).toEqual({ state: "incomplete" });
  });

  it("a combo with no parts → incomplete", () => {
    expect(comboSavings(combo([], { inr: 1000, aed: 45 }), parts)).toEqual({ state: "incomplete" });
  });

  it("a bundle with no price → incomplete (never a saving of the whole price)", () => {
    expect(comboSavings(combo(["frame", "aquarium"], { inr: 0, aed: 0 }), parts)).toEqual({ state: "incomplete" });
  });

  it("equal sums → no_saving, with today's separate total", () => {
    expect(comboSavings(combo(["frame", "aquarium"], { inr: 3800, aed: 175 }), parts)).toEqual({
      state: "no_saving",
      separate: { inr: 3800, aed: 175 },
    });
  });

  it("a bundle above the parts → no_saving", () => {
    expect(comboSavings(combo(["frame"], { inr: 1500, aed: 70 }), parts)).toEqual({ state: "no_saving", separate: { inr: 1200, aed: 55 } });
  });

  it("positive saving in both currencies → saving, computed from the parts", () => {
    expect(comboSavings(combo(["frame", "aquarium", "dhow"], { inr: 5600, aed: 255 }), parts)).toEqual({
      state: "saving",
      separate: { inr: 6200, aed: 285 },
      saving: { inr: 600, aed: 30 },
    });
  });

  it("a saving in one currency only → no_saving", () => {
    expect(comboSavings(combo(["frame", "aquarium"], { inr: 3700, aed: 175 }), parts)).toEqual({
      state: "no_saving",
      separate: { inr: 3800, aed: 175 },
    });
  });

  it("keeps the order and count of includedSlugs (a part listed twice counts twice)", () => {
    expect(comboSavings(combo(["frame", "frame"], { inr: 2000, aed: 100 }), parts)).toEqual({
      state: "saving",
      separate: { inr: 2400, aed: 110 },
      saving: { inr: 400, aed: 10 },
    });
  });

  it("never reads separatePrice (source check)", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/catalog/combo-savings.ts"), "utf8");
    expect(src).not.toContain("separatePrice");
  });
});

describe("resolvedPartCount", () => {
  it("counts only the parts that resolve, each slug once", () => {
    expect(resolvedPartCount({ includedSlugs: ["frame", "old-slug", "dhow", "frame"] }, parts)).toBe(2);
  });

  it("is zero when nothing resolves", () => {
    expect(resolvedPartCount({ includedSlugs: ["old-1", "old-2"] }, parts)).toBe(0);
  });
});
