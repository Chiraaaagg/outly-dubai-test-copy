import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GuestSelector } from "../pickers";
import { PriceBlock } from "../price";
import { guestAgesNotice, guestRowAges, offerPaxAges, PAGE_PAX_AGES, unitAgesFor } from "@/lib/pax-ages";
import type { UnitDefinition } from "@/server/quotes/contracts";
import type { PaxCount, PriceBand } from "@/lib/types";
import type { PriceDisplay } from "@/lib/catalog/price-display";

/**
 * The guest picker and the page's price lines with each option's own ages
 * (doc 30 N4, D22). Server-rendered markup: the visible hints, the words a
 * screen reader gets, the stepper descriptions and closed rows. Default
 * bands must render the page's wording exactly as before.
 */

const PAX: PaxCount = { adult: 2, child: 0, infant: 0, senior: 0 };
const noop = () => {};

const unit = (unitId: "adult" | "child" | "infant", ages: { ageMin: number | null; ageMax: number | null }): UnitDefinition => ({
  unitId,
  label: unitId,
  per: "person",
  ...ages,
  residency: "any",
  heightMinCm: null,
  heightMaxCm: null,
  seatConsuming: true,
  minQty: 0,
  maxQty: 10,
  price: { inr: 1000, aed: 40 },
  supplierUnit: unitId,
});

