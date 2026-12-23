import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InclusionsSection } from "../inclusions-section";

/**
 * The product page's included / not included section (plan 134 Part B):
 * nothing when both lists are empty, one full-width card when only one list
 * has items, the original two-card layout when both do. Synthetic items.
 */

const INCLUDED = ["Hotel pickup and drop-off", "Buffet dinner"];
const EXCLUDED = ["Quad bike ride", "Gratuities"];

function render(inclusions: string[], exclusions: string[]) {
  return renderToStaticMarkup(h(InclusionsSection, { inclusions, exclusions }));
}

function count(html: string, needle: string) {
  return html.split(needle).length - 1;
}

describe("InclusionsSection", () => {
  it("renders nothing when both lists are empty", () => {
    expect(render([], [])).toBe("");
  });

  it("inclusions only: one full-width card under a heading that names only what is included", () => {
    const html = render(INCLUDED, []);
    expect(html).toContain('<h2 id="inclusions" class="text-2xl">What&#x27;s included</h2>');
    expect(html).toContain('aria-labelledby="inclusions"');
    expect(html).toContain(">Included</h3>");
    expect(html).not.toContain("Not included");
    expect(html).not.toContain("what isn&#x27;t");
    expect(html).not.toContain("sm:grid-cols-2");
    expect(count(html, "<h3")).toBe(1);
    expect(count(html, "<li")).toBe(2);
    for (const item of INCLUDED) expect(html).toContain(item);
  });

  it("exclusions only: one full-width card under a heading that names only what is not included", () => {
    const html = render([], EXCLUDED);
    expect(html).toContain('<h2 id="inclusions" class="text-2xl">What&#x27;s not included</h2>');
    expect(html).toContain('aria-labelledby="inclusions"');
    expect(html).toContain(">Not included</h3>");
    expect(html).not.toContain(">Included</h3>");
    expect(html).not.toContain("sm:grid-cols-2");
    expect(count(html, "<h3")).toBe(1);
    expect(count(html, "<li")).toBe(2);
    for (const item of EXCLUDED) expect(html).toContain(item);
  });

  it("both lists: the original two-card layout, with the section labelled by its h2", () => {
    const html = render(INCLUDED, EXCLUDED);
    expect(html).toContain("What&#x27;s included, and what isn&#x27;t");
    expect(html).toContain("sm:grid-cols-2");
    expect(count(html, "<h3")).toBe(2);
    expect(html.indexOf(">Included</h3>")).toBeLessThan(html.indexOf(">Not included</h3>"));
    expect(count(html, "<li")).toBe(4);

    const labelledBy = html.match(/<section[^>]*aria-labelledby="([^"]+)"/)?.[1];
    expect(labelledBy).toBe("inclusions");
    expect(html).toContain(`<h2 id="${labelledBy}"`);
  });

  it("icons stay hidden from assistive technology", () => {
    const html = render(INCLUDED, EXCLUDED);
    expect(count(html, 'aria-hidden="true"')).toBe(4);
  });

  it("blank and whitespace-only lines do not count as content (B3-0, section rules)", () => {
    expect(render(["", "   "], [" "])).toBe("");
    const html = render(["  Water  ", ""], ["   "]);
    expect(html).toContain("What&#x27;s included</h2>");
    expect(html).not.toContain("Not included");
    expect(count(html, "<li")).toBe(1);
    expect(html).toContain("Water</li>");
  });

  it("a repeated line renders twice rather than colliding on its key", () => {
    const html = render(["Water", "Water"], []);
    expect(count(html, "<li")).toBe(2);
  });
});
