import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollectionCard, ComboCard, comboMeta } from "../cards";
import { comboSavings } from "@/lib/catalog/combo-savings";
import type { Activity, Collection, Combo, Money } from "@/lib/types";

/**
 * Combo and collection cards (frontend review 140, FR-2, FR-3; owner change
 * 3; build plan 07 §1.7). A saving, a struck price and a count show only when
 * they are computed from live data passed in by the caller; the typed
 * `separatePrice` on the combo record is never drawn. Synthetic figures.
 */

function visible(html: string): string {
  return html
    .replace(/<span class="sr-only">[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const combo: Combo = {
  slug: "synthetic-combo",
  name: "Synthetic combo",
  tagline: "Two experiences, one booking.",
  heroImage: "dune-sunset",
  tier: "C",
  audience: "everyone",
  includedSlugs: ["part-a", "part-b"],
  bundlePrice: { inr: 9000, aed: 400 },
  // A typed figure that must never reach the screen.
  separatePrice: { inr: 99999, aed: 9999 },
  durationLabel: "Two half days",
  validity: "Valid 30 days",
  highlights: ["First highlight", "Second highlight"],
  upgrades: [],
  cancellationPolicy: "",
  freeCancellationHours: 0,
  faqs: [],
  confirmation: "on_request",
  fulfilmentMode: "inquiry",
} as unknown as Combo;

const part = (slug: string, adult: Money): Pick<Activity, "slug" | "price"> => ({ slug, price: { adult } });

const render = (parts: Pick<Activity, "slug" | "price">[], over: Partial<Combo> = {}, includedTitles?: string[]) => {
  const c = { ...combo, ...over };
  return renderToStaticMarkup(h(ComboCard, { combo: c, resolution: comboSavings(c, parts), includedCount: parts.length, includedTitles }));
};

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

describe("ComboCard", () => {
  it("shows the computed saving and the computed separate sum when parts cost more", () => {
    const html = render([part("part-a", { inr: 6000, aed: 260 }), part("part-b", { inr: 5000, aed: 220 })]);
    const text = visible(html);
    expect(text).toMatch(/Save .+ per adult/);
    expect(html).toContain("line-through");
    // Plan 10 B2-1 pick 2: the count line reads "{n} experiences" (was "{n}-activity package").
    expect(text).toContain("2 experiences");
    expect(text).not.toContain("99,999");
    expect(text).not.toMatch(/all-in/i);
  });

  it("no saving: no badge and no strike", () => {
    const html = render([part("part-a", { inr: 4000, aed: 180 }), part("part-b", { inr: 5000, aed: 220 })]);
    expect(visible(html)).not.toMatch(/save/i);
    expect(html).not.toContain("line-through");
    expect(visible(html)).toContain("2 experiences");
  });

  it("incomplete: reads Package, no badge, no strike, See details", () => {
    const html = render([part("part-a", { inr: 6000, aed: 260 })]);
    const text = visible(html);
    expect(text).toContain("Package");
    expect(text).not.toMatch(/\d experiences/);
    expect(text).not.toMatch(/save/i);
    expect(html).not.toContain("line-through");
    expect(text).toContain("See details");
  });

  it("a bundle with no price reads Price on request", () => {
    const text = visible(render([], { bundlePrice: { inr: 0, aed: 0 } }));
    expect(text).toContain("Price on request");
    expect(text).not.toMatch(/save/i);
  });

  it("no badge without a computed saving, whatever the stored figure says", () => {
    const html = render([part("part-a", { inr: 4000, aed: 180 }), part("part-b", { inr: 5000, aed: 220 })]);
    expect(visible(html)).not.toMatch(/save/i);
  });

  it("includes line: the titles when given, the count otherwise, Package when incomplete", () => {
    const parts = [part("part-a", { inr: 4000, aed: 180 }), part("part-b", { inr: 5000, aed: 220 })];
    expect(visible(render(parts, {}, ["Dubai Frame", "Aquarium"]))).toContain("Includes: Dubai Frame, Aquarium · Two half days");
    expect(visible(render(parts))).toContain("2 experiences · Two half days");
    expect(visible(render([part("part-a", { inr: 4000, aed: 180 })], {}, ["Dubai Frame"]))).toContain("Package · Two half days");
    expect(comboMeta({ resolution: { state: "no_saving", separate: { inr: 1, aed: 1 } }, includedCount: 1 })).toBe("1 experience");
  });

  it("one link per card, the pill is not a link, no hand-written CTA shadow", () => {
    const html = render([part("part-a", { inr: 6000, aed: 260 }), part("part-b", { inr: 5000, aed: 220 })]);
    expect(count(html, /<a\b/g)).toBe(1);
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>See details/);
    expect(html).not.toContain("shadow-[0_2px_0");
    expect(html).not.toMatch(/uppercase/);
  });
});

describe("CollectionCard", () => {
  const collection = {
    slug: "synthetic-collection",
    name: "Synthetic collection",
    audience: "Families",
    tagline: "Ideas for a day out.",
    narrative: "",
    heroImage: "dune-sunset",
    activitySlugs: ["a", "b", "c", "d", "e", "f", "g", "h"],
    faqs: [],
    tone: "warm",
  } as Collection;

  it("shows the resolved count, not the stored slug list, and never says hand-picked", () => {
    const text = visible(renderToStaticMarkup(h(CollectionCard, { collection, count: 3 })));
    expect(text).toContain("3 experiences");
    expect(text).not.toMatch(/\b8 (experiences|hand-picked)/);
    expect(text).not.toMatch(/hand-picked/i);
  });

  it("one experience is singular", () => {
    expect(visible(renderToStaticMarkup(h(CollectionCard, { collection, count: 1 })))).toMatch(/\b1 experience\b(?!s)/);
  });

  it("one link, See details cue, no audience line, no tagline, no arrow", () => {
    const html = renderToStaticMarkup(h(CollectionCard, { collection, count: 3 }));
    expect(count(html, /<a\b/g)).toBe(1);
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>See details/);
    expect(visible(html)).not.toContain("Families");
    expect(visible(html)).not.toContain("Ideas for a day out.");
    expect(html).not.toMatch(/uppercase/);
  });
});

describe("ComboCard photo (FR-25, lib/catalog/combo-photo)", () => {
  const resolution = comboSavings(combo, []);
  const photoOf = (slug: string) => `https://cdn.example.test/${slug}-photo.jpg`;
  const parts = [
    { slug: "part-b", images: [photoOf("part-b")] },
    { slug: "part-a", images: [photoOf("part-a")] },
  ];
  const card = (props: Record<string, unknown>) =>
    renderToStaticMarkup(h(ComboCard, { combo, resolution, includedCount: 2, ...props }));

  it("takes the first resolved part's photo, in the combo's own order, when given the parts", () => {
    const html = card({ parts });
    expect(html).toContain("part-a-photo");
    expect(html).not.toContain("part-b-photo");
  });

  it("shows the photo the page chose when one is passed", () => {
    const html = card({ parts, photo: photoOf("chosen") });
    expect(html).toContain("chosen-photo");
    expect(html).not.toContain("part-a-photo");
  });

  it("keeps the combo's own image without either", () => {
    expect(card({})).not.toMatch(/part-[ab]-photo/);
  });
});
