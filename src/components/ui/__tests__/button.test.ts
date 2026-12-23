import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";

/**
 * The shared Button puts its children in one span. That span has to be a row:
 * Tailwind's reset makes an svg a block, so in a plain inline span the icon
 * lands on a line above the label (found on /saved, 24 Dec 2026).
 */

const icon = h("svg", { key: "icon", "aria-hidden": true, className: "h-4 w-4" });
const ROW = /<span class="inline-flex items-center justify-center gap-\[inherit\] \[&amp;&gt;svg\]:shrink-0( opacity-90)?">/;

describe("Button markup", () => {
  it("keeps an icon and its label in one row, with the button's own gap", () => {
    const html = renderToStaticMarkup(h(Button, { children: [icon, "Search"] }));
    expect(html).toMatch(ROW);
    expect(html).toMatch(/<svg[^>]*><\/svg>Search<\/span><\/button>$/);
  });

  it("keeps the row while loading, and shows the loading label instead of the children", () => {
    const html = renderToStaticMarkup(h(Button, { loading: true, loadingLabel: "Sending", children: [icon, "Send"] }));
    expect(html.match(ROW)?.[1]).toBe(" opacity-90");
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Sending</span>");
    expect(html).not.toContain(">Send<");
  });
});
