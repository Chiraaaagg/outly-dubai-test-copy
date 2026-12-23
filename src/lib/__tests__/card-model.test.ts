import { describe, expect, it } from "vitest";
import { cardBadge, cardMeta, cardModel, type CardModelInput } from "../catalog/card-model";
import type { Variant } from "../types";

/**
 * What a listing card shows (frontend review 140, FR-6, FR-10, FR-21; plan 10
 * B2-1; owner change 2). At most one badge and never a negative one; one meta
 * line with unknown items left out; price and cue from the Batch 1 helpers.
 * Synthetic listings.
 */

const variant = (id: string): Variant => ({ id, name: id, blurb: "", delta: { inr: 0, aed: 0 }, highlights: [], isPrivate: false });

function listing(over: Partial<CardModelInput> = {}): CardModelInput {
  return {
    freeCancellationHours: 0,
    isPrivate: false,
    durationMinutes: 180,
    pickupIncluded: false,
    price: { adult: { inr: 3000, aed: 135 } },
    quoteOnly: false,
    fulfilmentMode: "instant",
    variants: [variant("standard")],
    ...over,
  };
}

describe("cardBadge", () => {
  it("every flag set: one badge, free cancellation first", () => {
    expect(cardBadge({ freeCancellationHours: 24, isPrivate: true })).toBe("Free cancellation");
  });

  it("private when there is no free cancellation", () => {
    expect(cardBadge({ freeCancellationHours: 0, isPrivate: true })).toBe("Private");
  });

  it("none otherwise: a non-refundable listing never gets a badge", () => {
    expect(cardBadge({ freeCancellationHours: 0, isPrivate: false })).toBeNull();
  });
});

describe("cardMeta", () => {
  it("duration and pickup joined by a middle dot", () => {
    expect(cardMeta({ durationMinutes: 360, pickupIncluded: true })).toBe("6 hours · Hotel pickup");
  });

  it("no duration: the item is left out, never 'Duration on request' and never a dangling dot", () => {
    expect(cardMeta({ durationMinutes: 0, pickupIncluded: true })).toBe("Hotel pickup");
    expect(cardMeta({ durationMinutes: 0, pickupIncluded: false })).toBe("");
  });

  it("never prints undefined or NaN", () => {
    const meta = cardMeta({ durationMinutes: undefined as unknown as number, pickupIncluded: false });
    expect(meta).not.toMatch(/undefined|NaN/);
  });
});

describe("cardModel", () => {
  it("instant listing with a price: Book now, from … per adult", () => {
    const m = cardModel(listing());
    expect(m.cue).toBe("Book now");
    expect(m.price).toMatchObject({ kind: "amount", prefix: "from", unit: "per adult" });
  });

  it("inquiry listing: See details", () => {
    expect(cardModel(listing({ fulfilmentMode: "inquiry" })).cue).toBe("See details");
  });

  it("zero price: Price on request and See details, never Book now", () => {
    const m = cardModel(listing({ price: { adult: { inr: 0, aed: 0 } } }));
    expect(m.price).toEqual({ kind: "on_request" });
    expect(m.cue).toBe("See details");
  });

  it("quote-only: See details", () => {
    expect(cardModel(listing({ quoteOnly: true })).cue).toBe("See details");
  });

  it("every flag set: still one badge and a clean meta line", () => {
    const m = cardModel(listing({ freeCancellationHours: 48, isPrivate: true, pickupIncluded: true }));
    expect(m.badge).toBe("Free cancellation");
    expect(m.meta).toBe("3 hours · Hotel pickup");
  });
});
