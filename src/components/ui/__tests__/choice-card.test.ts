import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CHOICE_CARD_CLASS, CHOICES_SHOWN_OPEN, ChoiceCard, ChoiceCardGroup, addExtrasLabel } from "../choice-card";
import { FREE_EXTRA_TEXT, extraUnitLabel, isFreeExtra } from "@/lib/catalog/price-labels";
import type { AddOn } from "@/lib/types";

/**
 * Extras cards, adapted from the felipemenezes098 Choice Cards (21st.dev demo
 * 24928; frontend review 140, package B3-2, owner pick 17). Static render and
 * source checks (no DOM in the unit project). Synthetic extras only.
 */

const source = readFileSync(join(process.cwd(), "src/components/ui/choice-card.tsx"), "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const count = (html: string, needle: string) => html.split(needle).length - 1;

const addOn = (id: string, over: Partial<AddOn> = {}): AddOn => ({
  id,
  name: id,
  description: "",
  price: { inr: 2000, aed: 90 },
  perPerson: true,
  category: "access",
  ...over,
});

/** The card props the booking widget (B3-3) builds from the B3-0 helpers; the amount as plain AED text here. */
function cardFor(a: AddOn, checked = false) {
  const free = isFreeExtra(a);
  return {
    key: a.id,
    label: a.name,
    description: a.description || undefined,
    free,
    price: free ? undefined : `AED ${a.price.aed}`,
    unit: free ? undefined : extraUnitLabel(a),
    checked,
    onCheckedChange: () => {},
  };
}

const card = (a: AddOn, checked = false) => renderToStaticMarkup(h(ChoiceCard, cardFor(a, checked)));

describe("ChoiceCard price and unit", () => {
  it("prints the price, then the unit: per guest", () => {
    const html = card(addOn("Quad bike, 20 min"));
    expect(html).toMatch(/AED 90<\/span><span[^>]*> per guest/);
    expect(html).not.toMatch(/\+\s*AED/);
  });

  it("an extra charged once reads per booking", () => {
    const html = card(addOn("Photo pack", { perPerson: false, price: { inr: 3000, aed: 120 } }));
    expect(html).toMatch(/AED 120<\/span><span[^>]*> per booking/);
  });

  it("a free extra reads No extra charge, with no unit", () => {
    const html = card(addOn("Water", { price: { inr: 0, aed: 0 } }));
    expect(html).toContain(`>${FREE_EXTRA_TEXT}<`);
    expect(html).not.toMatch(/per guest|per booking|AED 0|Free</);
  });
});

describe("ChoiceCard semantics", () => {
  it("one checkbox named by the title and described by the price line and the description", () => {
    const html = card({ ...addOn("Quad bike, 20 min"), description: "Single rider" }, true);
    expect(count(html, 'role="checkbox"')).toBe(1);
    expect(html).toContain('aria-checked="true"');
    const id = html.match(/<label for="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`aria-labelledby="${id}-title"`);
    expect(html).toContain(`aria-describedby="${id}-price ${id}-desc"`);
    expect(html).toContain(`id="${id}-title"`);
  });

  it("the whole card is the target, at least 44px, and shows the keyboard focus", () => {
    expect(CHOICE_CARD_CLASS).toContain("min-h-11");
    expect(CHOICE_CARD_CLASS).toContain("cursor-pointer");
    expect(CHOICE_CARD_CLASS).toContain("has-[:focus-visible]:outline-3");
  });
});

describe("ChoiceCardGroup folding (owner pick 17)", () => {
  const group = (n: number, selected = 0) =>
    renderToStaticMarkup(
      h(ChoiceCardGroup, {
        legend: "Optional extras",
        count: n,
        selectedCount: selected,
        children: Array.from({ length: n }, (_, i) => h(ChoiceCard, cardFor(addOn(`Extra ${i + 1}`), i < selected))),
      }),
    );

  it("addExtrasLabel folds only above two", () => {
    expect(CHOICES_SHOWN_OPEN).toBe(2);
    expect(addExtrasLabel(1)).toBeNull();
    expect(addExtrasLabel(2)).toBeNull();
    expect(addExtrasLabel(3)).toBe("Add extras (3)");
  });

  it("two or fewer: shown open under a visible legend, no toggle", () => {
    const html = group(2);
    expect(html).toContain("<fieldset");
    expect(html).toMatch(/<legend class="[^"]*text-sm[^"]*">Optional extras<\/legend>/);
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toMatch(/\shidden=""/);
    expect(count(html, 'role="checkbox"')).toBe(2);
  });

  it("more than two: behind one Add extras (n) button, closed, still named for screen readers", () => {
    const html = group(3);
    expect(html).toMatch(/<legend class="sr-only">Optional extras<\/legend>/);
    expect(html).toMatch(/<button type="button" aria-expanded="false" aria-controls="([^"]+)"[^>]*><span>Add extras \(3\)/);
    expect(html).not.toContain(" added");
    const panel = html.match(/aria-controls="([^"]+)"/)?.[1];
    expect(html).toMatch(new RegExp(`<div id="${panel}" hidden=""`));
    expect(html).toContain("min-h-11");
  });

  it("opens by itself when an extra inside is already ticked", () => {
    const html = group(3, 1);
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toMatch(/<div id="[^"]+" hidden=""/);
  });

  it("the toggle keeps the ticked count, so folding never hides a choice unseen (review N2)", () => {
    expect(group(3, 1)).toMatch(/Add extras \(3\)<span[^>]*> · 1 added<\/span>/);
  });
});

describe("ChoiceCard import hygiene", () => {
  it("uses the installed radix-ui package, OUTLYY tokens, and none of the demo's data or copy", () => {
    expect(code).toMatch(/from "radix-ui"/);
    expect(code).not.toMatch(/@radix-ui\//);
    expect(code).not.toMatch(/dark:/);
    expect(code).not.toMatch(/\$\d|\/mo|24\/7|response SLA|Extra storage/);
    expect(code).not.toMatch(/border-primary|text-muted-foreground|ring-offset-background/);
  });

  it("no motion beyond colour", () => {
    expect(code).not.toMatch(/transition-all|animate-|scale-|rotate-/);
  });
});
