import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { photoKeyFor } from "@/components/ui/scene";
import { HOW_BOOKING_WORKS } from "@/lib/claims";
import { categories } from "@/lib/data/categories";

/**
 * Home page sections (frontend review 140, FR-15, FR-22, FR-23, FR-25;
 * build plan 11, B5-1; preview spec P01; owner decisions 2026-12-02).
 *
 * The page is a server component that reads the live catalogue, so its
 * structure is pinned on the source: the sections in the preview order, each
 * with its own heading; the removed modules stay removed; one WhatsApp
 * control; the FAQ list that is rendered is the list in the JSON-LD; and no
 * editorial photo is chosen twice.
 */
const root = process.cwd();
/** Source without block and line comments. */
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const src = read("src/app/page.tsx");

/** The body of a `const NAME ... = [ ... ];` block in the page source. */
function constBlock(name: string): string {
  const start = src.indexOf(`const ${name}`);
  expect(start, name).toBeGreaterThan(-1);
  const end = src.indexOf("];", start);
  return src.slice(start, end);
}

describe("home sections", () => {
  const ORDER = [
    "<HomeHero",
    'title="What kind of day?"',
    'title="Good places to start"',
    'title="Desert safaris"',
    'title="Better together"',
    'title="Travelling with…"',
    "How booking works",
    'title="Questions"',
  ];

  it("renders the sections in the preview order", () => {
    const at = ORDER.map((needle) => src.indexOf(needle));
    for (const [i, pos] of at.entries()) expect(pos, ORDER[i]).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("labels every section below the hero by its own heading id", () => {
    const ids = [...src.matchAll(/aria-labelledby="(home-[a-z-]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(src).toMatch(new RegExp(`id="${id}"`));
    // The desert band labels itself by the id it is given.
    expect(src).toMatch(/<FeatureBand[\s\S]*?id="home-desert"/);
  });

  it("has one h1, drawn by the hero", () => {
    expect(src).not.toMatch(/<h1\b/);
    expect(src.match(/<HomeHero\b/g)).toHaveLength(1);
  });

  it("drops the trust bar, marquee, stat strip, icon cards, review cards and floating button", () => {
    for (const gone of [
      "TrustMarquee",
      "SocialProofStrip",
      "WhyOutlyy",
      "SisterBrandReviews",
      "FloatingWhatsApp",
      "WhatsAppCard",
      "QuickChips",
      "Badge",
      "kicker=",
    ]) {
      expect(src, gone).not.toContain(gone);
    }
  });

  it("has exactly one WhatsApp control: the line under the FAQ", () => {
    expect(src.match(/<WhatsApp\w+/g)).toEqual(["<WhatsAppLine"]);
  });

  it("puts the sister-company line inside How booking works", () => {
    const how = src.slice(src.indexOf('id="home-how"'), src.indexOf('id="home-faq"'));
    expect(how).toContain("<SisterBrandLine");
    expect(how).toMatch(/HOW_BOOKING_WORKS\.map\(/);
  });

  it("writes no rupee literal, no emoji and no reply time", () => {
    expect(src).not.toContain("₹");
    expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(src).not.toMatch(/reply in|\d+\s?minutes/i);
  });
});

describe("How booking works is instant-first (owner change 1)", () => {
  it("step 2 is the owner's wording", () => {
    expect(HOW_BOOKING_WORKS[1].lead).toBe("Book and get confirmed straight away.");
    expect(HOW_BOOKING_WORKS[1].rest).toBe(
      "Most tickets confirm the moment you pay. A few experiences need us to check the price and your place with the operator first; the listing tells you before you start.",
    );
  });
});

describe("home FAQ", () => {
  it("has the five preview questions", () => {
    const faqs = constBlock("HOME_FAQS");
    expect(faqs.match(/\bq: "/g)).toHaveLength(5);
    expect(faqs).not.toMatch(/UPI/);
  });

  it("renders the same list it puts in the JSON-LD", () => {
    expect(src).toMatch(/<Accordion items=\{HOME_FAQS\}/);
    expect(src).toMatch(/mainEntity: HOME_FAQS\.map\(/);
  });
});

describe("photos on the home page (FR-25)", () => {
  const photoSrcs = (name: string) => [...constBlock(name).matchAll(/src: "([^"]+)"/g)].map((m) => m[1]);
  const keys = (list: string[]) => list.map((s) => photoKeyFor(s, "editorial"));

  it("every hero and desert candidate is a real editorial photo", () => {
    for (const name of ["HERO_PHOTOS", "DESERT_PHOTOS"]) {
      const list = photoSrcs(name);
      expect(list.length, name).toBeGreaterThan(0);
      for (const k of keys(list)) expect(k, name).not.toBeNull();
    }
  });

  it("the first hero and desert choices differ from each other and from every category tile", () => {
    const tileKeys = new Set(categories.map((c) => photoKeyFor(c.heroImage)).filter(Boolean));
    const hero = keys(photoSrcs("HERO_PHOTOS"))[0];
    const desert = keys(photoSrcs("DESERT_PHOTOS"))[0];
    expect(hero).not.toBe(desert);
    expect(tileKeys.has(hero)).toBe(false);
    expect(tileKeys.has(desert)).toBe(false);
  });

  it("chooses each photo through the page's used set, and combos through comboPhoto", () => {
    expect(src).toMatch(/unusedPhoto\(HERO_PHOTOS, usedPhotos\)/);
    expect(src).toMatch(/unusedPhoto\(DESERT_PHOTOS, usedPhotos\)/);
    expect(src).toMatch(/comboPhoto\(c\.combo, c\.included, \(src\) => usedPhotos\.has\(src\)\)/);
    expect(src).not.toMatch(/"dune-sunset"/);
  });
});
