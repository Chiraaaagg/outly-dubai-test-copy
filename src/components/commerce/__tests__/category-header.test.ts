import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CategoryHeader,
  SUMMARY_CLAMP_CHARS,
  hasCopy,
  hasMoreThanSummary,
  summarySentence,
} from "../category-header";

/**
 * Compact discovery header (preview P03, P04, P08; plan 11 B5-2; FR-30).
 * Breadcrumb, H1, a summary clamped to two lines with "Read more" as a native
 * disclosure, a count; nothing for copy that has no letters. Synthetic copy.
 */

const LONG =
  "Evening safaris with dune driving, a camp dinner and hotel pickup, plus morning rides, overnight camps and private 4x4s.";
const SHORT = "Synthetic short summary.";

const render = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    h(CategoryHeader, {
      crumbs: [{ label: "Home", href: "/" }, { label: "Synthetic" }],
      title: "Synthetic category",
      summary: LONG,
      count: "39 experiences",
      ...over,
    }),
  );

describe("summarySentence", () => {
  it("takes the first sentence only", () => {
    expect(summarySentence(`${SHORT} Second sentence here. Third one.`)).toBe(SHORT);
  });

  it("does not split inside a clock time or a decimal", () => {
    expect(summarySentence("Pickup runs 14:30 to 15.30 daily. Then more.")).toBe("Pickup runs 14:30 to 15.30 daily.");
  });

  it("returns an empty string for copy with no letters", () => {
    expect(summarySentence(".")).toBe("");
    expect(summarySentence("  ")).toBe("");
    expect(summarySentence(undefined)).toBe("");
  });
});

describe("hasCopy and hasMoreThanSummary", () => {
  it("treats punctuation alone as no copy", () => {
    expect(hasCopy(".")).toBe(false);
    expect(hasCopy("—")).toBe(false);
    expect(hasCopy("A")).toBe(true);
  });

  it("says whether the copy has more than its first sentence", () => {
    expect(hasMoreThanSummary(SHORT)).toBe(false);
    expect(hasMoreThanSummary(`${SHORT} And more.`)).toBe(true);
    expect(hasMoreThanSummary(".")).toBe(false);
  });
});

describe("CategoryHeader", () => {
  it("renders the breadcrumb, one H1 and the count, with no photo or scrim", () => {
    const html = render();
    expect(html).toContain('aria-label="Breadcrumb"');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(">Synthetic category</h1>");
    expect(html).toContain("39 experiences");
    expect(html).not.toMatch(/<img\b|hero-scrim|uppercase/);
    expect(html).toContain("bg-sand");
  });

  it("clamps a long summary to two lines behind a native Read more disclosure", () => {
    expect(LONG.length).toBeGreaterThan(SUMMARY_CLAMP_CHARS);
    const html = render();
    expect(html).toMatch(/<p class="[^"]*line-clamp-2[^"]*group-has-\[\[open\]\]\/summary:line-clamp-none/);
    expect(html).toMatch(/<details\b[^>]*><summary\b[^>]*min-h-11/);
    expect(html).toContain("Read more");
    expect(html).toContain("Show less");
    // The whole sentence is in the markup (the clamp is visual), so a screen reader reads it all.
    expect(html).toContain(LONG);
    // No client code: no button with a click handler, the disclosure is the browser's own.
    expect(html).not.toMatch(/<button\b/);
  });

  it("shows a short summary in full, with no toggle", () => {
    const html = render({ summary: SHORT });
    expect(html).toContain(SHORT);
    expect(html).not.toMatch(/<details\b/);
    expect(html).not.toContain("line-clamp-2");
  });

  it("leaves out a summary with no letters, never printing a lone full stop", () => {
    const html = render({ summary: "." });
    expect(html).not.toMatch(/<p[^>]*>\.<\/p>/);
    expect(html).not.toMatch(/<details\b/);
  });

  it("renders no count line when none is given, and places children under the header", () => {
    const html = render({ count: undefined, summary: undefined, children: h("nav", { "aria-label": "Jump" }) });
    expect(html).not.toContain("experiences");
    expect(html).toContain('<nav aria-label="Jump"></nav>');
  });
});
