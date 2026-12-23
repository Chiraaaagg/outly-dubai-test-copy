import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CategoryTile, CategoryTileGrid, categoryCountLine, categoryGridColumns } from "../category-tile";
import { CategoryCard } from "../cards";
import type { Category } from "@/lib/types";

/**
 * Category and traveller-type tile (ziegfiroyt Shop by Category Grid,
 * adapted; plan 10 B2-1 pick 3). One link, no emoji, no "Featured", the count
 * line only with a count, the photo decorative.
 */

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

function visible(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const tile = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(h(CategoryTile, { href: "/categories/synthetic", title: "Desert safaris", image: "dune-sunset", ...over }));

describe("CategoryTile", () => {
  it("the whole tile is one link", () => {
    const html = tile({ count: 39 });
    expect(count(html, /<a\b/g)).toBe(1);
    expect(html).toMatch(/^<a\b[^>]*href="\/categories\/synthetic"/);
  });

  it("count line: '39 experiences', singular at one, absent without a count", () => {
    expect(visible(tile({ count: 39 }))).toContain("39 experiences");
    expect(visible(tile({ count: 1 }))).toMatch(/\b1 experience\b(?!s)/);
    const none = visible(tile());
    expect(none).not.toMatch(/experience/);
    expect(none).not.toContain("·");
  });

  it("decorative image, no emoji, no Featured", () => {
    const html = tile({ count: 3 });
    expect(html).toMatch(/alt=""|aria-hidden="true"/);
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(visible(html)).not.toMatch(/featured/i);
  });

  it("zoom through the shared utility only", () => {
    const html = tile();
    expect(html).toContain("card-photo-zoom");
    expect(html).not.toMatch(/scale-105|transition-all/);
  });
});

describe("CategoryCard delegates to the tile", () => {
  const category = {
    slug: "synthetic",
    name: "Synthetic category",
    shortName: "Synthetic",
    emoji: "\u{1F3DC}\u{FE0F}",
    tagline: "A tagline that stays off the tile",
    heroImage: "dune-sunset",
  } as unknown as Category;

  it("no emoji, no tagline, no dangling dot", () => {
    const html = renderToStaticMarkup(h(CategoryCard, { category, count: 4 }));
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(visible(html)).not.toContain("tagline");
    expect(visible(html)).toContain("4 experiences");
    expect(visible(html)).not.toContain("·");
    expect(count(html, /<a\b/g)).toBe(1);
  });
});

describe("CategoryTileGrid", () => {
  it("keeps the author's column rule", () => {
    expect(categoryGridColumns(4)).toBe(4);
    expect(categoryGridColumns(3)).toBe(3);
    expect(categoryGridColumns(2)).toBe(2);
    expect(categoryGridColumns(8)).toBe(3);
  });

  it("is a list of tiles and renders nothing when empty", () => {
    const tiles = [1, 2, 3, 4].map((n) => ({ href: `/categories/c${n}`, title: `C${n}`, image: "dune-sunset" }));
    const html = renderToStaticMarkup(h(CategoryTileGrid, { tiles }));
    expect(count(html, /<li\b/g)).toBe(4);
    expect(html).toContain("lg:grid-cols-4");
    expect(renderToStaticMarkup(h(CategoryTileGrid, { tiles: [] }))).toBe("");
  });

  it("count line helper ignores a missing or invalid count", () => {
    expect(categoryCountLine(undefined)).toBeNull();
    expect(categoryCountLine(Number.NaN)).toBeNull();
    expect(categoryCountLine(0)).toBe("0 experiences");
  });
});

describe("source", () => {
  const src = readFileSync(join(process.cwd(), "src/components/commerce/category-tile.tsx"), "utf8");
  it("carries the provenance header and no dark classes", () => {
    expect(src).toMatch(/Source: https:\/\/21st\.dev\/@ziegfiroyt\/components\/ecommerce4/);
    expect(src).not.toMatch(/\bdark:/);
  });
});
