import type { Activity } from "../types";
import { formatDuration } from "../utils";
import { bookableOnline, isInstantConfirmation } from "./price-display";

/**
 * The product page's facts row (frontend review 140, preview C5; build plan
 * 11 §1.4, package B3-0). At most four facts, in this order, each read from a
 * field; a fact with no field behind it is left out, never guessed.
 *
 *  - confirmation: "Instant confirmation" only where `isInstantConfirmation`
 *    says so (owner change 1) and the listing books online; an instant
 *    listing confirmed by the operator reads "Pay online, confirmed by the
 *    operator"; an inquiry listing reads "We confirm before you pay". An
 *    instant listing that cannot book online (no price to show, quote only)
 *    states no confirmation fact: its page offers the ask-us path (FR-1).
 *  - cancellation: open-dated tickets are non-refundable once issued,
 *    whatever the authored hours say (review 86 B5-03); else the free
 *    window in hours; else "Non-refundable". Plain text like every other
 *    fact: never a badge or pill.
 *  - pickup: "Hotel pickup" when the listing includes it, else "Meet at the
 *    venue" (the meeting point text is printed in its own section).
 *  - duration: `formatDuration`, only when the field holds minutes.
 *
 * Presentation only: no number sent to the server is read or changed here.
 */
export type ListingFactKey = "confirmation" | "cancellation" | "pickup" | "duration";

export interface ListingFact {
  key: ListingFactKey;
  text: string;
}

export type ListingFactsInput = Pick<
  Activity,
  "fulfilmentMode" | "confirmation" | "price" | "quoteOnly" | "freeCancellationHours" | "openDatedTicket" | "pickupIncluded" | "durationMinutes"
>;

export const FACT_TEXT = {
  instant: "Instant confirmation",
  operatorConfirms: "Pay online, confirmed by the operator",
  confirmFirst: "We confirm before you pay",
  nonRefundable: "Non-refundable",
  openDated: "Open-dated ticket, non-refundable once issued",
  pickup: "Hotel pickup",
  meet: "Meet at the venue",
} as const;

/** "Free cancellation until 24h before" for a window of `hours` (> 0). */
export function freeCancellationFact(hours: number): string {
  return `Free cancellation until ${hours}h before`;
}

function confirmationFact(a: ListingFactsInput): string | null {
  if (a.fulfilmentMode !== "instant") return FACT_TEXT.confirmFirst;
  if (!bookableOnline(a)) return null;
  return isInstantConfirmation(a) ? FACT_TEXT.instant : FACT_TEXT.operatorConfirms;
}

function cancellationFact(a: ListingFactsInput): string {
  if (a.openDatedTicket === true) return FACT_TEXT.openDated;
  const hours = a.freeCancellationHours;
  return Number.isFinite(hours) && hours > 0 ? freeCancellationFact(hours) : FACT_TEXT.nonRefundable;
}

export function listingFacts(a: ListingFactsInput): ListingFact[] {
  const facts: ListingFact[] = [];
  const confirmation = confirmationFact(a);
  if (confirmation) facts.push({ key: "confirmation", text: confirmation });
  facts.push({ key: "cancellation", text: cancellationFact(a) });
  facts.push({ key: "pickup", text: a.pickupIncluded ? FACT_TEXT.pickup : FACT_TEXT.meet });
  if (Number.isFinite(a.durationMinutes) && a.durationMinutes > 0) facts.push({ key: "duration", text: formatDuration(a.durationMinutes) });
  return facts.slice(0, 4);
}
