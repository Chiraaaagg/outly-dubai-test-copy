import { describe, expect, it } from "vitest";
import { COLLECTION_FALLBACK, byCategory, byDietary, bySuitability, resolveCurated, titleIncludes } from "../catalog/curated";
import type { Activity } from "../types";

/**
 * Curated lists resolve before they render (frontend review 140, FR-3; build
 * plan 07 §1.4).
 */

type Item = { slug: string; tag?: string };
const catalogue: Item[] = [
  { slug: "a", tag: "kids" },
  { slug: "b" },
  { slug: "c", tag: "kids" },
  { slug: "d", tag: "kids" },
  { slug: "e" },
];
const kids = (cat: readonly Item[]) => cat.filter((i) => i.tag === "kids");

describe("resolveCurated", () => {
  it("none of the slugs present and no fallback → none, with no items", () => {
    expect(resolveCurated({ slugs: ["old-1", "old-2"], catalogue, min: 1 })).toEqual({ items: [], source: "none" });
  });

  it("none of the slugs present and a fallback that is too short → none", () => {
    expect(resolveCurated({ slugs: ["old-1"], catalogue, min: 4, fallback: kids })).toEqual({ items: [], source: "none" });
  });

  it("too few curated hits → the fallback rule is used", () => {
    const r = resolveCurated({ slugs: ["b", "old-1"], catalogue, min: 3, fallback: kids });
    expect(r.source).toBe("rule");
    expect(r.items.map((i) => i.slug)).toEqual(["a", "c", "d"]);
  });

  it("enough curated hits → curated, in the order of slugs, skipping missing ones", () => {
    const r = resolveCurated({ slugs: ["e", "old-1", "b", "a"], catalogue, min: 3, fallback: kids });
    expect(r.source).toBe("curated");
    expect(r.items.map((i) => i.slug)).toEqual(["e", "b", "a"]);
  });

  it("the count to print is items.length, after the limit", () => {
    const r = resolveCurated({ slugs: ["e", "b", "a", "c"], catalogue, min: 2, limit: 3 });
    expect(r.items).toHaveLength(3);
    expect(r.items.map((i) => i.slug)).toEqual(["e", "b", "a"]);
  });

  it("a slug listed twice appears once", () => {
    const r = resolveCurated({ slugs: ["a", "a", "b"], catalogue, min: 1 });
    expect(r.items.map((i) => i.slug)).toEqual(["a", "b"]);
  });

  it("min 0 still never returns an empty section", () => {
    expect(resolveCurated({ slugs: [], catalogue, min: 0 })).toEqual({ items: [], source: "none" });
  });
});

describe("shared fallback rules", () => {
  const listing = (slug: string, over: Partial<Activity>) =>
    ({ slug, title: slug, categorySlug: "other", suitability: [], dietary: [], ...over }) as unknown as Activity;
  const list = [
    listing("kids-safari", { title: "Desert Safari for Kids", categorySlug: "desert-safari", suitability: ["kids"] }),
    listing("jain-dinner", { title: "Dhow Dinner", categorySlug: "cruises-yachts", dietary: ["jain"] }),
    listing("abu-tour", { title: "Abu Dhabi City Tour", suitability: ["couples", "seniors"] }),
  ];
  const slugs = (items: Activity[]) => items.map((a) => a.slug);

  it("match on suitability, category, dietary and title", () => {
    expect(slugs(bySuitability("kids")(list))).toEqual(["kids-safari"]);
    expect(slugs(byCategory("cruises-yachts")(list))).toEqual(["jain-dinner"]);
    expect(slugs(byDietary("jain", "veg")(list))).toEqual(["jain-dinner"]);
    expect(slugs(titleIncludes("ABU DHABI")(list))).toEqual(["abu-tour"]);
  });

  it("each collection rule means the same thing as the collection", () => {
    expect(slugs(COLLECTION_FALLBACK["dubai-with-kids"](list))).toEqual(["kids-safari"]);
    expect(slugs(COLLECTION_FALLBACK["dubai-honeymoon"](list))).toEqual(["abu-tour"]);
    expect(slugs(COLLECTION_FALLBACK["senior-friendly"](list))).toEqual(["abu-tour"]);
    expect(slugs(COLLECTION_FALLBACK["jain-veg-friendly"](list))).toEqual(["jain-dinner"]);
    expect(COLLECTION_FALLBACK["luxury-dubai"](list)).toEqual([]);
  });
});
