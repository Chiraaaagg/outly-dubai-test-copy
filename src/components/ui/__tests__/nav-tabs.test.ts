import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NAV_TAB_ITEM_CLASS, NavTabs, revealScrollLeft } from "@/components/ui/nav-tabs";

/**
 * Underline Tabs with Icons by coss.com (owner pick 29), adapted as page links
 * (plan 11, package B7-2): a named `nav` of links, the current one marked with
 * `aria-current="page"`, no tab roles, a scrolling row that brings the
 * current link into view.
 */

const ITEMS = [
  { label: "Overview", href: "/account", icon: h("svg", { "data-icon": "home" }) },
  { label: "Trips", href: "/account/bookings", icon: h("svg", { "data-icon": "trips" }), current: true },
  { label: "Profile", href: "/account/profile" },
];

/** The opening `<a>` tag that links to `href` (attribute order is the router's). */
const linkTag = (html: string, href: string) => (html.match(/<a [^>]*>/g) ?? []).find((t) => t.includes(`href="${href}"`)) ?? "";

describe("NavTabs markup", () => {
  const html = renderToStaticMarkup(
    h(NavTabs, { label: "Account", items: ITEMS, end: h("button", { type: "button" }, "Sign out") }),
  );

  it("is one nav named by its label, holding a list of links", () => {
    expect(html).toMatch(/^<nav aria-label="Account"/);
    expect(html.match(/<nav/g)).toHaveLength(1);
    expect(html.match(/<a /g)).toHaveLength(3);
    for (const item of ITEMS) expect(html).toContain(`href="${item.href}"`);
  });

  it("marks only the current page, with aria-current=page", () => {
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(linkTag(html, "/account/bookings")).toContain('aria-current="page"');
    expect(linkTag(html, "/account")).not.toContain("aria-current");
  });

  it("uses no tab semantics (these are links to pages)", () => {
    expect(html).not.toMatch(/role="tab(list|panel)?"/);
    expect(html).not.toContain("aria-selected");
    expect(html).not.toMatch(/tabindex="-1"/);
  });

  it("puts each icon above its label, hidden from assistive technology", () => {
    expect(html.match(/<span aria-hidden="true"[^>]*><svg data-icon=/g)).toHaveLength(2);
    expect(NAV_TAB_ITEM_CLASS).toContain("flex-col");
    expect(NAV_TAB_ITEM_CLASS).toContain("gap-1.5");
  });

  it("gives every link a 44px target, no wrapping, and a focus outline drawn inside", () => {
    expect(NAV_TAB_ITEM_CLASS).toContain("min-h-11");
    expect(NAV_TAB_ITEM_CLASS).toContain("whitespace-nowrap");
    expect(NAV_TAB_ITEM_CLASS).toContain("focus-visible:outline-offset-[-3px]");
  });

  it("underlines the current link and animates colour only when motion is allowed", () => {
    expect(linkTag(html, "/account/bookings")).toContain("border-ink-900 text-ink-900");
    expect(linkTag(html, "/account/profile")).toContain("border-transparent text-ink-700");
    expect(NAV_TAB_ITEM_CLASS).toContain("motion-safe:transition-colors");
    expect(NAV_TAB_ITEM_CLASS).not.toMatch(/(^| )transition/);
  });

  it("scrolls sideways without a scrollbar", () => {
    expect(html).toMatch(/<ul class="no-scrollbar relative -mb-px flex gap-1 overflow-x-auto"/);
  });

  it("puts the end slot last, pushed to the right", () => {
    expect(html).toMatch(/<li class="ml-auto flex shrink-0 pl-2"><button type="button">Sign out<\/button><\/li><\/ul><\/nav>$/);
  });

  it("carries no dark variants", () => {
    expect(html).not.toMatch(/dark:/);
  });
});

describe("revealScrollLeft", () => {
  const view = { scrollLeft: 0, width: 300 };

  it("leaves the row alone when the item is fully in view", () => {
    expect(revealScrollLeft({ left: 20, width: 80 }, view)).toBeNull();
  });

  it("scrolls right so an item past the end is fully in view with room", () => {
    expect(revealScrollLeft({ left: 320, width: 80 }, view)).toBe(320 + 80 + 16 - 300);
  });

  it("scrolls left so an item before the start is in view, never below zero", () => {
    expect(revealScrollLeft({ left: 40, width: 80 }, { scrollLeft: 200, width: 300 })).toBe(24);
    expect(revealScrollLeft({ left: 4, width: 80 }, { scrollLeft: 200, width: 300 })).toBe(0);
  });

  it("aligns the start of an item wider than the view", () => {
    expect(revealScrollLeft({ left: 500, width: 400 }, view)).toBe(484);
  });
});

describe("provenance", () => {
  const src = readFileSync(join(process.cwd(), "src/components/ui/nav-tabs.tsx"), "utf8");

  it("names the source, the demo id and the reference copy", () => {
    expect(src).toContain("https://21st.dev/@coss.com/components/p-tabs-9");
    expect(src).toContain("demo id 29421");
    expect(src).toContain("docs/21st-dev/vendor/p-tabs-9-coss.tsx.txt");
  });

  it("adds no package (no Radix tabs, no motion library)", () => {
    expect(src).not.toMatch(/from "(radix-ui|@radix-ui\/[^"]+|motion\/react|framer-motion)"/);
  });
});
