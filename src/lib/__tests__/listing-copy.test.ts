import { describe, expect, it } from "vitest";
import { cancellationSummary, customerSafeFaqs, listingMetadata } from "../catalog/listing-copy";
import { siteConfig } from "../site-config";
import type { Activity, FulfilmentMode } from "../types";
import { TICKET_NON_REFUNDABLE_STATEMENT, cancellationPolicyBeforeQuote } from "../utils";

/**
 * Product metadata, cancellation sentence and FAQ guard (frontend review 140,
 * FR-11, FR-12, FR-13; build plan 07 §1.5).
 */

function activity(over: Partial<Activity> = {}): Activity {
  return {
    id: "act-1",
    slug: "test-listing",
    title: "Evening desert safari with dinner",
    subtitle: "Dune drive and camp dinner",
    tier: "B",
    categorySlug: "desert-safaris",
    secondaryCategorySlugs: [],
    collectionSlugs: [],
    images: [],
    imageAlt: "",
    rating: 4.9,
    reviewCount: 417,
    bookedThisMonth: 120,
    durationMinutes: 360,
    isPrivate: false,
    pickupIncluded: true,
    pickupZones: [],
    confirmation: "instant",
    fulfilmentMode: "instant",
    freeCancellationHours: 24,
    mobileVoucher: true,
    dietary: [],
    suitability: [],
    location: "Dubai desert",
    meetingPoint: "Hotel lobby",
    timeSlots: [],
    price: { adult: { inr: 3000, aed: 135 } },
    inclusions: [],
    exclusions: [],
    itinerary: [],
    importantInfo: [],
    cancellationPolicy: "Free cancellation up to 24 hours. Book with Rayna Tours.",
    variants: [],
    addOns: [],
    faqs: [],
    relatedSlugs: [],
    comboSlugs: [],
    supplier: { id: "sup-1", name: "Rayna Tours", source: "rayna", reliability: 90, verifiedSince: "2024-01-01" },
    badges: { bestseller: true, sellingFast: true },
    // Supplier SEO text of the kind found live (FR-11). It must never reach the metadata.
    seo: {
      title: "Desert Safari from USD 28.65 | Rayna Tours",
      description: "Rated 4.9 by 417 travellers. Instant confirmation, free cancellation. Reserve online with Rayna Tours.",
      keywords: ["desert safari"],
    },
    ...over,
  };
}

const cases: [string, Activity, FulfilmentMode][] = [
  ["an instant ticket", activity({ title: "Dubai Frame entry ticket", pickupIncluded: false, durationMinutes: 60, freeCancellationHours: 0 }), "instant"],
  ["an inquiry safari", activity({ fulfilmentMode: "inquiry", confirmation: "manual" }), "inquiry"],
  ["a quote-only listing", activity({ title: "Private yacht charter", quoteOnly: true, price: { adult: { inr: 0, aed: 0 } }, fulfilmentMode: "inquiry", confirmation: "manual" }), "inquiry"],
  ["an open-dated ticket", activity({ title: "Global Village entry", openDatedTicket: true, pickupIncluded: false, durationMinutes: 0 }), "instant"],
];

