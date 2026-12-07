import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The chips with no animation (`ui/chip.tsx`), split out of the Chip Group
 * import so that pages drawing only chip links do not ship `motion`
 * (independent review of Batch 2, S-6). Static render and source pins; the
 * unit project has no DOM.
 */

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {} }) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, prefetch: _prefetch, ...rest }: { href: string; children?: unknown; prefetch?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const chip = await import("../chip");
const group = await import("../chip-group");

const root = process.cwd();
const read = (p: string) =>
  readFileSync(join(root, p), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** Files that draw only chip links or the removable chip, never the animated toggle group. */
const CHIP_ONLY_USERS = [
  "src/app/attractions/[slug]/page.tsx",
  "src/app/search/page.tsx",
  "src/app/activities/page.tsx",
  "src/app/collections/[slug]/page.tsx",
  "src/app/categories/[slug]/page.tsx",
  "src/components/pages/landing-page.tsx",
];

describe("ui/chip.tsx carries no animation library", () => {
  const code = read("src/components/ui/chip.tsx");

  it("does not import motion, framer-motion or chip-group", () => {
    expect(code).not.toMatch(/from "(motion|motion\/react|framer-motion)"/);
    expect(code).not.toContain("chip-group");
  });

  it("chip-group takes the shared classes from it and re-exports the two chips", () => {
    const g = read("src/components/ui/chip-group.tsx");
    expect(g).toContain('import { CHIP, CHIP_OFF, CHIP_ON } from "@/components/ui/chip";');
    expect(g).toContain('export { ChipLink, RemovableChip } from "@/components/ui/chip";');
    expect(g).not.toMatch(/export function (ChipLink|RemovableChip)\b/);
    expect(group.ChipLink).toBe(chip.ChipLink);
    expect(group.RemovableChip).toBe(chip.RemovableChip);
  });
});

describe("pages that only draw chip links import them without motion", () => {
  it.each(CHIP_ONLY_USERS)("%s", (file) => {
    const code = read(file);
    expect(code).toContain('from "@/components/ui/chip"');
    expect(code).not.toContain('from "@/components/ui/chip-group"');
  });

  it("the active-filter row takes RemovableChip from ui/chip", () => {
    const code = read("src/components/commerce/filters.tsx");
    expect(code).toContain('import { RemovableChip } from "@/components/ui/chip";');
  });
});

describe("RemovableChip id", () => {
  it("puts the caller's id on the button, so focus can move to it", () => {
    const html = renderToStaticMarkup(
      h(chip.RemovableChip, { id: "filter-chip-x", label: "Hotel pickup", removeLabel: "Remove filter: Hotel pickup", onRemove: () => {} }),
    );
    expect(html).toMatch(/^<button id="filter-chip-x" type="button"/);
  });

  it("renders no id when none is given", () => {
    const html = renderToStaticMarkup(h(chip.RemovableChip, { label: "Halal", removeLabel: "Remove filter: Halal", onRemove: () => {} }));
    expect(html).toMatch(/^<button type="button"/);
  });
});
