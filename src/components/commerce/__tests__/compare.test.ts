import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The comparison table states fields or says "Not stated" (frontend review
 * 140, FR-5; build plan 07, B1-2). `ComparisonTable` needs the app provider,
 * so its copy is pinned on the source: no rating (the `Rating` primitive
 * renders an aria-label starting "Rated"), no confirmation time, no "all-in",
 * and the button follows the listing mode through `cardCue`. Cards carry no
 * Compare control (owner decision, 2 December 2026).
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const compare = strip(read("src/components/commerce/compare.tsx"));
const card = strip(read("src/components/commerce/activity-card.tsx"));

describe("comparison table", () => {
  it("has no rating", () => {
    expect(compare).not.toMatch(/\bRating\b/);
    expect(compare).not.toMatch(/aria-label=\{?[`"]Rated/);
    expect(compare).not.toMatch(/\.rating\b|reviewCount/);
  });

  it("names no confirmation time and no all-in price", () => {
    expect(compare).not.toMatch(/in 2h|within two hours/i);
    expect(compare).toContain("Operator confirms");
    expect(compare).not.toMatch(/all-in/i);
  });

  it("says Not stated for an unknown cell", () => {
    expect(compare).toContain("Not stated");
    expect(compare).not.toContain("No meals included");
  });

  it("decides price, instant and the button from the shared helpers", () => {
    expect(compare).toMatch(/priceDisplayFor\(/);
    expect(compare).toMatch(/isInstantConfirmation\(/);
    expect(compare).toMatch(/\{cardCue\(a\)\}/);
    expect(compare).not.toContain("View & book");
  });

  it("the tray asks for no more items", () => {
    expect(compare).not.toMatch(/more to compare/);
  });
});

describe("no Compare control on cards", () => {
  it("the activity card renders no compare checkbox", () => {
    expect(card).not.toMatch(/toggleCompare|inCompare/);
    expect(card).not.toMatch(/>\s*Compare\s*</);
  });

  it("the /compare page is retired and the app state keeps no compare list (O-6)", () => {
    expect(existsSync(join(root, "src/app/compare/page.tsx"))).toBe(false);
    expect(read("next.config.mjs")).toMatch(/source: "\/compare", destination: "\/activities"/);
    expect(strip(read("src/components/providers/app-provider.tsx"))).not.toMatch(/toggleCompare|clearCompare|KEYS\.compare/);
  });
});
