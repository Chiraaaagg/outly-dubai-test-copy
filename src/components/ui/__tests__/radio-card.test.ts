import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  RADIO_CARD_CLASS,
  RADIO_DOT_CLASS,
  RadioCard,
  RadioCardGroup,
  SOLD_OUT_TEXT,
  radioCardDescribedBy,
} from "../radio-card";
import { optionPriceLabel } from "@/lib/catalog/price-labels";
import { computeBreakdown, type PricedActivity } from "@/lib/pricing";
import type { PaxCount, Variant } from "@/lib/types";

/**
 * Ticket option cards, adapted from the originui Radio Group "Card with icon"
 * (21st.dev demo 748; frontend review 140, package B3-2, owner pick 16). The
 * unit project has no DOM, so the markup is checked on a static render and
 * the source. Synthetic options and a synthetic listing only.
 */

const source = readFileSync(join(process.cwd(), "src/components/ui/radio-card.tsx"), "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const count = (html: string, needle: string | RegExp) =>
  typeof needle === "string" ? html.split(needle).length - 1 : (html.match(needle) ?? []).length;

type CardProps = Parameters<typeof RadioCard>[0];

const group = (cards: CardProps[], value?: string) =>
  renderToStaticMarkup(
    h(RadioCardGroup, {
      label: "Choose your option",
      value,
      onValueChange: () => {},
      children: cards.map((c) => h(RadioCard, { key: c.value, ...c })),
    }),
  );

// --- a synthetic listing for the price slot, filled the way the widget fills it ---

const variant = (id: string, over: Partial<Variant> = {}): Variant => ({
  id,
  name: id,
  blurb: "",
  delta: { inr: 0, aed: 0 },
  highlights: [],
  isPrivate: false,
  ...over,
});

const listing: PricedActivity = {
  slug: "synthetic-safari",
  title: "Synthetic safari",
  images: ["/x.jpg"],
  price: { adult: { inr: 3100, aed: 139 } },
  variants: [
    variant("shared"),
    variant("premium", { delta: { inr: 700, aed: 30 } }),
    variant("private", { isPrivate: true, delta: { inr: 2000, aed: 90 } }),
  ],
  addOns: [],
  quoteOnly: false,
  confirmation: "instant",
  fulfilmentMode: "instant",
  freeCancellationHours: 24,
  durationMinutes: 360,
};

const FOUR: PaxCount = { adult: 4, child: 0, infant: 0, senior: 0 };

/** The card props the booking widget (B3-3) builds from `optionPriceLabel`; the amount as plain AED text here. */
function cardFor(id: string, over: Partial<CardProps> = {}): CardProps {
  const label = optionPriceLabel(listing, id, FOUR);
  return { value: id, label: id, price: label ? `AED ${label.amount.aed}` : undefined, unit: label?.unit, ...over };
}

describe("RadioCardGroup", () => {
  it("is one radio group named by its visible label", () => {
    const html = group([cardFor("shared"), cardFor("premium")], "shared");
    expect(count(html, 'role="radiogroup"')).toBe(1);
    const labelId = html.match(/<p id="([^"]+)"[^>]*>Choose your option<\/p>/)?.[1];
    expect(labelId).toBeTruthy();
    expect(html).toContain(`aria-labelledby="${labelId}"`);
    expect(count(html, 'role="radio"')).toBe(2);
  });

  it("marks the chosen option checked and the others not", () => {
    const html = group([cardFor("shared"), cardFor("premium")], "premium");
    expect(count(html, 'aria-checked="true"')).toBe(1);
    expect(html).toMatch(/aria-checked="true"[^>]*value="premium"|value="premium"[^>]*aria-checked="true"/);
  });
});

describe("RadioCard price slot", () => {
  it("each option prints its own price, then the unit (AED 139 per adult), never a difference", () => {
    const html = group([cardFor("shared"), cardFor("premium")]);
    expect(html).toMatch(/AED 139<\/span><span[^>]*> per adult/);
    expect(html).toMatch(/AED 169<\/span><span[^>]*> per adult/);
    expect(html).not.toMatch(/\+\s*AED|\bpp\b|Included/);
  });

  it("a private option prints the party price the breakdown charges, for your 4 guests", () => {
    const expected = computeBreakdown(listing, FOUR, "private", []).total.aed;
    const html = group([cardFor("private")]);
    expect(html).toMatch(new RegExp(`AED ${expected}</span><span[^>]*> for your 4 guests`));
  });

  it("the price line, description and note are read with the option", () => {
    const html = group([cardFor("shared", { description: "Shared 4x4 with other guests", note: "No dune bashing" })]);
    const radioId = html.match(/role="radio"[^>]*id="([^"]+)"|id="([^"]+)"[^>]*role="radio"/);
    const id = radioId?.[1] ?? radioId?.[2];
    expect(id).toBeTruthy();
    expect(html).toContain(`aria-describedby="${id}-price ${id}-desc ${id}-note"`);
    expect(html).toContain(`<label for="${id}"`);
    expect(html).toContain(`id="${id}-price"`);
  });

  it("no price slot means no price line", () => {
    const html = group([{ value: "q", label: "On request" }]);
    expect(html).not.toContain("-price");
    expect(html).not.toContain("aria-describedby");
  });
});

describe("RadioCard sold out", () => {
  it("reads Sold out in words in place of the price, and cannot be chosen", () => {
    const html = group([cardFor("shared"), cardFor("premium", { soldOut: true })]);
    expect(SOLD_OUT_TEXT).toBe("Sold out");
    expect(count(html, ">Sold out<")).toBe(1);
    expect(count(html, "AED 169")).toBe(0);
    expect(html).toMatch(/value="premium"[^>]*disabled=""|disabled=""[^>]*value="premium"/);
    expect(html).toContain("data-sold-out");
  });

  it("is not shown by opacity alone", () => {
    expect(code).not.toMatch(/opacity-50/);
  });
});

describe("RadioCard targets and focus", () => {
  it("the whole card is the target, at least 44px, and shows the keyboard focus", () => {
    expect(RADIO_CARD_CLASS).toContain("min-h-11");
    expect(RADIO_CARD_CLASS).toContain("has-[:focus-visible]:outline-3");
    expect(RADIO_DOT_CLASS).toContain("after:absolute");
    expect(RADIO_DOT_CLASS).toContain("after:inset-0");
    expect(RADIO_CARD_CLASS).toContain("relative");
  });

  it("radioCardDescribedBy lists only what is printed", () => {
    expect(radioCardDescribedBy("x", { price: true, description: false, note: false })).toBe("x-price");
    expect(radioCardDescribedBy("x", { price: false, description: true, note: true })).toBe("x-desc x-note");
    expect(radioCardDescribedBy("x", { price: false, description: false, note: false })).toBeUndefined();
  });
});

describe("RadioCard import hygiene", () => {
  it("uses the installed radix-ui package, OUTLYY tokens, and none of the demo's brand marks", () => {
    expect(code).toMatch(/from "radix-ui"/);
    expect(code).not.toMatch(/@radix-ui\//);
    expect(code).not.toMatch(/dark:/);
    expect(code).not.toMatch(/clipPath|vc-a|Mastercard|Visa/);
    expect(code).not.toMatch(/border-input|text-muted-foreground|bg-primary/);
  });
});
