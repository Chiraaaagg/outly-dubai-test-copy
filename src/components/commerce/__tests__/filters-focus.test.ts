import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * Focus after an applied filter is removed (independent review of Batch 2,
 * S-7), and the price chip pressed only for the currency shown (N-3). The
 * rule is a pure helper; the wiring is pinned on the source (no DOM here).
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/search",
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const { ACTIVE_FILTERS_CLEAR_ID, activeFilterChipId, focusAfterFilterRemoval } = await import("../filters");

const root = process.cwd();
const read = (p: string) =>
  readFileSync(join(root, p), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");

describe("focusAfterFilterRemoval", () => {
  const ids = ["a", "b", "c"];

  it("moves to the next chip when there is one", () => {
    expect(focusAfterFilterRemoval(ids, "a")).toEqual({ chip: "b" });
    expect(focusAfterFilterRemoval(ids, "b")).toEqual({ chip: "c" });
  });

  it("moves to Clear all when the last chip goes and others stay", () => {
    expect(focusAfterFilterRemoval(ids, "c")).toBe("clear");
  });

  it("moves to the results heading when the only chip goes (the row leaves with it)", () => {
    expect(focusAfterFilterRemoval(["a"], "a")).toBe("heading");
  });

  it("falls back to the heading for a chip it cannot find", () => {
    expect(focusAfterFilterRemoval(ids, "zz")).toBe("heading");
  });
});

describe("activeFilterChipId", () => {
  it("is stable per key and value, and safe for an id", () => {
    expect(activeFilterChipId("dietary", "veg")).toBe("active-filter-dietary-veg");
    expect(activeFilterChipId("maxPrice", "3000")).toBe("active-filter-maxPrice-3000");
    expect(activeFilterChipId("category", "a b/c")).toBe("active-filter-category-a_b_c");
    expect(ACTIVE_FILTERS_CLEAR_ID).toBe("active-filters-clear");
  });
});

describe("ActiveFilterPills wiring", () => {
  const code = read("src/components/commerce/filters.tsx");
  const row = code.slice(code.indexOf("export function ActiveFilterPills("));

  it("each chip carries its id, and the target is chosen when it is pressed", () => {
    expect(row).toContain("id={activeFilterChipId(e.key, e.value)}");
    expect(row).toContain("pendingFocus.current = focusAfterFilterRemoval(chipIds, activeFilterChipId(e.key, e.value));");
  });

  it("Clear all has its id and sends focus to the results heading", () => {
    expect(row).toMatch(/<Button id=\{ACTIVE_FILTERS_CLEAR_ID\} variant="ghost" onClick=\{\(\) => \{ pendingFocus\.current = "heading"; set\(CLEAR_ALL, "clear_all"\); \}\} >/);
  });

  it("moves focus once the new URL has rendered: the chip, Clear all, the heading, else <main>", () => {
    expect(row).toContain("}, [params, headingId]);");
    expect(row).toContain('const id = target === "heading" ? headingId : target === "clear" ? ACTIVE_FILTERS_CLEAR_ID : target.chip;');
    expect(row).toContain("if (el) el.focus(); else focusMain();");
    // The effect is declared before the early return, so it runs when no filter is left.
    expect(row.indexOf("useEffect(")).toBeLessThan(row.indexOf("if (!entries.length) return null;"));
  });

  it("the search and category pages name a focusable results heading", () => {
    const search = read("src/app/search/page.tsx");
    expect(search).toContain('<h1 id="search-results-title" tabIndex={-1}');
    expect(search).toContain('<ActiveFilterPills headingId="search-results-title" />');
    const category = read("src/app/categories/[slug]/page.tsx");
    expect(category).toContain('<h2 id="category-results-title" tabIndex={-1}');
    expect(category).toContain('<ActiveFilterPills headingId="category-results-title" />');
  });
});

describe("price chip and currency (review N-3)", () => {
  it("presses a step only when the URL's step is in the currency shown", () => {
    const code = read("src/components/commerce/filters.tsx");
    expect(code).toContain(
      'const step = priceCcy === currency ? PRICE_STEPS[priceCcy].indexOf(Number(params.get("maxPrice"))) : -1;',
    );
  });
});
