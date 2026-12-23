import type { FulfilmentMode } from "./types";

/**
 * CTA copy by fulfilment mode (pivot plan §4).
 *
 * One conditional, one place. The secondary CTA ("Ask on WhatsApp") is
 * identical in both modes so instant and inquiry SKUs render side by side in
 * the same result set without looking inconsistent (§4.4).
 *
 *  "Request availability & price" names the next step and is literally
 *  accurate: the visitor sends a request and the team checks availability and
 *  price with the operator before anything is paid. The confirm-first story
 *  only works if the CTA tells the truth (§4.3).
 *
 *  `cardAction` uses the same two values as `cardCue` in
 *  `lib/catalog/price-display` (owner change 2): "Book now" for listings
 *  that book online, "See details" for the rest.
 */
export function ctaFor(mode: FulfilmentMode, opts: { quoteOnly?: boolean } = {}) {
  if (opts.quoteOnly) {
    return {
      primary: "Request a quote",
      primaryShort: "Get a quote",
      route: "/concierge",
      microcopy: "Free to request",
      cardAction: "See details",
    };
  }
  if (mode === "instant") {
    return {
      primary: "Book now",
      primaryShort: "Book now",
      route: "/checkout",
      // The voucher email is the one delivery that exists; it takes minutes, not seconds (CO-11, audit §4.2).
      // "Instant confirmation" is not said here: callers show it only where
      // isInstantConfirmation() holds (frontend review 140, FR-10).
      microcopy: "Your voucher comes by email.",
      cardAction: "Book now",
    };
  }
  return {
    primary: "Request availability & price",
    primaryShort: "Request availability",
    route: "/inquiry",
    microcopy: "Free to enquire",
    cardAction: "See details",
  };
}

export const RESPONSE_PROMISE = "Reply from our team on WhatsApp";
export const RESPONSE_PROMISE_SHORT = "Reply on WhatsApp";
