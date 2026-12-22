import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Category, collection and the full catalogue (preview P03, P04, P08; plan 11
 * B5-2; FR-3, FR-15, FR-21, FR-22, FR-29, FR-30, FR-33). Source-pinned: these
 * are server pages that read the live catalogue.
 */
const root = process.cwd();
/** Source without block and line comments. */
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const CATEGORY = "src/app/categories/[slug]/page.tsx";
const COLLECTION = "src/app/collections/[slug]/page.tsx";
const ACTIVITIES = "src/app/activities/page.tsx";

describe("category page (P03)", () => {
  const src = read(CATEGORY);

  it("leads with the compact header: no photo hero, no tagline eyebrow, no cut intro", () => {
    expect(src).toMatch(/<CategoryHeader\b/);
    expect(src).not.toMatch(/<Scene\b|hero-scrim/);
    expect(src).not.toMatch(/category\.tagline/);
    expect(src).not.toMatch(/split\("\. "\)/);
    expect(src).toMatch(/summary=\{summary\}/);
    expect(src).toMatch(/summarySentence\(category\.intro\)/);
  });

  it("puts the toolbar and the grid straight under the header, with no block or heading before them", () => {
    const header = src.indexOf("<CategoryHeader");
    const toolbar = src.indexOf("<FilterToolbar");
    const grid = src.indexOf("grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3");
    expect(header).toBeGreaterThan(-1);
    expect(toolbar).toBeGreaterThan(header);
    expect(grid).toBeGreaterThan(toolbar);
    // Only the visually hidden H2 over the grid (review L, S-3) sits between them; it takes no space.
    const between = src.slice(header, grid).replace('<h2 id="category-results-title" tabIndex={-1} className="sr-only">Experiences</h2>', "");
    expect(between).not.toMatch(/<SectionHeading\b|<h2\b/);
    expect(src).not.toMatch(/Where to start with/);
    expect(src).not.toMatch(/All \{category\.shortName\.toLowerCase\(\)\}/);
  });

  it("counts the whole category in the header with the grid's own matching rule", () => {
    expect(src).toMatch(/searchActivities\(\{ category: category\.slug \}, allActivities\)\.total/);
    expect(src).toMatch(/categoryTotal === 1 \? "experience" : "experiences"/);
  });

  it("renders About as one 68ch column, only when the intro says more than the summary", () => {
    expect(src).toMatch(/showAbout = hasMoreThanSummary\(category\.intro\)/);
    expect(src).toMatch(/\{showAbout \? \(/);
    expect(src).toMatch(/max-w-\[68ch\]/);
    expect(src).not.toMatch(/columns-2/);
    expect(src).not.toMatch(/longIntro/);
  });

  it("renders the FAQ and its structured data only when there are questions", () => {
    expect(src).toMatch(/\{faqs\.length > 0 \? \(/);
    expect(src).toMatch(/\.\.\.\(faqs\.length > 0/);
    expect(src).toMatch(/mainEntity: faqs\.map/);
    expect(src).not.toMatch(/category\.faqs\.map/);
  });

  it("keeps heading order H1, H2, H3 on a phone: a hidden H2 over the grid, before the toolbar", () => {
    // "Filters" (the sidebar H2) is desktop only, so the grid needs its own H2 before the card titles (H3).
    const h2 = src.indexOf('<h2 id="category-results-title" tabIndex={-1} className="sr-only">Experiences</h2>');
    expect(h2).toBeGreaterThan(src.indexOf("<CategoryHeader"));
    expect(h2).toBeLessThan(src.indexOf("<FilterToolbar"));
  });

  it("does not build a sentence from the lower-cased short name", () => {
    expect(src).not.toMatch(/shortName\.toLowerCase\(\)/);
  });
});

describe("collection page (P04)", () => {
  const src = read(COLLECTION);

  it("needs at least three experiences, else shows the standard empty state", () => {
    expect(src).toMatch(/const MIN_ITEMS = 3;/);
    expect(src).toMatch(/resolveCollection\(collection, catalogue, MIN_ITEMS\)/);
    expect(src).toMatch(/source === "none" \? \(\s*<EmptyState/);
    expect(src).toContain("Browse all experiences");
  });

  it("counts what it renders and makes no curation claim", () => {
    expect(src).toMatch(/source === "curated" \? experiences\(items\.length\)/);
    expect(src).toMatch(/kicker=\{experiences\(items\.length\)\}/);
    expect(src).not.toMatch(/hand-picked/);
    expect(src).not.toMatch(/In this collection/);
  });

  it("puts a rule-built list under a heading that says what the rule is", () => {
    expect(src).toMatch(/source === "rule" \? \(\s*<SectionHeading/);
    expect(src).toContain('"dubai-with-kids": "Experiences tagged family-friendly by operators"');
    expect(src).toMatch(/RULE_HEADING\[collection\.slug\] \?\? RULE_HEADING_DEFAULT/);
  });

  it("gives a curated grid a hidden H2, so the card titles (H3) follow an H2 (review L, S-3)", () => {
    expect(src).toMatch(/aria-labelledby=\{source === "none" \? undefined : "picks"\}/);
    expect(src).toMatch(/<h2 id="picks" className="sr-only">\s*Experiences\s*<\/h2>/);
  });

  it("uses the compact header, no photo hero, no audience eyebrow", () => {
    expect(src).toMatch(/<CategoryHeader\b/);
    expect(src).not.toMatch(/<Scene\b|hero-scrim/);
    expect(src).not.toMatch(/collection\.audience/);
    expect(src).not.toMatch(/label: "Collections"/);
  });
});

describe("all experiences (P08)", () => {
  const src = read(ACTIVITIES);

  it("is titled All Dubai experiences with one factual sentence", () => {
    expect(src).toContain('title="All Dubai experiences"');
    expect(src).toMatch(/experiences"\}, grouped by type\./);
    expect(src).not.toMatch(/Every experience we sell<\/h1>/);
  });

  it("shows six cards per category, two on a phone, and a See all link with the category's count", () => {
    expect(src).toMatch(/const CARDS_PER_CATEGORY = 6;/);
    expect(src).toMatch(/const CARDS_ON_PHONE = 2;/);
    expect(src).toMatch(/items\.slice\(0, CARDS_PER_CATEGORY\)/);
    expect(src).toMatch(/i >= CARDS_ON_PHONE \? "hidden sm:flex"/);
    expect(src).toMatch(/See all \{seeAll\}\s*<span className="sr-only"> \{category\.name\}<\/span>/);
    // The number is the category page's own count (primary and secondary members), review L S-4.
    expect(src).toMatch(/seeAll: searchActivities\(\{ category: c\.slug \}, activities\)\.total/);
    expect(src).not.toMatch(/See all \{items\.length\}/);
    expect(src).toMatch(/href=\{`\/categories\/\$\{category\.slug\}`\}/);
  });

  it("has no per-section kicker, sub count or Category page link", () => {
    expect(src).not.toMatch(/hrefLabel="Category page"/);
    expect(src).not.toMatch(/\bsub=\{/);
    expect(src).not.toMatch(/\bkicker=/);
  });

  it("jumps from text chips to the category headings", () => {
    expect(src).toMatch(/<ChipLink href=\{`#\$\{c\.slug\}`\}>\{c\.shortName\}<\/ChipLink>/);
    expect(src).toMatch(/<h2 id=\{category\.slug\} tabIndex=\{-1\}/);
  });
});
