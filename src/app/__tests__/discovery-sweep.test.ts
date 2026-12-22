import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Discovery pages sweep (frontend review 140, FR-22, FR-26, FR-27, FR-53;
 * plan 07 B2-6, plan 10 B2-6). Source-pinned: these are server pages that
 * read the live catalogue.
 */
const root = process.cwd();
/** Source without block and line comments. */
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const HOME = "src/app/page.tsx";
const ACTIVITIES = "src/app/activities/page.tsx";
const PRODUCT = "src/app/activities/[slug]/page.tsx";
const CATEGORY = "src/app/categories/[slug]/page.tsx";
const COLLECTION = "src/app/collections/[slug]/page.tsx";
const ATTRACTION = "src/app/attractions/[slug]/page.tsx";
const COMBO = "src/app/combos/[slug]/page.tsx";
const LANDING = "src/components/pages/landing-page.tsx";

const OWNED = [HOME, ACTIVITIES, PRODUCT, CATEGORY, COLLECTION, ATTRACTION, COMBO, LANDING];
const WITH_BREADCRUMBS = [ACTIVITIES, PRODUCT, CATEGORY, COLLECTION, ATTRACTION, COMBO, LANDING];
// The attraction hub has no combo cards since plan 11 B5-3 (preview P05: one package row).
const WITH_COMBOS = [HOME, PRODUCT, COMBO, LANDING];

describe("discovery pages", () => {
  it.each(OWNED)("%s passes no deprecated card props", (file) => {
    expect(read(file)).not.toMatch(/\b(showCompare|showInquiry|showWhatsApp)\b/);
  });

  it.each(OWNED)("%s does not render the category emoji field", (file) => {
    expect(read(file)).not.toMatch(/\.emoji\b/);
  });

  it.each(WITH_BREADCRUMBS)("%s starts its breadcrumb at Home", (file) => {
    const src = read(file);
    expect(src).toMatch(/\{ label: "Home", href: "\/" \}/);
    expect(src).not.toMatch(/label: "Dubai", href: "\/"/);
  });

  it.each([PRODUCT, CATEGORY])("%s breadcrumb JSON-LD names the root Home", (file) => {
    const src = read(file);
    expect(src).toMatch(/position: 1, name: "Home", item: "https:\/\/outlyy\.com\/"/);
    expect(src).not.toMatch(/name: "Dubai", item:/);
  });

  it.each(WITH_COMBOS)("%s passes the resolved part titles to every ComboCard", (file) => {
    const src = read(file);
    const cards = src.match(/<ComboCard\b[\s\S]*?\/>/g) ?? [];
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card).toMatch(/resolution=\{/);
      expect(card).toMatch(/includedTitles=\{resolvedPartTitles\(/);
    }
    expect(src).toContain('from "@/lib/catalog/combo-parts"');
  });

  it("the category About heading keeps the category's own capitals", () => {
    const src = read(CATEGORY);
    expect(src).toContain("title={`About ${category.name}`}");
    expect(src).not.toMatch(/About \$\{category\.name\.toLowerCase\(\)\}/);
  });

  it("home tiles draw Lucide icons, not glyphs", () => {
    const src = read(HOME);
    expect(src).not.toMatch(/<span className="text-2xl" aria-hidden="true">/);
    expect(src).not.toContain("\u20B9");
  });

  it("no comma splice left in the copy this sweep touched", () => {
    expect(read(CATEGORY)).not.toMatch(/or ask us, we can/);
    expect(read(COMBO)).not.toMatch(/timed slot, use them/);
  });

  it("the combo page count kicker agrees in number", () => {
    expect(read(COMBO)).toMatch(/included\.length === 1 \? "experience" : "experiences"/);
  });
});