describe("listingMetadata is built from page fields only", () => {
  it.each(cases)("%s: no rating, review count, supplier name or seo text", (_label, a, mode) => {
    const { title, description } = listingMetadata(a, { mode });
    const both = `${title} ${description}`;
    expect(both).not.toMatch(/rated|reviews?\b|travellers|4\.9|417/i);
    expect(both).not.toMatch(/rayna/i);
    expect(both).not.toContain(a.seo.title);
    expect(both).not.toContain(a.seo.description);
    expect(both).not.toMatch(/USD|28\.65/);
  });

  it.each(cases)("%s: the title is the listing title, with no price", (_label, a, mode) => {
    const { title } = listingMetadata(a, { mode });
    expect(title).toBe(a.title);
    expect(title).not.toMatch(/AED|₹|\$|\bfrom\b|\d+(\.\d+)? ?(per|\/)/i);
  });

  it("does not say Instant confirmation when the fields do not say so", () => {
    for (const [, a, mode] of cases) {
      expect(listingMetadata(a, { mode }).description).not.toMatch(/instant confirmation/i);
    }
  });

  it("an instant ticket: duration, meet at the venue, non-refundable, price in AED with the instant note", () => {
    const [, a, mode] = cases[0];
    expect(listingMetadata(a, { mode }).description).toBe(
      `About 1 hour. Meet at the venue. ${cancellationPolicyBeforeQuote(0)} AED 135 per adult. Taxes and fees included.`,
    );
  });

  it("an inquiry safari: pickup, free cancellation, from … per adult with the inquiry note", () => {
    const [, a, mode] = cases[1];
    expect(listingMetadata(a, { mode }).description).toBe(
      `About 6 hours. Hotel pickup included. ${cancellationPolicyBeforeQuote(24)} From AED 135 per adult. Indicative. We confirm the final price before you pay.`,
    );
  });

  it("a quote-only listing with no price says Price on request, never from 0", () => {
    const [, a, mode] = cases[2];
    const { description } = listingMetadata(a, { mode });
    expect(description).toContain("Price on request.");
    expect(description).not.toMatch(/\bfrom\b[^.]*\b0\b/i);
  });

  it("an open-dated ticket: no duration when unknown, the ticket statement", () => {
    const [, a, mode] = cases[3];
    const { description } = listingMetadata(a, { mode });
    expect(description.startsWith("Meet at the venue.")).toBe(true);
    expect(description).toContain(TICKET_NON_REFUNDABLE_STATEMENT);
    expect(description).not.toMatch(/free cancellation/i);
  });

  it("uses the rendered mode, not the stored one", () => {
    const a = activity();
    expect(listingMetadata(a, { mode: "inquiry" }).description).toContain("Indicative. We confirm the final price before you pay.");
  });
});

describe("cancellationSummary: one sentence per policy", () => {
  it("free cancellation, paid online → the free sentence, self-service allowed", () => {
    expect(cancellationSummary(activity({ freeCancellationHours: 24 }), "instant")).toEqual({
      sentence: cancellationPolicyBeforeQuote(24),
      selfService: true,
    });
  });

  it("free cancellation, inquiry → the free sentence, no self-service", () => {
    expect(cancellationSummary(activity({ freeCancellationHours: 48 }), "inquiry")).toEqual({
      sentence: cancellationPolicyBeforeQuote(48),
      selfService: false,
    });
  });

  it("non-refundable → the non-refundable sentence, no self-service", () => {
    const r = cancellationSummary(activity({ freeCancellationHours: 0 }), "instant");
    expect(r).toEqual({ sentence: cancellationPolicyBeforeQuote(0), selfService: false });
    expect(r.sentence).toMatch(/non-refundable/);
  });

  it("open-dated → the ticket statement wins over free hours, no self-service", () => {
    expect(cancellationSummary(activity({ freeCancellationHours: 24, openDatedTicket: true }), "instant")).toEqual({
      sentence: TICKET_NON_REFUNDABLE_STATEMENT,
      selfService: false,
    });
  });

  it("never reads the supplier's free-text policy", () => {
    const r = cancellationSummary(activity({ cancellationPolicy: "Call Rayna Tours to cancel." }), "instant");
    expect(r.sentence).not.toMatch(/rayna/i);
  });
});

describe("customerSafeFaqs", () => {
  const clean = { q: "Is hotel pickup included?", a: "Yes, from most hotels in Dubai. Pickup is around 3pm, e.g. 3.15pm in the Marina." };
  const host = new URL(siteConfig.siteUrl).hostname.replace(/^www\./, "");

  it("drops an answer that names another site (frame.tickets)", () => {
    expect(customerSafeFaqs([{ q: "Where can I buy tickets?", a: "Tickets can be purchased from frame.tickets." }])).toEqual([]);
  });

  it("drops an answer with a URL", () => {
    expect(customerSafeFaqs([{ q: "Where is the map?", a: "See https://maps.example/xyz for the map." }])).toEqual([]);
    expect(customerSafeFaqs([{ q: "Where is the map?", a: "See www.example.org." }])).toEqual([]);
  });

  it("drops an answer that says our website", () => {
    expect(customerSafeFaqs([{ q: "Can I book later?", a: "Yes, book any time on our website." }])).toEqual([]);
  });

  it("drops an entry whose question carries the outside domain", () => {
    expect(customerSafeFaqs([{ q: "Is Booking.com cheaper?", a: "Prices vary." }])).toEqual([]);
  });

  it("keeps a clean answer and the site's own host, in order", () => {
    const own = { q: "Where do I see my booking?", a: `On your booking page at ${host}.` };
    expect(customerSafeFaqs([clean, { q: "x", a: "See frame.tickets" }, own])).toEqual([clean, own]);
  });
});
