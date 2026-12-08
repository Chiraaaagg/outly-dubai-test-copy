import { describe, expect, it } from "vitest";
import { comboPhoto, isOperatorPhoto } from "@/lib/catalog/combo-photo";
import { sceneSourceFor } from "@/components/ui/scene";

/**
 * Combo card photo (build plan 11, B5-1, lead decision after B5-0): the
 * operator photo of the first resolved part, never a stock photo; a photo
 * already on the page is skipped; with no operator photo, the branded tile.
 * Synthetic data only.
 */

const combo = (over: { includedSlugs?: string[]; heroImage?: string } = {}) => ({
  includedSlugs: over.includedSlugs ?? ["part-a", "part-b"],
  heroImage: over.heroImage ?? "img:combo:synthetic-combo:0",
});
const part = (slug: string, images: string[]) => ({ slug, images });

const A1 = "https://ops.example.test/a-1.jpg";
const A2 = "https://ops.example.test/a-2.jpg";
const B1 = "https://ops.example.test/b-1.jpg";

describe("comboPhoto", () => {
  it("uses the first operator photo of the first resolved part, in the combo's order", () => {
    expect(comboPhoto(combo(), [part("part-b", [B1]), part("part-a", [A1, A2])])).toBe(A1);
  });

  it("skips a part that is not resolved today", () => {
    expect(comboPhoto(combo(), [part("part-b", [B1])])).toBe(B1);
  });

  it("never borrows a curated or stock ref from a part", () => {
    expect(comboPhoto(combo(), [part("part-a", ["img:activity:part-a:0"]), part("part-b", [B1])])).toBe(B1);
  });

  it("skips photos the page already shows, then moves to the next photo or part", () => {
    expect(comboPhoto(combo(), [part("part-a", [A1, A2])], (s) => s === A1)).toBe(A2);
    expect(comboPhoto(combo(), [part("part-a", [A1]), part("part-b", [B1])], (s) => s === A1)).toBe(B1);
  });

  it("falls back to the combo's own ref, which draws the branded tile", () => {
    const own = "img:combo:synthetic-combo:0";
    expect(comboPhoto(combo(), [part("part-a", ["img:activity:part-a:0"])])).toBe(own);
    expect(comboPhoto(combo(), [])).toBe(own);
    expect(sceneSourceFor(own)).toEqual({ type: "tile" });
  });

  it("keeps the combo's own operator photo when it has one", () => {
    const ownPhoto = "https://ops.example.test/combo.jpg";
    expect(comboPhoto(combo({ heroImage: ownPhoto }), [part("part-a", [A1])])).toBe(ownPhoto);
  });
});

describe("isOperatorPhoto", () => {
  it("is true only for http(s) URLs", () => {
    expect(isOperatorPhoto(A1)).toBe(true);
    expect(isOperatorPhoto("http://ops.example.test/x.jpg")).toBe(true);
    expect(isOperatorPhoto("img:activity:x:0")).toBe(false);
    expect(isOperatorPhoto("dune-sunset")).toBe(false);
    expect(isOperatorPhoto(undefined)).toBe(false);
  });
});
