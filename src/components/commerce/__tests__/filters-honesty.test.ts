import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FILTER_GROUPS } from "@/lib/search";

/**
 * No dead filter (frontend review 140, FR-4; build plan 07, B1-2). The filter
 * panel is a client component bound to the router, so it is pinned on the
 * source: every key it can set is read by `matches()` and cleared by
 * "Clear all"; there is no date ("When") or rating filter and no sort the
 * catalogue cannot back.
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const filters = read("src/components/commerce/filters.tsx");
const code = strip(filters);
const search = strip(read("src/lib/search.ts"));

function filterKeys(): string[] {
  const m = code.match(/export const FILTER_KEYS = \[([\s\S]*?)\] as const;/);
  expect(m, "FILTER_KEYS is declared in filters.tsx").toBeTruthy();
  return [...m![1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]);
}

function matchesBody(): string {
  const start = search.indexOf("export function matches(");
  const end = search.indexOf("\n}\n", start);
  expect(start).toBeGreaterThan(-1);
  return search.slice(start, end);
}

describe("filter panel", () => {
  it("has no When or Rating group and no date or rating key", () => {
    expect(code).not.toMatch(/title="When"/);
    expect(code).not.toMatch(/title="Rating"/);
    expect(code).not.toMatch(/"when"|\bwhen:/);
    expect(code).not.toMatch(/"rating"|\brating:/);
    expect(code).not.toMatch(/stars/);
  });

  it("every active-filter key is read by matches()", () => {
    const body = matchesBody();
    const keys = filterKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(body, `matches() reads f.${k}`).toMatch(new RegExp(`\\bf\\.${k}\\b`));
  });

  it("counts and clears from the same key list", () => {
    expect(code).toMatch(/FILTER_KEYS\.filter\(\(k\) => params\.get\(k\)\)/);
    expect(code).toMatch(/const CLEAR_ALL[^=]*= Object\.fromEntries\(FILTER_KEYS\.map/);
    // Every "Clear all" (sidebar, phone sheet, active-filter row) uses it.
    expect(code.match(/set\(CLEAR_ALL, "clear_all"\)/g)).toHaveLength(3);
    // Clearing the price step also clears its currency.
    expect(code).toMatch(/if \("maxPrice" in patch && !patch\.maxPrice\) next\.delete\("priceCcy"\);/);
  });

  it("every key in FILTER_KEYS is still set somewhere in the panel", () => {
    const decl = code.match(/export const FILTER_KEYS = \[[\s\S]*?\] as const;/)![0];
    const rest = code.replace(decl, "");
    for (const k of filterKeys()) expect(rest, `the panel sets ${k}`).toContain(`"${k}"`);
  });

  it("is built on the imported Chip Group, with no local Chip or Check", () => {
    expect(code).toContain('from "@/components/ui/chip-group"');
    expect(code).toMatch(/<ChipGroup\b/);
    expect(code).toMatch(/<RemovableChip\b/);
    expect(code).not.toMatch(/function (Chip|Check)\b/);
    expect(code).not.toMatch(/type="checkbox"/);
  });

  it("groups follow the preview order, then the four kept groups", () => {
    const titles = [...code.matchAll(/<Group mode=\{mode\}(?: open)? title="([^"]+)"/g)].map((m) => m[1]);
    expect(titles).toEqual([
      "Type",
      "Price (per adult)",
      "Pickup",
      "Booking",
      "Meals",
      "Cancellation",
      "Who's coming",
      "Duration",
      "Halal",
      "Private option",
    ]);
    // The phone sheet opens the first two groups.
    expect(code.match(/<Group mode=\{mode\} open /g)).toHaveLength(2);
    // "Book online now" only when a listing books online.
    expect(code).toMatch(/\{hasInstant && \(\s*<Group mode=\{mode\} title="Booking">/);
  });

  it("price steps are per display currency and the URL carries priceCcy", () => {
    expect(code).toContain("PRICE_STEPS[currency]");
    expect(code).toMatch(/set\(\{ maxPrice: String\(amount\), priceCcy: currency \}/);
    expect(code).not.toMatch(/"3000"|"6000"|"10000"/);
  });

  it("offers no sort the catalogue cannot back", () => {
    const sorts = code.match(/export const SORTS[\s\S]*?\];/)![0];
    expect(sorts).not.toMatch(/"popularity"|"rating"|Most booked|Highest rated/);
    expect(sorts).toContain("Recommended puts the closest match to your search and filters first.");
  });

  it("drops the unsupported food and price wording", () => {
    expect(code).not.toMatch(/printed on your voucher/i);
    expect(code).not.toMatch(/all-in/i);
    expect(code).not.toMatch(/margin tier/i);
    expect(code).toContain('title="Price (per adult)"');
    expect(code).toContain("Ask us to check meal options with the operator before you book.");
  });
});

describe("search model", () => {
  it("FILTER_GROUPS has no when or rating group", () => {
    const ids = FILTER_GROUPS.map((g) => g.id as string);
    expect(ids).not.toContain("when");
    expect(ids).not.toContain("rating");
  });

  it("matches() reads neither date nor rating", () => {
    const body = matchesBody();
    expect(body).not.toMatch(/\bf\.(date|when|rating)\b/);
  });
});
