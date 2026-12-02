import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardPrice, PriceBlock } from "../price";
import { priceDisplayFor } from "@/lib/catalog/price-display";
import { PRICE_NOTE } from "@/lib/claims";
import type { Activity, Money, PriceBand, Variant } from "@/lib/types";

/**
 * Prices on cards and the listing page (frontend review 140, FR-1, FR-6;
 * build plan 07, B1-2). What a price means comes from `priceDisplayFor`; these
 * components only draw it. No struck reference price, no saving percentage,
 * no "all-in" and no "nothing added at checkout". Synthetic figures.
 */

type PriceInput = Pick<Activity, "price" | "quoteOnly" | "fulfilmentMode" | "variants">;

const variant = (id: string): Variant => ({ id, name: id, blurb: "", delta: { inr: 0, aed: 0 }, highlights: [], isPrivate: false });
const ZERO: Money = { inr: 0, aed: 0 };

function listing(over: Partial<PriceInput> = {}): PriceInput {
  return {
    price: { adult: { inr: 3000, aed: 135 }, child: { inr: 2500, aed: 110 } },
    quoteOnly: false,
    fulfilmentMode: "instant",
    variants: [variant("standard")],
    ...over,
  };
}

/** Visible text: sr-only spans and tags removed, whitespace collapsed. */
function visible(html: string): string {
  return html
    .replace(/<span class="sr-only">[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const card = (l: PriceInput) => renderToStaticMarkup(h(CardPrice, { display: priceDisplayFor(l, { surface: "card" }) }));
const page = (l: PriceInput) => renderToStaticMarkup(h(PriceBlock, { display: priceDisplayFor(l), band: l.price as PriceBand }));

const CASES: [string, PriceInput][] = [
  ["zero-price safari", listing({ fulfilmentMode: "inquiry", price: { adult: ZERO } })],
  ["quote-only with a price", listing({ quoteOnly: true, fulfilmentMode: "inquiry", price: { adult: { inr: 45000, aed: 2000 } } })],
  ["inquiry listing", listing({ fulfilmentMode: "inquiry" })],
  ["instant listing", listing()],
];

describe("the three FR-1 cases", () => {
  it("a listing with no adult price reads Price on request, never from beside a zero", () => {
    const l = CASES[0][1];
    expect(visible(card(l))).toBe("Price on request");
    const p = visible(page(l));
    expect(p).toContain("Price on request");
    expect(p).toContain(PRICE_NOTE.onRequest);
    expect(p).not.toMatch(/\bfrom\b/i);
    expect(p).not.toContain("0.00");
    // No child line beside a price on request.
    expect(p).not.toContain("Child");
  });

  it("quote-only with a price reads from … per booking, with no note and no child line", () => {
    const l = CASES[1][1];
    expect(visible(card(l))).toMatch(/^from .+ per booking$/);
    const p = visible(page(l));
    expect(p).toMatch(/^from .+ per booking$/);
    expect(p).not.toContain(PRICE_NOTE.inquiry);
    expect(p).not.toContain(PRICE_NOTE.instant);
  });

  it("an inquiry listing reads from … per adult, with the confirm-first note on the page", () => {
    const l = CASES[2][1];
    expect(visible(card(l))).toMatch(/^from .+ per adult$/);
    const p = visible(page(l));
    expect(p).toMatch(/^from .+ per adult/);
    expect(p).toContain(PRICE_NOTE.inquiry);
    expect(p).not.toContain(PRICE_NOTE.instant);
  });

  it("an instant listing has no prefix on its page and says taxes and fees are included", () => {
    const l = CASES[3][1];
    expect(visible(card(l))).toMatch(/^from .+ per adult$/);
    const p = visible(page(l));
    expect(p).not.toMatch(/^from/);
    expect(p).toContain(PRICE_NOTE.instant);
    expect(p).not.toContain(PRICE_NOTE.inquiry);
  });
});

describe("no reference price and no unsourced claims", () => {
  it.each(CASES)("%s: no strike, no save, no all-in", (_name, l) => {
    for (const html of [card(l), page(l)]) {
      expect(html).not.toContain("line-through");
      expect(visible(html)).not.toMatch(/save/i);
      expect(visible(html)).not.toMatch(/all-in/i);
      expect(visible(html)).not.toMatch(/nothing added at checkout/i);
    }
  });

  it("the source has no compareAt, savings badge or QuotePrice", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/price.tsx"), "utf8");
    expect(src).not.toMatch(/compareAt/);
    expect(src).not.toMatch(/SavingsBadge|savingsPercent/);
    expect(src).not.toMatch(/QuotePrice/);
    expect(src).not.toMatch(/line-through/);
  });
});
