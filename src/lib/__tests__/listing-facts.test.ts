import { describe, expect, it } from "vitest";
import { FACT_TEXT, freeCancellationFact, listingFacts, type ListingFactsInput } from "../catalog/listing-facts";
import { isInstantConfirmation } from "../catalog/price-display";

/**
 * The product facts row (frontend review 140, preview C5; build plan 11 §1.4,
 * package B3-0; owner change 1). Synthetic listings only.
 */

function listing(over: Partial<ListingFactsInput> = {}): ListingFactsInput {
  return {
    fulfilmentMode: "instant",
    confirmation: "instant",
    price: { adult: { inr: 3000, aed: 135 } },
    quoteOnly: false,
    freeCancellationHours: 24,
    openDatedTicket: false,
    pickupIncluded: true,
    durationMinutes: 360,
    ...over,
  };
}

const texts = (a: ListingFactsInput) => listingFacts(a).map((f) => f.text);

describe("listingFacts", () => {
  it("returns at most four facts, in the fixed order", () => {
    const facts = listingFacts(listing());
    expect(facts.length).toBeLessThanOrEqual(4);
    expect(facts.map((f) => f.key)).toEqual(["confirmation", "cancellation", "pickup", "duration"]);
    expect(texts(listing())).toEqual(["Instant confirmation", "Free cancellation until 24h before", "Hotel pickup", "6 hours"]);
  });

  it("every key appears once at most", () => {
    const keys = listingFacts(listing()).map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  describe("confirmation (owner change 1)", () => {
    it("says Instant confirmation only where isInstantConfirmation says so", () => {
      const a = listing();
      expect(isInstantConfirmation(a)).toBe(true);
      expect(texts(a)).toContain(FACT_TEXT.instant);
    });

    it("an instant listing the operator confirms never says Instant confirmation", () => {
      const a = listing({ confirmation: "manual" });
      expect(isInstantConfirmation(a)).toBe(false);
      expect(texts(a)).not.toContain(FACT_TEXT.instant);
      expect(texts(a)[0]).toBe("Pay online, confirmed by the operator");
    });

    it("an inquiry listing reads We confirm before you pay, even with confirmation instant", () => {
      const a = listing({ fulfilmentMode: "inquiry", confirmation: "instant" });
      expect(texts(a)[0]).toBe("We confirm before you pay");
      expect(texts(a)).not.toContain(FACT_TEXT.instant);
    });

    it("an instant listing that cannot book online states no confirmation fact", () => {
      expect(listingFacts(listing({ price: { adult: { inr: 0, aed: 0 } } })).some((f) => f.key === "confirmation")).toBe(false);
      expect(listingFacts(listing({ quoteOnly: true })).some((f) => f.key === "confirmation")).toBe(false);
    });
  });

  describe("cancellation, from the fields", () => {
    it("states the free window in hours", () => {
      expect(texts(listing({ freeCancellationHours: 72 }))).toContain("Free cancellation until 72h before");
      expect(freeCancellationFact(48)).toBe("Free cancellation until 48h before");
    });

    it("zero hours reads Non-refundable", () => {
      expect(texts(listing({ freeCancellationHours: 0 }))).toContain("Non-refundable");
    });

    it("an open-dated ticket is non-refundable once issued, whatever the hours say", () => {
      const t = texts(listing({ openDatedTicket: true, freeCancellationHours: 24 }));
      expect(t).toContain("Open-dated ticket, non-refundable once issued");
      expect(t.join(" ")).not.toMatch(/free cancellation/i);
    });

    it("non-refundable is a plain fact like the others, never a badge object", () => {
      const fact = listingFacts(listing({ freeCancellationHours: 0 })).find((f) => f.key === "cancellation");
      expect(fact).toEqual({ key: "cancellation", text: "Non-refundable" });
    });
  });

  describe("pickup and duration", () => {
    it("pickup from pickupIncluded", () => {
      expect(texts(listing({ pickupIncluded: true }))).toContain("Hotel pickup");
      expect(texts(listing({ pickupIncluded: false }))).toContain("Meet at the venue");
    });

    it("duration only when the field holds minutes", () => {
      expect(texts(listing({ durationMinutes: 60 }))).toContain("1 hour");
      expect(listingFacts(listing({ durationMinutes: 0 })).some((f) => f.key === "duration")).toBe(false);
      expect(texts(listing({ durationMinutes: 0 })).join(" ")).not.toMatch(/on request/i);
    });
  });

  it("every fact's text comes from a field: changing an unrelated field changes nothing", () => {
    const a = listing();
    expect(listingFacts({ ...a })).toEqual(listingFacts(a));
    const changed = listingFacts(listing({ durationMinutes: 120, freeCancellationHours: 48, pickupIncluded: false }));
    expect(changed.map((f) => f.text)).toEqual(["Instant confirmation", "Free cancellation until 48h before", "Meet at the venue", "2 hours"]);
  });
});
