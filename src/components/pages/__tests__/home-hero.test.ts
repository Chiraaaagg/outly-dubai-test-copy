import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Home hero (owner pick 22, keep as built; build plan 11, B5-0; preview P01
 * section 1; owner decisions 2026-12-02): one headline, one instant-first
 * sentence, one working text search with a 48px submit, five text chips, one
 * editorial photo, no floating cards, nothing moving at first paint.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => "/" }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, prefetch: _p, ...rest }: { href: string; children?: unknown; prefetch?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { HomeHero, HERO_CHIPS, HERO_LEAD, HERO_TITLE } = await import("../home-hero");
const { HeroSearch } = await import("@/components/commerce/search-box");

const html = renderToStaticMarkup(h(HomeHero, { photo: { src: "skyline-gold", alt: "Synthetic skyline" } }));
const visible = html.replace(/<[^>]+>/g, " ");
const EMOJI = /\p{Extended_Pictographic}/u;

describe("HomeHero", () => {
  it("has one h1 with the preview headline", () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(HERO_TITLE).toBe("Things to do in Dubai, priced before you pay.");
    expect(html).toContain(HERO_TITLE);
  });

  it("leads instant-first (owner change 1)", () => {
    expect(HERO_LEAD).toBe(
      "Tickets, tours and desert safaris. Most book instantly online; for the rest, we confirm the price with the operator before you pay.",
    );
    expect(html).toContain("Most book instantly online");
  });

  it("has one search field and no date or guest inputs", () => {
    expect(html.match(/<input/g)).toHaveLength(1);
    expect(html).toMatch(/<form[^>]*action="\/search"[^>]*method="get"/);
    expect(html).toContain('name="q"');
    expect(visible).not.toMatch(/\bWhen\b|Guests|Find things to do/);
  });

  it("prints the five preview chips as links that wrap, without emoji", () => {
    expect(HERO_CHIPS.map((c) => c.label)).toEqual([
      "Desert safaris",
      "Attractions",
      "Cruises",
      "With hotel pickup",
      "Vegetarian and Jain meals",
    ]);
    expect(html).toContain('aria-label="Popular searches"');
    expect(html).toMatch(/aria-label="Popular searches"[^>]*class="[^"]*flex-wrap/);
    expect(EMOJI.test(visible)).toBe(false);
  });

  it("shows one editorial photo, loaded first", () => {
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toMatch(/fetchpriority="high"/i);
    expect(html).toContain('alt="Synthetic skyline"');
  });

  it("has no floating cards, badges, trust bar or first-paint motion", () => {
    expect(html).not.toMatch(/rotate-|absolute|animate-|backdrop-blur|sun-wash/);
    expect(visible).not.toMatch(/Replies on WhatsApp|Starting price/);
  });
});

describe("HeroSearch", () => {
  const form = renderToStaticMarkup(h(HeroSearch, {}));

  it("is a labelled search landmark with a 48px submit", () => {
    expect(form).toContain('role="search"');
    expect(form).toMatch(/<label[^>]*class="sr-only"[^>]*>Search experiences<\/label>/);
    expect(form).toMatch(/<button[^>]*type="submit"[^>]*aria-label="Search"/);
    expect(form).toMatch(/<button[^>]*class="[^"]*h-12 w-12/);
  });

  it("sends only the text query", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/search-box.tsx"), "utf8");
    const hero = src.slice(src.indexOf("export function HeroSearch"));
    expect(hero).toContain("/search?q=${encodeURIComponent(value)}");
    expect(hero).not.toMatch(/adults|children|infants|seniors|selected_date/);
  });
});