/** Visible text only: strips tags and the screen-reader copies. */
function visible(html: string): string {
  return html
    .replace(/<span class="sr-only">[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function picker(props: Partial<Parameters<typeof GuestSelector>[0]> = {}): string {
  return renderToStaticMarkup(h(GuestSelector, { value: PAX, onChange: noop, ...props }));
}

describe("guest picker ages", () => {
  it("parity: without a variant's own ages the page's hints render as before", () => {
    const html = picker();
    const text = visible(html);
    for (const hint of ["Age 12+", "Age 3–11", "Under 3 · usually free", "Age 60+ · reduced rate on many activities"]) expect(text).toContain(hint);
    // Passing the default variant's ages renders the same markup. Guest picker fix: typed units open a row only with a
    // unit of its own, so the default variant here carries all three (adult and child alone would close the infant row).
    const none = { ageMin: null, ageMax: null };
    expect(picker({ ages: guestRowAges({ units: [unit("adult", none), unit("child", none), unit("infant", none)] }) })).toBe(html);
    expect(picker({ ages: guestRowAges({}) })).toBe(html);
    expect(picker({ ages: guestRowAges(undefined) })).toBe(html);
  });

  it("screen readers get the ranges in words, and each stepper is described by its row's ages", () => {
    const html = picker();
    expect(html).toContain('<span aria-hidden="true">Age 3–11</span><span class="sr-only">Ages 3 to 11</span>');
    expect(html).toContain('<span class="sr-only">Age 12 and over</span>');
    expect(html).toContain('<span class="sr-only">Under 3, usually free</span>');
    const ids = [...html.matchAll(/<p id="([^"]+)" class="text-xs text-ink-500">/g)].map((m) => m[1]);
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(html.split(`aria-describedby="${id}"`).length - 1).toBe(2);
    // Steppers keep their names and stay native buttons (keyboard, focus), 44px (ui/number-stepper.tsx).
    expect(html).toContain('aria-label="Increase Children"');
    expect(html).toContain('type="button"');
    expect(html.match(/<button[^>]*aria-label="Increase Children"[^>]*>/)![0]).toContain("size-11");
  });

  it("an option with a child band under 8 and no infants shows its own ages and names the infant row in one muted line", () => {
    const bands = offerPaxAges({ childrenAllowed: true, childAge: 8, infantsAllowed: false, infantAge: 3 })!;
    const ages = guestRowAges({ units: [unit("adult", unitAgesFor(bands, "adult")), unit("child", unitAgesFor(bands, "child"))] });
    const html = picker({ ages });
    const text = visible(html);
    expect(text).toContain("Age 8+");
    expect(text).toContain("Age 3–7");
    expect(html).toContain('<span class="sr-only">Ages 3 to 7</span>');
    // FR-37 (frontend review 140, B3-1): the closed infant row is no dead stepper, but one muted line that says why.
    expect(text).toContain("Not available on this option: Infants (under 3).");
    expect(html).not.toContain('aria-label="Increase Infants"');
    expect(html).not.toContain('aria-label="Decrease Infants"');
    const childIncrease = html.match(/<button[^>]*aria-label="Increase Children"[^>]*>/)![0];
    expect(childIncrease).not.toContain(' disabled=""');
    // The attribute, not the word: the class holds Tailwind's `aria-disabled:` variants.
    expect(childIncrease).not.toContain('aria-disabled="true"');
  });

  it("an option with an infant band under 2 shows children from 2", () => {
    const bands = offerPaxAges({ childrenAllowed: true, childAge: 12, infantsAllowed: true, infantAge: 2 })!;
    const ages = guestRowAges({ units: (["adult", "child", "infant"] as const).map((id) => unit(id, unitAgesFor(bands, id))) });
    const text = visible(picker({ ages }));
    expect(text).toContain("Age 2–11");
    expect(text).toContain("Under 2 · usually free");
    expect(text).toContain("Age 12+");
  });
});

describe("an option with only an adult unit (guest picker fix)", () => {
  const ages = guestRowAges({ units: [unit("adult", { ageMin: 12, ageMax: null })] });

  it("keeps the page's hints, names the child and infant rows in one muted line and says why, also in words", () => {
    const html = picker({ ages });
    const text = visible(html);
    expect(text).toContain("Age 12+");
    // FR-37 (B3-1): no dead rows. The closed rows are one line, visible with the short ranges, read in words.
    expect(text).toContain("Not available on this option: Children (age 3–11), Infants (under 3).");
    const group = html.match(/<div role="group" aria-label="Guests" aria-describedby="([^"]+)"/)!;
    expect(html).toContain(
      `<p id="${group[1]}" class="pt-1 text-xs text-ink-500"><span aria-hidden="true">Not available on this option: Children (age 3–11), Infants (under 3).</span><span class="sr-only">Children: Ages 3 to 11, not available on this option. Infants: Under 3, not available on this option.</span></p>`,
    );
    for (const row of ["Children", "Infants"]) {
      expect(html).not.toContain(`aria-label="Increase ${row}"`);
      expect(html).not.toContain(`aria-label="Decrease ${row}"`);
    }
    expect(html.match(/<button[^>]*aria-label="Increase Adults"[^>]*>/)![0]).not.toContain(' disabled=""');
  });

  it("a closed row that still holds guests keeps its stepper, so they can be removed, and cannot be increased (D5)", () => {
    const html = picker({ ages, value: { adult: 2, child: 1, infant: 0, senior: 0 } });
    const increase = html.match(/<button[^>]*aria-label="Increase Children"[^>]*>/)![0];
    expect(increase).toContain('aria-disabled="true"');
    expect(increase).not.toContain(' disabled=""');
    const hintId = increase.match(/aria-describedby="([^"]+)"/)![1];
    expect(html).toMatch(new RegExp(`<p id="${hintId}"[^>]*>.*?not available on this option</span></p>`));
    expect(html.match(/<button[^>]*aria-label="Decrease Children"[^>]*>/)![0]).not.toContain(' disabled=""');
    // Only the infant row is in the muted line.
    expect(visible(html)).toContain("Not available on this option: Infants (under 3).");
  });
});

describe("review 111 follow-ups: instant only (D2), unit limits (D3), focus (D1, D6)", () => {
  const adultOnly = { units: [unit("adult", { ageMin: 12, ageMax: null })] };

  it("an inquiry listing's adult-only option renders the page's rows exactly as before", () => {
    expect(picker({ ages: guestRowAges(adultOnly, "inquiry") })).toBe(picker());
  });

  it("a row at its unit's limit cannot be increased; below it, it can", () => {
    const at = picker({ value: { adult: 4, child: 0, infant: 0, senior: 0 }, limits: { adult: 4 } });
    expect(at.match(/<button[^>]*aria-label="Increase Adults"[^>]*>/)![0]).toContain(' disabled=""');
    const below = picker({ value: { adult: 3, child: 0, infant: 0, senior: 0 }, limits: { adult: 4 } });
    expect(below.match(/<button[^>]*aria-label="Increase Adults"[^>]*>/)![0]).not.toContain(' disabled=""');
    // Over the limit (after a switch), the count can still be lowered.
    const over = picker({ value: { adult: 6, child: 0, infant: 0, senior: 0 }, limits: { adult: 4 } });
    expect(over.match(/<button[^>]*aria-label="Decrease Adults"[^>]*>/)![0]).not.toContain(' disabled=""');
  });

  it("a limit is said in words, and the disabled Increase is described by it (B3-1)", () => {
    const at = picker({ value: { adult: 4, child: 0, infant: 0, senior: 0 }, limits: { adult: 4 } });
    expect(visible(at)).toContain("Up to 4 adults on this option.");
    const limitId = at.match(/<p id="([^"]+)"[^>]*>Up to 4 adults on this option\.<\/p>/)![1];
    expect(at.match(/<button[^>]*aria-label="Increase Adults"[^>]*>/)![0]).toContain(`aria-describedby="${at.match(/<p id="([^"]+)" class="text-xs text-ink-500">/)![1]} ${limitId}"`);
    expect(visible(picker({ value: { adult: 1, child: 0, infant: 0, senior: 0 }, limits: { adult: 1 } }))).toContain("Up to 1 adult on this option.");
    expect(visible(picker({ value: { adult: 3, child: 0, infant: 0, senior: 0 }, limits: { adult: 4 } }))).not.toContain("Up to");
    // The whole group at its most: every Increase is disabled and the limit is one line.
    const full = picker({ value: { adult: 3, child: 1, infant: 0, senior: 0 }, max: 4 });
    expect(visible(full)).toContain("Up to 4 guests.");
    for (const row of ["Adults", "Children", "Infants", "Seniors"]) {
      expect(full.match(new RegExp(`<button[^>]*aria-label="Increase ${row}"[^>]*>`))![0]).toContain(' disabled=""');
    }
  });

  it("no group-size sales note: nothing about private vehicles at five guests or more (P10)", () => {
    const html = picker({ value: { adult: 5, child: 1, infant: 0, senior: 0 } });
    expect(html).not.toContain("private vehicle");
    expect(html).not.toContain("Booking for");
  });

  it("the guest group takes programmatic focus only when the caller asks for it, with the product's focus style", () => {
    // No outline-none: the global :focus-visible treatment shows where focus landed (re-review 111b N3).
    expect(renderToStaticMarkup(h(GuestSelector, { value: PAX, onChange: noop, focusable: true, focusRef: { current: null } }))).toContain(
      '<div role="group" aria-label="Guests" tabindex="-1" class="space-y-1">',
    );
    expect(picker()).not.toContain("tabindex");
  });

  it("the notice describes the group, before the closed rows, so focus on the group reads it (re-review 111b N2)", () => {
    const html = picker({ notice: "This option takes up to 4 adults online. Lower the number to continue.", ages: guestRowAges(adultOnly) });
    const ids = html.match(/<div role="group" aria-label="Guests" aria-describedby="([^"]+)"/)![1].split(" ");
    expect(ids).toHaveLength(2);
    expect(html).toContain(`<p id="${ids[0]}" class="mb-2`);
    expect(html).toMatch(new RegExp(`<p id="${ids[0]}"[^>]*>This option takes up to 4 adults online`));
    expect(html).toContain(`<p id="${ids[1]}" class="pt-1 text-xs text-ink-500"><span aria-hidden="true">Not available on this option: Children`);
    // No notice text: only the closed rows; nothing at all: no description.
    expect(picker({ notice: null, ages: guestRowAges(adultOnly) }).match(/aria-describedby="([^"]+)"/)![1].split(" ")).toHaveLength(1);
    expect(picker({ notice: null })).toContain('<div role="group" aria-label="Guests" class="space-y-1">');
  });
});

