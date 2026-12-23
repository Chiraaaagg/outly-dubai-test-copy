import { describe, expect, it } from "vitest";
import { bookableOnline, cardCue, isInstantConfirmation, lowestAdultPrice, priceDisplayFor, referencePriceFor } from "../catalog/price-display";
import type { Activity, ConfirmationType, FulfilmentMode, Money, Variant } from "../types";

/**
 * Price display rules (frontend review 140, FR-1, FR-6, FR-10; build plan 07
 * §1.2). Presentation only: these never change a number sent to the server.
 */

type PriceInput = Pick<Activity, "price" | "quoteOnly" | "fulfilmentMode" | "variants">;

const variant = (id: string): Variant => ({ id, name: id, blurb: "", delta: { inr: 0, aed: 0 }, highlights: [], isPrivate: false });

function listing(over: Partial<PriceInput> = {}): PriceInput {
  return {
    price: { adult: { inr: 3000, aed: 135 } },
    quoteOnly: false,
    fulfilmentMode: "instant",
    variants: [variant("standard")],
    ...over,
  };
}

const ZERO: Money = { inr: 0, aed: 0 };

describe("priceDisplayFor: the three FR-1 cases", () => {
  it("quote-only with no price reads Price on request", () => {
    expect(priceDisplayFor(listing({ quoteOnly: true, price: { adult: ZERO } }))).toEqual({ kind: "on_request" });
  });

  it("quote-only with a price reads from … per booking, with no note", () => {
    expect(priceDisplayFor(listing({ quoteOnly: true, price: { adult: { inr: 45000, aed: 2000 } } }))).toEqual({
      kind: "amount",
      amount: { inr: 45000, aed: 2000 },
      prefix: "from",
      unit: "per booking",
      note: null,
    });
  });

  it("a priced inquiry listing reads from … per adult, with the inquiry note", () => {
    expect(priceDisplayFor(listing({ fulfilmentMode: "inquiry" }))).toEqual({
      kind: "amount",
      amount: { inr: 3000, aed: 135 },
      prefix: "from",
      unit: "per adult",
      note: "inquiry",
    });
  });
});

describe("priceDisplayFor: zero never sits beside from", () => {
  const zeroCases: [string, Money][] = [
    ["zero in both currencies", ZERO],
    ["zero in INR only", { inr: 0, aed: 135 }],
    ["zero in AED only", { inr: 3000, aed: 0 }],
    ["negative", { inr: -1, aed: -1 }],
  ];
  it.each(zeroCases)("%s → on_request, in every mode and surface", (_label, adult) => {
    for (const fulfilmentMode of ["instant", "inquiry"] as const) {
      for (const quoteOnly of [false, true]) {
        for (const surface of ["card", "page"] as const) {
          const d = priceDisplayFor(listing({ fulfilmentMode, quoteOnly, price: { adult } }), { surface });
          expect(d).toEqual({ kind: "on_request" });
        }
      }
    }
  });

  it("no displayed amount is ever zero", () => {
    const d = priceDisplayFor(listing({ price: { adult: ZERO, child: { inr: 100, aed: 5 } } }), { surface: "card" });
    expect(d.kind).toBe("on_request");
  });
});

describe("priceDisplayFor: instant listings", () => {
  it("one variant on the product page has no prefix and the instant note", () => {
    expect(priceDisplayFor(listing(), { surface: "page" })).toEqual({
      kind: "amount",
      amount: { inr: 3000, aed: 135 },
      prefix: null,
      unit: "per adult",
      note: "instant",
    });
  });

  it("the page is the default surface", () => {
    expect(priceDisplayFor(listing())).toEqual(priceDisplayFor(listing(), { surface: "page" }));
  });

  it("no variants on the page also has no prefix", () => {
    const d = priceDisplayFor(listing({ variants: [] }), { surface: "page" });
    expect(d.kind === "amount" && d.prefix).toBeNull();
  });

  it("more than one variant reads from, on the page too", () => {
    const d = priceDisplayFor(listing({ variants: [variant("a"), variant("b")] }), { surface: "page" });
    expect(d.kind === "amount" && d.prefix).toBe("from");
  });

  it("cards always read from", () => {
    const d = priceDisplayFor(listing(), { surface: "card" });
    expect(d.kind === "amount" && d.prefix).toBe("from");
    expect(d.kind === "amount" && d.note).toBe("instant");
  });

  it("the amount is the stored adult price, unchanged", () => {
    const input = listing({ price: { adult: { inr: 4321, aed: 187 }, compareAt: { inr: 9999, aed: 450 } } });
    const d = priceDisplayFor(input, { surface: "card" });
    expect(d.kind === "amount" && d.amount).toEqual({ inr: 4321, aed: 187 });
  });
});

