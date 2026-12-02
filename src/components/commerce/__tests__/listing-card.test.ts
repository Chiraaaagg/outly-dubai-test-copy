import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ListingCard } from "../listing-card";

/**
 * The listing card (shadcnstore Product Listing Card, adapted; plan 10 §3.1,
 * owner changes 2 and 6). One link per card, the pill is a hidden cue and not
 * a second link, one badge slot, no resting shadow, hover through the shared
 * utilities only.
 */

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

const render = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    h(ListingCard, {
      href: "/activities/synthetic",
      title: "Synthetic listing",
      media: h("img", { src: "/x.jpg", alt: "" }),
      badge: h("span", { "data-testid": "badge" }, "Free cancellation"),
      action: h("button", { type: "button", "aria-label": "Save Synthetic listing" }),
      meta: "3 hours · Hotel pickup",
      price: h("p", null, "AED 135"),
      cue: "Book now",
      cueStrong: true,
      ...over,
    }),
  );

describe("ListingCard", () => {
  it("has exactly one link, the title, stretched over the card", () => {
    const html = render();
    expect(count(html, /<a\b/g)).toBe(1);
    expect(html).toMatch(/<h3[^>]*><a[^>]*class="stretched-link"[^>]*>Synthetic listing<\/a><\/h3>/);
  });

  it("the pill is aria-hidden, not a link, and not inside the link", () => {
    const html = render();
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>Book now/);
    const link = html.match(/<a\b[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(link).not.toContain("Book now");
  });

  it("renders the badge slot once", () => {
    expect(count(render(), /data-testid="badge"/g)).toBe(1);
  });

  it("the action sits outside the link", () => {
    const html = render();
    const link = html.match(/<a\b[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(link).not.toContain("<button");
    expect(count(html, /<button\b/g)).toBe(1);
  });

  it("the title link comes before the action, so it is read and tabbed first (review N-8)", () => {
    const html = render();
    expect(html.indexOf("<a ")).toBeGreaterThan(-1);
    expect(html.indexOf("<a ")).toBeLessThan(html.indexOf("<button"));
  });

  it("no resting shadow and no transition-all; hover through the shared utilities", () => {
    const html = render();
    expect(html).not.toMatch(/\bshadow-/);
    expect(html).not.toContain("transition-all");
    expect(html).toContain("card-hover");
    expect(html).toContain("card-photo-zoom");
    expect(html).not.toMatch(/hover:underline/);
  });

  it("heading level is a prop", () => {
    expect(render({ headingAs: "h2" })).toMatch(/<h2[^>]*><a/);
  });

  it("empty meta and no cue: neither is drawn", () => {
    const html = render({ meta: "", cue: undefined });
    expect(html).not.toContain("text-ink-600");
    expect(html).not.toContain('aria-hidden="true" class="inline-flex');
  });

  it("source: no client directive, no hooks, no dark classes", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/listing-card.tsx"), "utf8");
    expect(src).not.toMatch(/^\s*["']use client["']/m);
    expect(src).not.toMatch(/\buse(State|Effect|App|Callback|Memo)\(/);
    expect(src).not.toMatch(/\bdark:/);
    expect(src).toMatch(/Source: https:\/\/21st\.dev\/@shadcnstore\/components\/product-card-1/);
  });
});