describe("option switch notice and closed rows (review 102 N4-02, N4-06)", () => {
  const bands = offerPaxAges({ childrenAllowed: true, childAge: 8, infantsAllowed: false, infantAge: 3 })!;
  const noInfants = { units: [unit("adult", unitAgesFor(bands, "adult")), unit("child", unitAgesFor(bands, "child"))] };
  const page = { units: [unit("adult", { ageMin: null, ageMax: null }), unit("child", { ageMin: null, ageMax: null }), unit("infant", { ageMin: null, ageMax: null })] };

  it("a caller that shows notices gets one polite live region, mounted while empty", () => {
    const empty = picker({ notice: null });
    expect(empty).toContain('<div role="status" aria-live="polite"></div>');
    // Callers that never pass a notice (combo, design system) render no region: their markup is unchanged.
    expect(picker()).not.toContain('role="status"');
  });

  it("the notice for an option switch is shown inline, inside the live region, above the rows", () => {
    const notice = guestAgesNotice(page, noInfants, { adult: 2, child: 1, infant: 1, senior: 0 })!;
    expect(notice).toBe("This option doesn't take infants, so 1 infant was removed from your guests. This option counts children as ages 3 to 7. Check your guest numbers.");
    const html = picker({ notice, ages: guestRowAges(noInfants) });
    const region = html.match(/<div role="status" aria-live="polite">(.*?)<\/div>/)![1];
    expect(region).toContain(notice.replace(/'/g, "&#x27;"));
    expect(html.indexOf('role="status"')).toBeLessThan(html.indexOf("Adults"));
  });

  it("the guests are one named group; a closed row's reason is its description, with no fake control", () => {
    const html = picker({ ages: guestRowAges(noInfants) });
    const group = html.match(/<div role="group" aria-label="Guests" aria-describedby="([^"]+)"/)!;
    expect(html).toContain(`<p id="${group[1]}" class="pt-1 text-xs text-ink-500">`);
    expect(html).toContain('<span class="sr-only">Infants: Under 3, not available on this option.</span>');
    // Every stepper is a native button; the closed infant row has none (FR-37: one muted line instead of a dead row).
    expect(html.match(/<button/g)).toHaveLength(6);
    expect(html).not.toContain('aria-disabled="true"');
    // Without closed rows the group has no description.
    expect(picker()).toContain('<div role="group" aria-label="Guests" class="space-y-1">');
  });
});

describe("page price lines", () => {
  const band: PriceBand = { adult: { inr: 5000, aed: 200 }, child: { inr: 4000, aed: 160 }, infant: { inr: 0, aed: 0 } } as PriceBand;
  // PriceBlock takes what the headline means from priceDisplayFor (frontend review 140, FR-1): an inquiry listing here.
  const display: PriceDisplay = { kind: "amount", amount: band.adult, prefix: "from", unit: "per adult", note: "inquiry" };
  const block = (ages?: Parameters<typeof PriceBlock>[0]["ages"]) => visible(renderToStaticMarkup(h(PriceBlock, { display, band, ...(ages !== undefined ? { ages } : {}) })));

  it("parity: the page's own ages by default", () => {
    expect(block()).toContain("Child (3–11):");
    expect(block()).toContain("Infant (under 3): Free");
    expect(block(PAGE_PAX_AGES)).toBe(block());
  });

  it("a listing's shared own ages, or none when its options differ", () => {
    const bands = offerPaxAges({ childrenAllowed: true, childAge: 10, infantsAllowed: true, infantAge: 2 })!;
    expect(block(bands)).toContain("Child (2–9):");
    expect(block(bands)).toContain("Infant (under 2): Free");
    expect(block(null)).toContain("Child (age by option):");
  });

  it("no child line when no option books children (guest picker fix)", () => {
    const html = visible(renderToStaticMarkup(h(PriceBlock, { display, band, childrenSold: false, infantsSold: false })));
    expect(html).not.toContain("Child");
    expect(html).not.toContain("Infant");
    expect(renderToStaticMarkup(h(PriceBlock, { display, band, childrenSold: false, infantsSold: false }))).not.toContain("<ul");
    expect(visible(renderToStaticMarkup(h(PriceBlock, { display, band, childrenSold: false })))).toContain("Infant (under 3): Free");
  });

  it("no infant line when no option books infants (review 102 N4-05)", () => {
    const html = visible(renderToStaticMarkup(h(PriceBlock, { display, band, infantsSold: false })));
    expect(html).not.toContain("Infant");
    expect(html).toContain("Child (3–11):");
    // Only an infant line to show: no empty list.
    const onlyInfant = renderToStaticMarkup(h(PriceBlock, { display, band: { adult: band.adult, infant: band.infant } as PriceBand, infantsSold: false }));
    expect(onlyInfant).not.toContain("<ul");
  });
});
