import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ActivityCardSkeleton,
  CARD_SKELETON_BLOCKS,
  SEARCH_GRID_COLUMNS,
  SkeletonGrid,
} from "@/components/ui/skeleton";
import * as primitives from "@/components/ui/primitives";

/**
 * The card skeleton (cnippet-dev Product Grid Skeleton, adapted; plan doc 10, B2-0
 * pick 4). It mirrors the listing card anatomy of plan section 3.1, is announced
 * once per grid, and is hidden block by block from assistive technology.
 */

const blocks = (html: string) => [...html.matchAll(/data-skeleton="([a-z]+)"/g)].map((m) => m[1]);

describe("ActivityCardSkeleton", () => {
  const html = renderToStaticMarkup(h(ActivityCardSkeleton));

  it("has the listing card's blocks, in the card's order", () => {
    expect(CARD_SKELETON_BLOCKS).toEqual(["photo", "title", "title", "meta", "price", "cue"]);
    expect(blocks(html)).toEqual([...CARD_SKELETON_BLOCKS]);
  });

  it("uses the card's box: 20px radius, 1px ink-200 border, 12px padding, 4:3 photo with the 12px radius", () => {
    expect(html).toMatch(/^<div aria-hidden="true" class="[^"]*rounded-\[var\(--radius-card\)\][^"]*"/);
    expect(html).toContain("border border-ink-200");
    expect(html).toContain(" p-3");
    expect(html).toMatch(/data-skeleton="photo" class="[^"]*aspect-\[4\/3\][^"]*rounded-\[var\(--radius-control\)\]/);
    expect(html).toMatch(/data-skeleton="cue" class="[^"]*h-8[^"]*rounded-full/);
  });

  it("matches ListingCard measure for measure (card box, title, meta, price row, grid)", () => {
    const card = readFileSync(join(process.cwd(), "src/components/commerce/listing-card.tsx"), "utf8");
    // Card box: the same classes on both, minus the card's hover hooks.
    for (const cls of ["flex", "h-full", "flex-col", "gap-1.5", "rounded-[var(--radius-card)]", "border", "border-ink-200", "bg-paper", "p-3"]) {
      expect(card, cls).toContain(cls);
      expect(html.slice(0, html.indexOf(">")), cls).toContain(cls);
    }
    // Photo: 4:3 with the 12px control radius.
    expect(card).toContain("rounded-[var(--radius-control)]");
    expect(card).toContain('"aspect-[4/3]"');
    // Title: 17px at 1.3, two lines, 6px under the photo -> two 22.1px rows (1.381rem).
    expect(card).toMatch(/mt-1\.5 line-clamp-2 font-display text-\[1\.0625rem\][^"]*leading-\[1\.3\]/);
    expect(html).toMatch(/<div class="mt-1\.5">(<div class="flex h-\[1\.381rem\] items-center">.*?<\/div><\/div>){2}<\/div>/);
    // Meta: 13px at the snug line height (1.375) -> one 17.9px row (1.117rem).
    expect(card).toContain("text-[0.8125rem] leading-snug text-ink-600");
    expect(html).toContain('class="flex h-[1.117rem] items-center"><div data-skeleton="meta"');
    // Price row: same wrapper classes; price block has CardPrice's 28px amount line and 16px unit line; 32px pill on the right.
    expect(card).toContain('"mt-auto flex items-end justify-between gap-3 pt-1"');
    expect(html).toContain('<div class="mt-auto flex items-end justify-between gap-3 pt-1"><div data-skeleton="price"');
    expect(html).toMatch(/data-skeleton="price" class="flex min-w-0 flex-col gap-y-0\.5"><div class="flex h-7 items-center">.*?<div class="flex h-4 items-center">/);
    expect(card).toMatch(/inline-flex h-8 shrink-0 items-center[^"]*rounded-full/);
    // Grid: the search and category pages use the default columns and gap.
    for (const page of ["src/app/search/page.tsx", "src/app/categories/[slug]/page.tsx"]) {
      expect(readFileSync(join(process.cwd(), page), "utf8"), page).toContain(`grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3`);
    }
  });

  it("has no rating row (the source's five stars and count are gone)", () => {
    expect(html).not.toMatch(/size-3 rounded-sm/);
    expect(blocks(html)).not.toContain("rating");
    expect(html.match(/data-skeleton=/g)).toHaveLength(6);
  });

  it("is hidden from assistive technology and says nothing on its own", () => {
    expect(html.startsWith('<div aria-hidden="true"')).toBe(true);
    expect(html).not.toContain('role="status"');
  });

  it("carries no shadow at rest and no dark variants", () => {
    expect(html).not.toMatch(/shadow-/);
    expect(html).not.toMatch(/dark:/);
  });
});

describe("SkeletonGrid", () => {
  it("is one status region with the text 'Loading experiences', not one per card", () => {
    const html = renderToStaticMarkup(h(SkeletonGrid, { count: 4 }));
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toMatch(/^<div role="status" aria-live="polite"/);
    expect(html).toContain('<span class="sr-only">Loading experiences</span>');
    expect(html.match(/<div aria-hidden="true"/g)).toHaveLength(4);
  });

  it("defaults to the /search grid and takes the caller's columns", () => {
    expect(SEARCH_GRID_COLUMNS).toBe("grid-cols-1 sm:grid-cols-2 xl:grid-cols-3");
    expect(renderToStaticMarkup(h(SkeletonGrid))).toContain(`class="grid gap-5 ${SEARCH_GRID_COLUMNS}"`);
    expect(renderToStaticMarkup(h(SkeletonGrid, { columns: "grid-cols-2" }))).toContain('class="grid gap-5 grid-cols-2"');
  });
});

describe("where the skeleton lives", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("primitives re-exports it and no longer defines it", () => {
    expect(primitives.SkeletonGrid).toBe(SkeletonGrid);
    expect(primitives.ActivityCardSkeleton).toBe(ActivityCardSkeleton);
    const src = read("src/components/ui/primitives.tsx");
    expect(src).not.toMatch(/export function (Skeleton|ActivityCardSkeleton|SkeletonGrid)\b/);
  });

  it("does not import primitives (no cycle) and carries the provenance header", () => {
    const src = read("src/components/ui/skeleton.tsx");
    expect(src).not.toMatch(/from "\.\/primitives"|ui\/primitives"/);
    expect(src).toContain("https://21st.dev/@cnippet-dev/components/v-skeleton-11");
    expect(src).toContain("demo id 19021");
    expect(src).toContain("docs/21st-dev/vendor/v-skeleton-11-cnippet-dev.tsx.txt");
  });

  it("the search loading screen uses the search grid and no fixed 384px line", () => {
    const src = read("src/app/search/loading.tsx");
    expect(src).toContain("columns={SEARCH_GRID_COLUMNS}");
    expect(src).not.toMatch(/[\s"]w-96\b/);
    expect(src).toContain("w-full max-w-96");
  });
});
