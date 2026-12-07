import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/types";

/**
 * Feature band and listing rows (owner pick 24, keep as built; build plan 11,
 * B5-0; preview P01 section 4). Each row is one link with a title, one meta
 * line, the card price and a chevron. Synthetic listings.
 */

vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { FeatureBand, ListingRowList, activityRow } = await import("../feature-band");

const listing = (slug: string, over: Partial<Activity> = {}) =>
  ({
    slug,
    title: `Synthetic ${slug}`,
    durationMinutes: 360,
    pickupIncluded: true,
    price: { adult: { inr: 3000, aed: 120 } },
    quoteOnly: false,
    fulfilmentMode: "instant",
    variants: [],
    ...over,
  }) as Activity;

const rows = [listing("evening-safari"), listing("on-request-safari", { price: { adult: { inr: 0, aed: 0 } } })].map(activityRow);

describe("activityRow", () => {
  it("links to the listing and reads the card meta and price", () => {
    const row = activityRow(listing("evening-safari"));
    expect(row.href).toBe("/activities/evening-safari");
    expect(row.meta).toContain("Hotel pickup");
    expect(row.price).toMatchObject({ kind: "amount", prefix: "from", unit: "per adult" });
  });
});

describe("ListingRowList", () => {
  const html = renderToStaticMarkup(h(ListingRowList, { rows }));

  it("is a list with one link per row", () => {
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toContain('href="/activities/evening-safari"');
  });

  it("prints title, meta, price and a hidden chevron", () => {
    expect(html).toContain("Synthetic evening-safari");
    expect(html).toContain("Hotel pickup");
    expect(html).toContain("per adult");
    expect(html).toContain("Price on request");
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("takes a caller-drawn price for rows that are not listings", () => {
    const custom = renderToStaticMarkup(
      h(ListingRowList, { rows: [{ href: "/x", title: "Synthetic ticket", priceSlot: h("span", null, "Synthetic price") }] }),
    );
    expect(custom).toContain("Synthetic price");
  });

  it("prints nothing when there are no rows, and hovers only on hover pointers", () => {
    expect(renderToStaticMarkup(h(ListingRowList, { rows: [] }))).toBe("");
    expect(html).not.toMatch(/(^|\s)hover:text-/);
  });
});

describe("FeatureBand", () => {
  it("is a section named by its heading, with the photo, rows and an honest link", () => {
    const html = renderToStaticMarkup(
      h(FeatureBand, {
        id: "desert-band",
        title: "Desert safaris",
        media: h("img", { src: "/synthetic.jpg", alt: "" }),
        rows,
        link: { href: "/categories/desert-safari", label: `See all ${rows.length} desert safaris` },
      }),
    );
    expect(html).toContain('aria-labelledby="desert-band"');
    expect(html).toMatch(/<h2 id="desert-band"[^>]*>Desert safaris<\/h2>/);
    expect(html).toContain('src="/synthetic.jpg"');
    expect(html).toContain("See all 2 desert safaris");
    expect(html).not.toMatch(/animate-/);
  });

  it("is not printed without rows", () => {
    expect(renderToStaticMarkup(h(FeatureBand, { id: "x", title: "Empty", media: null, rows: [] }))).toBe("");
  });
});
