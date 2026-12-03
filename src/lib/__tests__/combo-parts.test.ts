import { describe, expect, it } from "vitest";
import { resolvedPartTitles } from "../catalog/combo-parts";

/**
 * The combo card's "Includes: …" titles (frontend review 140, plan 10 B2-6).
 * Only parts that resolved, in the combo's order, each once. Synthetic data.
 */

const combo = { includedSlugs: ["frame", "aquarium", "safari"] };

describe("resolvedPartTitles", () => {
  it("follows the combo's order, not the catalogue's", () => {
    const included = [
      { slug: "safari", title: "Desert safari" },
      { slug: "frame", title: "Dubai Frame" },
      { slug: "aquarium", title: "Aquarium" },
    ];
    expect(resolvedPartTitles(combo, included)).toEqual(["Dubai Frame", "Aquarium", "Desert safari"]);
  });

  it("leaves out a part that did not resolve", () => {
    expect(resolvedPartTitles(combo, [{ slug: "frame", title: "Dubai Frame" }])).toEqual(["Dubai Frame"]);
  });

  it("ignores listings that are not parts of the combo", () => {
    const included = [
      { slug: "frame", title: "Dubai Frame" },
      { slug: "other", title: "Something else" },
    ];
    expect(resolvedPartTitles(combo, included)).toEqual(["Dubai Frame"]);
  });

  it("names a repeated slug once and skips blank titles", () => {
    const included = [
      { slug: "frame", title: "Dubai Frame" },
      { slug: "aquarium", title: "   " },
    ];
    expect(resolvedPartTitles({ includedSlugs: ["frame", "frame", "aquarium"] }, included)).toEqual(["Dubai Frame"]);
  });

  it("returns an empty list when nothing resolved", () => {
    expect(resolvedPartTitles(combo, [])).toEqual([]);
  });
});
