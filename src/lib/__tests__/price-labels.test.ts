import { describe, expect, it } from "vitest";
import { FREE_EXTRA_TEXT, extraUnitLabel, isFreeExtra, optionPriceLabel, referencePriceCaption } from "../catalog/price-labels";
import { computeBreakdown, type PricedActivity } from "../pricing";
import type { AddOn, PaxCount, Variant } from "../types";

/**
 * Option and extra price labels (frontend review 140, build plan 11 §1.4,
 * package B3-0). An option shows its own price, never a difference; a private
 * option's party price is the figure `computeBreakdown` charges. Synthetic data.
 */

const variant = (id: string, over: Partial<Variant> = {}): Variant => ({
  id,
  name: id,
  blurb: "",
  delta: { inr: 0, aed: 0 },
  highlights: [],
  isPrivate: false,
  ...over,
});

const addOn = (id: string, over: Partial<AddOn> = {}): AddOn => ({
  id,
  name: id,
  description: "",
  price: { inr: 2000, aed: 90 },
  perPerson: true,
  category: "access",
  ...over,
});

function activity(over: Partial<PricedActivity> = {}): PricedActivity {
  return {
    slug: "synthetic-safari",
    title: "Synthetic safari",
    images: ["/x.jpg"],
    price: { adult: { inr: 3000, aed: 135 }, child: { inr: 2000, aed: 90 } },
    variants: [
      variant("shared", { recommended: true }),
      variant("premium", { delta: { inr: 1100, aed: 50 } }),
      variant("budget", { delta: { inr: -500, aed: -20 } }),
      variant("private", { isPrivate: true, delta: { inr: 4000, aed: 180 } }),
    ],
    addOns: [addOn("quad")],
    quoteOnly: false,
    confirmation: "instant",
    fulfilmentMode: "instant",
    freeCancellationHours: 24,
    durationMinutes: 360,
    ...over,
  };
}

const PAX: PaxCount = { adult: 2, child: 1, infant: 0, senior: 0 };

describe("optionPriceLabel", () => {
  it("a shared option shows its own adult price, per adult", () => {
    expect(optionPriceLabel(activity(), "shared", PAX)).toEqual({ amount: { inr: 3000, aed: 135 }, unit: "per adult", party: false });
    expect(optionPriceLabel(activity(), "premium", PAX)).toEqual({ amount: { inr: 4100, aed: 185 }, unit: "per adult", party: false });
  });

  it("a negative difference gives a lower own price, never a minus sign", () => {
    const label = optionPriceLabel(activity(), "budget", PAX);
    expect(label?.amount).toEqual({ inr: 2500, aed: 115 });
    expect(label?.amount.inr).toBeGreaterThan(0);
    expect(label?.unit).toBe("per adult");
    expect(JSON.stringify(label)).not.toMatch(/[+-]\s?\d/);
  });

  it("a private option's party price equals the breakdown total for the current guests, extras left out", () => {
    const a = activity();
    const label = optionPriceLabel(a, "private", PAX);
    const expected = computeBreakdown(a, PAX, "private", []).total;
    expect(label).toEqual({ amount: expected, unit: "for your 3 guests", party: true });
    // Extras chosen elsewhere do not leak into the option's own price.
    expect(label?.amount).not.toEqual(computeBreakdown(a, PAX, "private", ["quad"]).total);
  });

  it("one guest reads singular", () => {
    expect(optionPriceLabel(activity(), "private", { adult: 1, child: 0, infant: 0, senior: 0 })?.unit).toBe("for your 1 guest");
  });

  it("a private option with no guests chosen falls back to its adult price", () => {
    expect(optionPriceLabel(activity(), "private", { adult: 0, child: 0, infant: 0, senior: 0 })).toEqual({
      amount: { inr: 7000, aed: 315 },
      unit: "per adult",
      party: false,
    });
  });

  it("no price to show: on request, quote only, or an unknown option", () => {
    expect(optionPriceLabel(activity({ price: { adult: { inr: 0, aed: 0 } } }), "shared", PAX)).toBeNull();
    expect(optionPriceLabel(activity({ quoteOnly: true }), "shared", PAX)).toBeNull();
    expect(optionPriceLabel(activity(), "does-not-exist", PAX)).toBeNull();
  });

  it("no variant id picks the recommended option, as the widget does", () => {
    expect(optionPriceLabel(activity(), undefined, PAX)?.amount).toEqual({ inr: 3000, aed: 135 });
  });

  it("never changes the activity it reads", () => {
    const a = activity();
    const before = JSON.stringify(a);
    optionPriceLabel(a, "private", PAX);
    expect(JSON.stringify(a)).toBe(before);
  });
});

describe("extras", () => {
  it("unit follows perPerson: per guest or per booking", () => {
    expect(extraUnitLabel(addOn("a", { perPerson: true }))).toBe("per guest");
    expect(extraUnitLabel(addOn("b", { perPerson: false }))).toBe("per booking");
  });

  it("a free extra reads No extra charge", () => {
    expect(isFreeExtra(addOn("c", { price: { inr: 0, aed: 0 } }))).toBe(true);
    expect(isFreeExtra(addOn("d"))).toBe(false);
    expect(FREE_EXTRA_TEXT).toBe("No extra charge");
  });
});

describe("referencePriceCaption", () => {
  it("is null while no source field exists, even with compareAt set (D-4, B-8)", () => {
    expect(referencePriceCaption(activity({ price: { adult: { inr: 3000, aed: 135 }, compareAt: { inr: 5000, aed: 220 } } }))).toBeNull();
  });
});
