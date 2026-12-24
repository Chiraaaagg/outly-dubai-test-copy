import { describe, expect, it } from "vitest";
import {
  HOME_RAIL_MAX,
  bookableRank,
  goodPlacesToStart,
  homeRailOrder,
  isOtherLanguageGuideTour,
} from "@/lib/catalog/home-order";
import type { Activity } from "@/lib/types";

/**
 * Home rail order (build plan 11, B5-0; preview P01 section 3): bookable
 * online first, then price, one card per attraction, at most 8, stable.
 * Synthetic listings only.
 */

type L = Pick<Activity, "slug" | "title" | "tier" | "price" | "quoteOnly" | "fulfilmentMode" | "variants" | "attractionSlug">;

const l = (slug: string, over: Partial<L> & { inr?: number } = {}): L => {
  const inr = over.inr ?? 1000;
  return {
    slug,
    title: `Synthetic ${slug}`,
    tier: "B",
    price: { adult: { inr, aed: inr / 25 } },
    quoteOnly: false,
    fulfilmentMode: "instant",
    variants: [],
    ...over,
  };
};

const slugs = (list: readonly L[]) => list.map((a) => a.slug);

describe("bookableRank", () => {
  it("online, then checked first, then price on request", () => {
    expect(bookableRank(l("a"))).toBe(0);
    expect(bookableRank(l("b", { fulfilmentMode: "inquiry" as Activity["fulfilmentMode"] }))).toBe(1);
    expect(bookableRank(l("c", { quoteOnly: true }))).toBe(1);
    expect(bookableRank(l("d", { inr: 0 }))).toBe(2);
  });
});

describe("homeRailOrder", () => {
  it("bookable online first, then by price, ties in catalogue order", () => {
    const list = [
      l("inquiry-cheap", { inr: 500, fulfilmentMode: "inquiry" as Activity["fulfilmentMode"] }),
      l("online-dear", { inr: 3000 }),
      l("on-request", { inr: 0 }),
      l("online-cheap", { inr: 800 }),
      l("online-tie-1", { inr: 1500 }),
      l("online-tie-2", { inr: 1500 }),
    ];
    expect(slugs(homeRailOrder(list))).toEqual([
      "online-cheap",
      "online-tie-1",
      "online-tie-2",
      "online-dear",
      "inquiry-cheap",
      "on-request",
    ]);
  });

  it("is stable: the same input gives the same output", () => {
    const list = Array.from({ length: 12 }, (_, i) => l(`s${i}`, { inr: 1000 + (i % 3) * 100 }));
    expect(slugs(homeRailOrder(list))).toEqual(slugs(homeRailOrder([...list])));
  });

  it("keeps one card per attraction, the first in order", () => {
    const list = [
      l("frame-evening", { inr: 900, attractionSlug: "synthetic-frame" }),
      l("frame-morning", { inr: 700, attractionSlug: "synthetic-frame" }),
      l("other", { inr: 800 }),
    ];
    expect(slugs(homeRailOrder(list))).toEqual(["frame-morning", "other"]);
  });

  it("caps at 8 by default and never repeats a slug", () => {
    expect(HOME_RAIL_MAX).toBe(8);
    const list = Array.from({ length: 20 }, (_, i) => l(`s${i}`, { inr: 1000 + i }));
    expect(homeRailOrder(list)).toHaveLength(8);
    expect(homeRailOrder(list, 3)).toHaveLength(3);
    expect(slugs(homeRailOrder([l("dup"), l("dup")]))).toEqual(["dup"]);
  });

  it("does not change a price", () => {
    const a = l("a", { inr: 1234 });
    const [out] = homeRailOrder([a]);
    expect(out.price).toBe(a.price);
  });
});

describe("goodPlacesToStart", () => {
  it("leaves out Tier A and D and other-language guide tours", () => {
    const list = [
      l("tier-a", { tier: "A" }),
      l("tier-d", { tier: "D" }),
      l("russian", { title: "Dubai city tour with a Russian-speaking guide" }),
      l("tier-c", { tier: "C" }),
      l("tier-b"),
    ];
    expect(slugs(goodPlacesToStart(list))).toEqual(["tier-c", "tier-b"]);
  });
});

describe("isOtherLanguageGuideTour", () => {
  it("matches a named guide language other than English or Hindi", () => {
    expect(isOtherLanguageGuideTour({ title: "Old Dubai walk, German-speaking guide" })).toBe(true);
    expect(isOtherLanguageGuideTour({ title: "Desert safari tour in Russian" })).toBe(true);
    expect(isOtherLanguageGuideTour({ title: "City tour with a Hindi-speaking guide" })).toBe(false);
    expect(isOtherLanguageGuideTour({ title: "English-speaking guided tour" })).toBe(false);
    expect(isOtherLanguageGuideTour({ title: "Arabic coffee and dates at the camp" })).toBe(false);
  });
});
