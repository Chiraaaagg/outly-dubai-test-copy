import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyState } from "@/components/ui/empty-state";
import * as primitives from "@/components/ui/primitives";

/**
 * The empty state (wensity Empty State, adapted; plan doc 10, B2-0 pick 5; owner
 * change 7). Centred, plain, one heading at the requested level, the brand
 * illustration decorative and capped at 200px on phones (320px from sm).
 */

const render = (props: Partial<Parameters<typeof EmptyState>[0]> = {}) =>
  renderToStaticMarkup(h(EmptyState, { title: "Nothing saved yet", body: "Tap the heart on any experience.", ...props }));

describe("EmptyState", () => {
  it("centres the art, heading, text and actions in a plain 520px column", () => {
    const html = render({ illustration: "saved", action: h("a", { href: "/search" }, "Browse") });
    expect(html).toMatch(/^<div class="[^"]*\bmx-auto\b[^"]*\bitems-center\b[^"]*\btext-center\b/);
    expect(html).toContain("max-w-[520px]");
    expect(html).toContain("flex flex-wrap items-center justify-center gap-2.5");
  });

  it("has no dashed box and no tinted panel", () => {
    const html = render({ illustration: "cart" });
    expect(html).not.toContain("border-dashed");
    expect(html).not.toMatch(/bg-shell/);
    expect(html).not.toMatch(/rounded-\[var\(--radius-tile\)\]/);
  });

  it("caps the illustration at 200px on phones and 320px from sm, keeping its intrinsic size", () => {
    const html = render({ illustration: "search" });
    expect(html).toMatch(/<img src="\/brand\/empty\/outlyy-empty-search\.svg" alt="" width="320" height="200"/);
    expect(html).toMatch(/class="[^"]*max-w-\[200px\] sm:max-w-\[320px\]/);
  });

  it("renders exactly one heading, at the requested level (h3 by default)", () => {
    for (const level of ["h1", "h2", "h3"] as const) {
      const html = render({ headingAs: level });
      expect(html.match(/<h[1-6][ >]/g)).toEqual([`<${level} `]);
      expect(html).toContain(`<${level} class="text-lg">Nothing saved yet</${level}>`);
    }
    expect(render().match(/<h[1-6][ >]/g)).toEqual(["<h3 "]);
  });

  it("shows an icon in a frame (decorative) when there is no illustration", () => {
    const html = render({ icon: h("svg", { "data-icon": "x" }) });
    expect(html).not.toContain("<img");
    expect(html).toMatch(/<div class="[^"]*size-16[^"]*" aria-hidden="true"><svg data-icon="x">/);
  });

  it("moves the art in only when motion is allowed, and carries no dark variants", () => {
    const html = render({ illustration: "saved" });
    expect(html).toContain("motion-safe:animate-[pop-in_280ms_var(--ease-out-soft)_both]");
    expect(html).not.toMatch(/dark:/);
  });
});

describe("where the empty state lives", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("primitives re-exports it and no longer defines it", () => {
    expect(primitives.EmptyState).toBe(EmptyState);
    expect(read("src/components/ui/primitives.tsx")).not.toMatch(/export function EmptyState\b/);
  });

  it("stays a server component with no motion library, and carries the provenance header", () => {
    const src = read("src/components/ui/empty-state.tsx");
    expect(src).not.toContain('"use client"');
    expect(src).not.toMatch(/from "(framer-motion|motion|motion\/react)"/);
    expect(src).toContain("https://21st.dev/@wensity/components/empty-state");
    expect(src).toContain("demo id 27575");
    expect(src).toContain("docs/21st-dev/vendor/empty-state-wensity.tsx.txt");
  });
});
