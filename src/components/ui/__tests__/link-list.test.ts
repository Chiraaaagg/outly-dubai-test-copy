import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LINK_LIST_ROW_CLASS, LinkList } from "../link-list";

/**
 * LinkList (frontend review 140, B7-4, owner pick 34, adapted from sean0205's
 * Item Action List): each row is one link with a chevron, no icon tile and no
 * trailing button. Synthetic items.
 */
const items = [
  { label: "First problem", href: "/faq#one" },
  { label: "Second problem", href: "/contact" },
];

describe("LinkList", () => {
  const html = renderToStaticMarkup(h(LinkList, { items, labelledBy: "list-heading" }));

  it("is a list named by its heading, one item per row", () => {
    expect(html.startsWith('<ul aria-labelledby="list-heading"')).toBe(true);
    expect(html.match(/<li>/g) ?? []).toHaveLength(2);
  });

  it("makes each row one link, with a hidden chevron and no button or image", () => {
    expect(html.match(/<a /g) ?? []).toHaveLength(2);
    expect(html).toContain('href="/faq#one"');
    expect(html).toContain('href="/contact"');
    expect(html.match(/<svg[^>]*aria-hidden="true"/g) ?? []).toHaveLength(2);
    expect(html).not.toMatch(/<button|<img/);
  });

  it("rows meet the 44px minimum and show focus", () => {
    expect(LINK_LIST_ROW_CLASS).toContain("min-h-12");
    expect(LINK_LIST_ROW_CLASS).toContain("focus-visible:outline-3");
  });
});