describe("referencePriceFor", () => {
  it("is null for every listing today (no source field, B-8), even with compareAt", () => {
    expect(referencePriceFor(listing())).toBeNull();
    expect(referencePriceFor(listing({ price: { adult: { inr: 3000, aed: 135 }, compareAt: { inr: 6000, aed: 270 } } }))).toBeNull();
  });
});

describe("cardCue", () => {
  const PRICED = { adult: { inr: 3000, aed: 135 } };
  const cueCases: [Pick<Activity, "price" | "fulfilmentMode" | "quoteOnly">, "Book now" | "See details"][] = [
    [{ price: PRICED, fulfilmentMode: "instant", quoteOnly: false }, "Book now"],
    [{ price: PRICED, fulfilmentMode: "instant", quoteOnly: undefined }, "Book now"],
    [{ price: PRICED, fulfilmentMode: "instant", quoteOnly: true }, "See details"],
    [{ price: PRICED, fulfilmentMode: "inquiry", quoteOnly: false }, "See details"],
    [{ price: PRICED, fulfilmentMode: "inquiry", quoteOnly: true }, "See details"],
  ];
  it.each(cueCases)("%o → %s", (a, cue) => {
    expect(cardCue(a)).toBe(cue);
  });

  it("an instant listing with no price to show reads See details, never Book now beside Price on request", () => {
    for (const adult of [ZERO, { inr: 0, aed: 135 }, { inr: 3000, aed: 0 }]) {
      const a = listing({ price: { adult } });
      expect(priceDisplayFor(a, { surface: "card" })).toEqual({ kind: "on_request" });
      expect(cardCue(a)).toBe("See details");
    }
  });
});

describe("bookableOnline: the only gate for a book-online path", () => {
  const truth: [string, Partial<PriceInput>, boolean][] = [
    ["priced instant", {}, true],
    ["zero-price instant", { price: { adult: ZERO } }, false],
    ["instant priced in INR only", { price: { adult: { inr: 3000, aed: 0 } } }, false],
    ["priced quote-only instant", { quoteOnly: true }, false],
    ["priced inquiry", { fulfilmentMode: "inquiry" }, false],
    ["zero-price inquiry", { fulfilmentMode: "inquiry", price: { adult: ZERO } }, false],
  ];
  it.each(truth)("%s → %s", (_label, over, expected) => {
    expect(bookableOnline(listing(over))).toBe(expected);
  });

  it("agrees with priceDisplayFor: a bookable listing always has an amount to show", () => {
    for (const [, over] of truth) {
      const a = listing(over);
      if (bookableOnline(a)) expect(priceDisplayFor(a).kind).toBe("amount");
    }
  });
});

describe("isInstantConfirmation: true only when both fields say so", () => {
  const truth: [FulfilmentMode, ConfirmationType, boolean][] = [
    ["instant", "instant", true],
    ["instant", "manual", false],
    ["inquiry", "instant", false],
    ["inquiry", "manual", false],
  ];
  it.each(truth)("fulfilmentMode %s, confirmation %s → %s", (fulfilmentMode, confirmation, expected) => {
    expect(isInstantConfirmation({ fulfilmentMode, confirmation })).toBe(expected);
  });
});

describe("lowestAdultPrice: the From line over a list", () => {
  it("takes each currency's own minimum over listings that show a per-adult amount", () => {
    const list = [
      listing({ price: { adult: { inr: 3000, aed: 140 } } }),
      listing({ fulfilmentMode: "inquiry", price: { adult: { inr: 3100, aed: 130 } } }),
    ];
    expect(lowestAdultPrice(list)).toEqual({ inr: 3000, aed: 130 });
  });

  it("leaves out zero prices, quote-only (per booking) and on-request listings", () => {
    const list = [
      listing({ price: { adult: ZERO } }),
      listing({ quoteOnly: true, price: { adult: { inr: 500, aed: 20 } } }),
      listing({ price: { adult: { inr: 0, aed: 10 } } }),
      listing({ price: { adult: { inr: 4000, aed: 180 } } }),
    ];
    expect(lowestAdultPrice(list)).toEqual({ inr: 4000, aed: 180 });
  });

  it("is null when nothing shows a per-adult amount", () => {
    expect(lowestAdultPrice([])).toBeNull();
    expect(lowestAdultPrice([listing({ price: { adult: ZERO } }), listing({ quoteOnly: true })])).toBeNull();
  });
});
