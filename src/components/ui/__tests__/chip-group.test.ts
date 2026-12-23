import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Imported Chip Group (kuratlielia, 21st.dev id 35042), adapted for the
 * filter panel and the quick chips (build plan 10, B2-3, pick 10). The unit
 * project has no DOM, so the toggle rule is tested on the pure helper and the
 * markup (roles, pressed state, 44px targets, reduced-motion handling) on a
 * static render and on the source. Synthetic options only.
 */

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {} }) }));
// A plain anchor in place of the router-aware link: no app router is mounted in a static render.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, prefetch: _prefetch, ...rest }: { href: string; children?: unknown; prefetch?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { ChipGroup, ChipLink, RemovableChip, toggleChipValue } = await import("../chip-group");

const OPTIONS = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Bravo" },
  { value: "c", label: "Charlie" },
];

const source = readFileSync(join(process.cwd(), "src/components/ui/chip-group.tsx"), "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const group = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(h(ChipGroup, { label: "Letters", options: OPTIONS, value: ["b"], onChange: () => {}, ...props }));

describe("toggleChipValue", () => {
  it("multiple: flips one value and keeps option order", () => {
    expect(toggleChipValue(OPTIONS, ["c"], "a")).toEqual(["a", "c"]);
    expect(toggleChipValue(OPTIONS, ["a", "c"], "a")).toEqual(["c"]);
  });

  it("single: selects one value alone, and a second tap clears it", () => {
    expect(toggleChipValue(OPTIONS, [], "b", "single")).toEqual(["b"]);
    expect(toggleChipValue(OPTIONS, ["a"], "b", "single")).toEqual(["b"]);
    expect(toggleChipValue(OPTIONS, ["b"], "b", "single")).toEqual([]);
  });
});

describe("ChipGroup markup", () => {
  it("is a named group of buttons whose pressed state follows the value", () => {
    const html = group();
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Letters"');
    expect(html.match(/<button/g)).toHaveLength(3);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(html).toMatch(/aria-pressed="true"[^>]*>[\s\S]*?Bravo/);
  });

  it("drops the second group name inside a fieldset", () => {
    const html = group({ withinFieldset: true });
    expect(html).not.toContain('role="group"');
    expect(html).not.toContain('aria-label="Letters"');
  });

  it("holds one tab stop, on the selected chip", () => {
    const html = group();
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-pressed="true" tabindex="0"/);
  });

  it("chips are 44px and selected is the ink-900 fill with white text", () => {
    const html = group();
    expect(html.match(/min-h-11/g)).toHaveLength(3);
    expect(html).toMatch(/aria-pressed="true"[^>]*class="[^"]*bg-ink-900[^"]*text-white/);
  });

  it("shows a count only when a number is passed", () => {
    expect(group()).not.toMatch(/tnum/);
    const html = group({ options: [{ value: "a", label: "Alpha", count: 12 }, { value: "b", label: "Bravo" }] });
    expect(html).toMatch(/Alpha<\/span><span class="[^"]*tnum[^"]*">12<\/span>/);
    expect(html.match(/tnum/g)).toHaveLength(1);
  });

  it("folds behind a +N more button that reports aria-expanded, and keeps a selected chip in view", () => {
    const html = group({ collapseAfter: 1, value: ["c"] });
    expect(html).toContain("Alpha");
    expect(html).toContain("Charlie");
    expect(html).not.toContain("Bravo");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>\+1 more<\/button>/);
  });

  it("uses no emoji", () => {
    expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe("motion", () => {
  it("the check animation is off under reduced motion", () => {
    expect(code).toContain('from "motion/react"');
    expect(code).toMatch(/const reduce = !!useReducedMotion\(\)/);
    expect(code).toMatch(/const transition = reduce \? INSTANT : CHECK/);
    expect(code).toMatch(/const INSTANT: Transition = \{ duration: 0 \}/);
  });

  it("every CSS transition or animation class is motion-safe, and none is transition-all", () => {
    expect(code).not.toMatch(/transition-all/);
    const classes = code.match(/[\w:-]*(?:transition|animate)-[\w[\]-]+/g) ?? [];
    for (const c of classes) expect(c, c).toMatch(/^motion-safe:/);
  });

  it("no dark: variants", () => {
    expect(code).not.toMatch(/\bdark:/);
  });
});

describe("variants", () => {
  it("ChipLink is a link with the chip look and no pressed state", () => {
    const html = renderToStaticMarkup(h(ChipLink, { href: "/search?pickup=1", children: "Hotel pickup" }));
    expect(html).toMatch(/^<a /);
    expect(html).toContain('href="/search?pickup=1"');
    expect(html).toContain("min-h-11");
    expect(html).not.toContain("aria-pressed");
  });

  it("RemovableChip is a 44px button named after the filter it removes", () => {
    const html = renderToStaticMarkup(
      h(RemovableChip, { label: "Hotel pickup", removeLabel: "Remove filter: Hotel pickup", onRemove: () => {} }),
    );
    expect(html).toMatch(/^<button type="button"/);
    expect(html).toContain('aria-label="Remove filter: Hotel pickup"');
    expect(html).toContain("min-h-11");
    expect(html).toContain("Hotel pickup");
    expect(html).not.toContain("aria-pressed");
  });
});
