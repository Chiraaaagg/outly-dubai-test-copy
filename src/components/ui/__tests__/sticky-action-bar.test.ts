import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  clearStickyBar,
  publishStickyBar,
  StickyActionBar,
  stickyBarClasses,
  STICKY_BAR_ATTR,
  STICKY_BAR_HEIGHT_VAR,
  type StickyBarRoot,
} from "@/components/ui/sticky-action-bar";

/**
 * The sticky bar shell (0xUrvish Bottom Menu, repurposed as a summary + one
 * button bar; frontend review 140, package F-1, pick 19).
 */

const render = (props: Partial<Parameters<typeof StickyActionBar>[0]> = {}) =>
  renderToStaticMarkup(
    h(StickyActionBar, {
      label: "Book this experience",
      summary: h("p", null, "Sat 5 Dec · 2 guests"),
      action: h("button", { type: "button" }, "Check availability"),
      ...props,
    }),
  );

const opening = (html: string) => html.slice(0, html.indexOf(">") + 1);

function fakeRoot() {
  const vars = new Map<string, string>();
  const attrs = new Map<string, string>();
  const root: StickyBarRoot = {
    style: { setProperty: (n, v) => void vars.set(n, v), removeProperty: (n) => void vars.delete(n) },
    setAttribute: (n, v) => void attrs.set(n, v),
    removeAttribute: (n) => void attrs.delete(n),
  };
  return { root, vars, attrs };
}

describe("StickyActionBar markup", () => {
  it("is a region named by its label, with the summary and one action", () => {
    const html = render();
    expect(opening(html)).toContain('role="region"');
    expect(opening(html)).toContain('aria-label="Book this experience"');
    expect(html).toContain("Sat 5 Dec · 2 guests");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain(">Check availability</button>");
  });

  it("is in view and not inert by default", () => {
    const top = opening(render());
    expect(top).not.toContain("inert");
    expect(top).toContain('data-visible="true"');
  });

  it("is inert and out of view when hidden", () => {
    const top = opening(render({ visible: false }));
    expect(top).toMatch(/\binert=""/);
    expect(top).toContain('data-visible="false"');
    expect(top).toContain("pointer-events-none");
    expect(top).toContain("opacity-0");
  });

  it("is fixed to the bottom on paper with the sticky shadow, 68px plus the safe area, and no blur", () => {
    const html = render();
    expect(html).toContain("fixed inset-x-0 bottom-0");
    expect(html).toContain("bg-paper");
    expect(html).toContain("shadow-[var(--shadow-sticky)]");
    expect(html).toContain("min-h-[68px]");
    expect(html).toContain("pb-[env(safe-area-inset-bottom)]");
    expect(html).not.toMatch(/backdrop-blur|blur\(|transition-all/);
  });
});

describe("StickyActionBar motion", () => {
  it("slides only under motion-safe and fades otherwise, 240ms in and 160ms out", () => {
    const shown = stickyBarClasses(true);
    const hidden = stickyBarClasses(false);
    expect(shown).toContain("duration-[240ms]");
    expect(hidden).toContain("duration-[160ms]");
    for (const c of [shown, hidden]) expect(c).toContain("ease-[cubic-bezier(0.32,0.72,0,1)]");
    const moving = `${shown} ${hidden}`.split(/\s+/).filter((c) => /transform:|translate/.test(c) && !c.startsWith("transition-"));
    expect(moving.length).toBeGreaterThan(0);
    for (const c of moving) expect(c).toMatch(/^motion-safe:/);
  });
});

describe("publishStickyBar", () => {
  it("publishes the height and sets the attribute while shown", () => {
    const { root, vars, attrs } = fakeRoot();
    publishStickyBar(root, true, 67.4);
    expect(vars.get(STICKY_BAR_HEIGHT_VAR)).toBe("68px");
    expect(attrs.has(STICKY_BAR_ATTR)).toBe(true);
  });

  it("publishes 0 and clears the attribute when hidden", () => {
    const { root, vars, attrs } = fakeRoot();
    publishStickyBar(root, true, 68);
    publishStickyBar(root, false, 68);
    expect(vars.get(STICKY_BAR_HEIGHT_VAR)).toBe("0px");
    expect(attrs.has(STICKY_BAR_ATTR)).toBe(false);
  });

  it("publishes 0 when a breakpoint class hides the bar (no height)", () => {
    const { root, vars, attrs } = fakeRoot();
    publishStickyBar(root, true, 0);
    expect(vars.get(STICKY_BAR_HEIGHT_VAR)).toBe("0px");
    expect(attrs.has(STICKY_BAR_ATTR)).toBe(false);
  });

  it("clears everything on unmount", () => {
    const { root, vars, attrs } = fakeRoot();
    publishStickyBar(root, true, 68);
    clearStickyBar(root);
    expect(vars.has(STICKY_BAR_HEIGHT_VAR)).toBe(false);
    expect(attrs.has(STICKY_BAR_ATTR)).toBe(false);
  });

  it("names the variable and attribute globals.css and the WhatsApp button read", () => {
    expect([STICKY_BAR_HEIGHT_VAR, STICKY_BAR_ATTR]).toEqual(["--sticky-bar-h", "data-sticky-bar"]);
    const source = readFileSync(join(process.cwd(), "src/components/ui/sticky-action-bar.tsx"), "utf8");
    expect(source).toContain("document.documentElement");
  });

  it("pads the page by the bar's height, so a shown bar never covers the end of the footer (review L, S-2)", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    const body = css.match(/\bbody\s*\{[^}]*\}/)?.[0] ?? "";
    expect(body).toMatch(/padding-bottom:\s*calc\(var\(--cookie-banner-height, 0px\) \+ var\(--sticky-bar-h, 0px\)\)/);
  });
});
