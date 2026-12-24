import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FactsRow } from "../facts-row";
import { listingFacts, type ListingFact, type ListingFactsInput } from "@/lib/catalog/listing-facts";

/**
 * The product facts row, adapted from the Item Action List by sean0205 (pick
 * 12; frontend review 140, preview C5, package B3-0). Synthetic listings.
 */

function listing(over: Partial<ListingFactsInput> = {}): ListingFactsInput {
  return {
    fulfilmentMode: "instant",
    confirmation: "instant",
    price: { adult: { inr: 3000, aed: 135 } },
    quoteOnly: false,
    freeCancellationHours: 0,
    openDatedTicket: false,
    pickupIncluded: true,
    durationMinutes: 360,
    ...over,
  };
}

const render = (facts: readonly ListingFact[], pickupAction?: unknown) =>
  renderToStaticMarkup(h(FactsRow, { facts, pickupAction: pickupAction as never }));

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("FactsRow", () => {
  it("one named list with one listitem per fact, at most four", () => {
    const html = render(listingFacts(listing()));
    expect(count(html, 'role="list"')).toBe(1);
    expect(html).toContain('aria-label="Key facts"');
    expect(count(html, 'role="listitem"')).toBe(4);
    const extra: ListingFact[] = [...listingFacts(listing()), { key: "duration", text: "Fifth" }];
    expect(count(render(extra), 'role="listitem"')).toBe(4);
  });

  it("prints the fact texts as plain 14px text", () => {
    const html = render(listingFacts(listing()));
    for (const t of ["Instant confirmation", "Non-refundable", "Hotel pickup", "6 hours"]) expect(html).toContain(t);
    expect(html).toContain("text-sm");
  });

  it("non-refundable is never a badge or pill", () => {
    const html = render(listingFacts(listing({ freeCancellationHours: 0 })));
    const item = html.slice(html.indexOf('data-fact="cancellation"'));
    const row = item.slice(0, item.indexOf('data-fact="pickup"'));
    expect(row).toContain("Non-refundable");
    expect(row).not.toMatch(/rounded-full|badge|bg-(warn|amber|danger)/i);
    expect(html).not.toMatch(/rounded-full/);
  });

  it("icons are inline with no disc and hidden from assistive technology", () => {
    const html = render(listingFacts(listing()));
    expect(count(html, 'aria-hidden="true"')).toBe(4);
    expect(html).not.toContain('data-variant="icon"');
    expect(html).not.toContain("bg-shell");
  });

  it("the action slot renders beside the pickup fact only", () => {
    const action = h("button", { type: "button" }, "Check my hotel");
    const html = render(listingFacts(listing()), action);
    expect(count(html, "Check my hotel")).toBe(1);
    expect(count(html, 'data-slot="item-actions"')).toBe(1);
    const pickup = html.slice(html.indexOf('data-fact="pickup"'));
    expect(pickup.slice(0, pickup.indexOf('data-fact="duration"'))).toContain("Check my hotel");
    expect(html).toContain("min-h-11");
  });

  it("no action slot without an action", () => {
    expect(render(listingFacts(listing()))).not.toContain('data-slot="item-actions"');
  });

  it("renders nothing with no facts", () => {
    expect(render([])).toBe("");
  });
});
