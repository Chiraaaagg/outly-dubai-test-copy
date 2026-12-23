import { describe, expect, it } from "vitest";
import { activities } from "../data/activities";
import { matches, parsePriceCcy, PRICE_STEPS, searchActivities, suggest } from "../search";
import type { Activity } from "../types";

/**
 * Price filtering follows the currency the visitor sees (frontend review 140,
 * FR-24; build plan 07 and 10, B2-3). The URL carries `maxPrice` and
 * `priceCcy`; a URL with no `priceCcy` is rupees, so old links keep working.
 * Runs on one development fixture with a synthetic adult price.
 */

const priced = (inr: number, aed: number): Activity => ({
  ...activities[0],
  price: { ...activities[0].price, adult: { inr, aed } },
});

// AED 140 (about USD 38), ₹3,500.
const a = priced(3500, 140);

describe("price steps", () => {
  it("are the plan's steps per display currency", () => {
    expect(PRICE_STEPS.INR).toEqual([3000, 6000, 10000]);
    expect(PRICE_STEPS.AED).toEqual([150, 300, 500]);
    expect(PRICE_STEPS.USD).toEqual([40, 80, 140]);
  });
});

describe("matches() compares in the chosen currency", () => {
  it("an AED step filters on the AED price", () => {
    expect(matches(a, { maxPrice: 150, priceCcy: "AED" })).toBe(true);
    expect(matches(a, { maxPrice: 150, priceCcy: "AED" })).not.toBe(matches(a, { maxPrice: 150 }));
    expect(matches(priced(3500, 160), { maxPrice: 150, priceCcy: "AED" })).toBe(false);
  });

  it("a USD step filters on the dollar figure derived from AED", () => {
    expect(matches(a, { maxPrice: 40, priceCcy: "USD" })).toBe(true);
    expect(matches(priced(3500, 300), { maxPrice: 40, priceCcy: "USD" })).toBe(false);
  });

  it("a legacy URL (no priceCcy) is rupees", () => {
    expect(matches(a, { maxPrice: 3000 })).toBe(false);
    expect(matches(a, { maxPrice: 6000 })).toBe(true);
    expect(matches(a, { maxPrice: 6000 })).toBe(matches(a, { maxPrice: 6000, priceCcy: "INR" }));
  });
});

describe("parsePriceCcy", () => {
  it("accepts the three display currencies and nothing else", () => {
    expect(parsePriceCcy("AED")).toBe("AED");
    expect(parsePriceCcy("USD")).toBe("USD");
    expect(parsePriceCcy("INR")).toBe("INR");
    expect(parsePriceCcy(null)).toBeUndefined();
    expect(parsePriceCcy(undefined)).toBeUndefined();
    expect(parsePriceCcy("GBP")).toBeUndefined();
    expect(parsePriceCcy("aed")).toBeUndefined();
  });
});

describe("the relaxed-price message names the amount in its own currency", () => {
  it("AED step", () => {
    const relaxed = searchActivities({ maxPrice: 100, priceCcy: "AED" }, [a]).relaxed;
    expect(relaxed?.message).toContain("Nothing under AED 100 matches.");
    expect(relaxed?.message).not.toContain("₹");
  });

  it("legacy step is rupees", () => {
    const relaxed = searchActivities({ maxPrice: 100 }, [a]).relaxed;
    expect(relaxed?.message).toContain("Nothing under ₹100 matches.");
  });
});

describe("suggestions carry the price, not a rupee string", () => {
  it("a priced listing has price set and no amount in its sub line", () => {
    const [hit] = suggest(a.title, 1, [a]);
    expect(hit.price).toEqual({ inr: 3500, aed: 140 });
    expect(hit.sub).not.toMatch(/₹|AED|\$|from/);
  });

  it("a listing with no price says so and carries no price", () => {
    const [hit] = suggest(a.title, 1, [priced(0, 0)]);
    expect(hit.price).toBeUndefined();
    expect(hit.sub).toContain("Price on request");
  });
});
