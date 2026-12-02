import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Rail, RailItem, RAIL_MAX } from "@/components/ui/rail";

/**
 * The rail (owner pick 23, keep as built; build plan 11, B5-0): native
 * scroll-snap, at most 8 items, 44px arrows on hover pointers, a "1 of 8" cue
 * on touch, no dots, no autoplay, nothing moving at first paint.
 */

const items = (n: number) => Array.from({ length: n }, (_, i) => h(RailItem, { key: i, children: h("a", { href: `/x/${i}` }, `Item ${i + 1}`) }));
const render = (n: number, props: Partial<Parameters<typeof Rail>[0]> = {}) =>
  renderToStaticMarkup(h(Rail, { ariaLabel: "Good places to start", ...props, children: items(n) }));
const SRC = readFileSync(join(process.cwd(), "src/components/ui/rail.tsx"), "utf8");

describe("Rail", () => {
  it("keeps the region, its name and keyboard focus", () => {
    const html = render(3);
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Good places to start"');
    expect(html).toContain('tabindex="0"');
  });

  it("shows at most 8 items by default, and `max` when given", () => {
    expect(RAIL_MAX).toBe(8);
    expect(render(12).match(/<a href/g)).toHaveLength(8);
    expect(render(12, { max: 3 }).match(/<a href/g)).toHaveLength(3);
    expect(render(2).match(/<a href/g)).toHaveLength(2);
  });

  it("snaps by proximity on a native scroll container", () => {
    const html = render(4);
    expect(html).toContain("snap-x");
    expect(html).toContain("snap-proximity");
    expect(html).toContain("overflow-x-auto");
  });

  it("reserves a touch position cue, hidden until the rail is known to scroll", () => {
    const html = render(8);
    expect(html).toMatch(/<p aria-hidden="true"[^>]*invisible[^>]*>1 of 8<\/p>/);
    expect(html).toMatch(/\[@media\(hover:hover\)_and_\(pointer:fine\)\]:hidden/);
    expect(render(1)).not.toContain(" of 1");
  });

  it("draws no arrows before it knows it scrolls, and no dots or autoplay at all", () => {
    const html = render(8);
    expect(html).not.toContain("Scroll right");
    expect(SRC).not.toMatch(/setInterval|setTimeout|Go to slide/);
  });

  it("arrows are 44px, press with scale, and respect reduced motion", () => {
    expect(SRC).toMatch(/h-11 w-11/);
    expect(SRC).toContain("active:scale-[0.97]");
    expect(SRC).toContain("prefers-reduced-motion: reduce");
  });

  it("nothing animates at first paint", () => {
    expect(render(8)).not.toMatch(/animate-/);
  });

  it("RailItem keeps its snap class", () => {
    expect(renderToStaticMarkup(h(RailItem, { className: "w-64", children: "x" }))).toBe('<div class="rail-item w-64">x</div>');
  });
});
