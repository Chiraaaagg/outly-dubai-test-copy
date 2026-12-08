import type { CardActivity } from "./card";
import { cardCue, priceDisplayFor, type PriceDisplay } from "./price-display";
import { formatDuration } from "../utils";

/**
 * What a listing card shows, decided in one place (frontend review 140,
 * FR-6, FR-10, FR-21; build plan 07 §B2-1, plan 10 §3.1; owner change 2).
 *
 * Pure presentation: it reads existing fields and returns text. It never
 * changes a number that is sent to the server.
 *
 * - badge: at most one, and never a negative one. "Free cancellation" when
 *   `freeCancellationHours > 0`, else "Private" when `isPrivate`, else none.
 *   "Non-refundable" is a fact for the product page, not a photo badge.
 * - meta: one line, items joined by " · ", unknown items omitted: duration
 *   (left out when the listing has none), "Hotel pickup". The preview's third
 *   item, one variant fact (guide language or departure city), has no field on
 *   the listing yet, so nothing is shown for it.
 * - price: `priceDisplayFor(a, { surface: "card" })`.
 * - cue: `cardCue(a)` ("Book now" only for a listing that books online).
 */
export type CardBadge = "Free cancellation" | "Private";

export interface CardModel {
  badge: CardBadge | null;
  meta: string;
  price: PriceDisplay;
  cue: "Book now" | "See details";
}

export type CardModelInput = Pick<
  CardActivity,
  "freeCancellationHours" | "isPrivate" | "durationMinutes" | "pickupIncluded" | "price" | "quoteOnly" | "fulfilmentMode" | "variants"
>;

export function cardBadge(a: Pick<CardActivity, "freeCancellationHours" | "isPrivate">): CardBadge | null {
  if ((a.freeCancellationHours ?? 0) > 0) return "Free cancellation";
  if (a.isPrivate) return "Private";
  return null;
}

export function cardMeta(a: Pick<CardActivity, "durationMinutes" | "pickupIncluded">): string {
  const parts: string[] = [];
  if ((a.durationMinutes ?? 0) > 0) parts.push(formatDuration(a.durationMinutes));
  if (a.pickupIncluded) parts.push("Hotel pickup");
  return parts.join(" · ");
}

export function cardModel(a: CardModelInput): CardModel {
  return {
    badge: cardBadge(a),
    meta: cardMeta(a),
    price: priceDisplayFor(a, { surface: "card" }),
    cue: cardCue(a),
  };
}
