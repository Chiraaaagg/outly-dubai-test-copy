import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attractions, collections } from "@/lib/data/collections";
import { landingPages } from "@/lib/data/landing-pages";

/**
 * No hard-coded rupee amount on customer surfaces (frontend review 140,
 * FR-24; build plan 07 and 10, B2-3). A visitor who sees AED or USD must not
 * meet a "₹" written into the source: amounts render through `<Amount>` (all
 * three currencies in the HTML, CSS shows one) or `formatIn` with the
 * visitor's currency. Comments may name the sign; code and strings may not.
 */
const root = process.cwd();
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const FILES = [
  "src/components/commerce/filters.tsx",
  "src/components/commerce/search-box.tsx",
  "src/components/commerce/booking-widget.tsx",
  "src/components/commerce/combo-booking.tsx",
  "src/lib/search.ts",
  "src/components/pages/landing-page.tsx",
  "src/app/combos/[slug]/page.tsx",
  "src/app/saved/saved-client.tsx",
  "src/lib/data/combos.ts",
];

describe("no rupee literal outside comments", () => {
  it.each(FILES)("%s", (file) => {
    const lines = strip(readFileSync(join(root, file), "utf8"))
      .split("\n")
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => line.includes("₹"))
      .map(([n, line]) => `${file}:${n} ${line.trim()}`);
    expect(lines).toEqual([]);
  });
});

describe("the two booking widgets draw amounts through <Amount>", () => {
  it.each(["src/components/commerce/booking-widget.tsx", "src/components/commerce/combo-booking.tsx"])("%s", (file) => {
    const code = strip(readFileSync(join(root, file), "utf8"));
    expect(code).toContain('import { Amount } from "./price";');
    // priceIn stays only for text that leaves the page (the WhatsApp price label).
    const uses = code.match(/priceIn\([^)]*\)/g) ?? [];
    for (const u of uses) {
      const at = code.indexOf(u);
      expect(code.slice(Math.max(0, at - 80), at), u).toMatch(/priceLabel:/);
    }
    expect(code).not.toMatch(/<PriceText text=\{priceIn\(/);
  });
});

/**
 * Landing and hub copy that renders (body, questions, hub facts) and flows
 * into the FAQPage JSON-LD carries no typed currency amount (review L, S-1):
 * the live price list on the same page already shows today's price in the
 * visitor's currency. Fields the templates no longer render (`heroKicker`,
 * `benefits`) and collection names (page titles, unchanged) are not checked.
 */
const AMOUNT = /₹|\b(?:AED|USD|INR|Rs\.?)\s?\d|\d\s?(?:AED|USD|INR)\b|\$\s?\d|\b(?:hundred|thousand|lakh|crore)\s+(?:rupees|dirhams|dollars)\b/i;

const renderedCopy: [string, string][] = [
  ...landingPages.flatMap((p) => [
    [`${p.slug} heroSub`, p.heroSub] as [string, string],
    ...p.body.map((b, i): [string, string] => [`${p.slug} body[${i}]`, b]),
    ...p.faqs.flatMap((f, i): [string, string][] => [
      [`${p.slug} faqs[${i}].q`, f.q],
      [`${p.slug} faqs[${i}].a`, f.a],
    ]),
  ]),
  ...attractions.flatMap((a) => [
    [`${a.slug} blurb`, a.blurb] as [string, string],
    [`${a.slug} bestTime`, a.bestTime] as [string, string],
    [`${a.slug} gettingThere`, a.gettingThere] as [string, string],
    ...a.practical.map((x, i): [string, string] => [`${a.slug} practical[${i}]`, `${x.label} ${x.value}`]),
    ...a.faqs.flatMap((f, i): [string, string][] => [
      [`${a.slug} faqs[${i}].q`, f.q],
      [`${a.slug} faqs[${i}].a`, f.a],
    ]),
  ]),
  ...collections.flatMap((c) => [
    [`${c.slug} narrative`, c.narrative] as [string, string],
    ...c.faqs.flatMap((f, i): [string, string][] => [
      [`${c.slug} faqs[${i}].q`, f.q],
      [`${c.slug} faqs[${i}].a`, f.a],
    ]),
  ]),
];

describe("no typed currency amount in rendered landing, hub and collection copy", () => {
  it("has none", () => {
    const hits = renderedCopy.filter(([, text]) => AMOUNT.test(text)).map(([where]) => where);
    expect(hits).toEqual([]);
  });

  it("the check catches the forms it is meant to", () => {
    for (const bad of ["₹3,690", "AED 60", "60 AED", "$40", "fifty thousand rupees"]) expect(AMOUNT.test(bad), bad).toBe(true);
    for (const ok of ["Prices can be shown in rupees.", "Level 148", "aged 3–12", "Six per 4x4"]) expect(AMOUNT.test(ok), ok).toBe(false);
  });
});
