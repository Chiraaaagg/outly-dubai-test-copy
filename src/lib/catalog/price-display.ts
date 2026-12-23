import type { Activity, Money } from "../types";

/**
 * What a listing's price means, decided in one place (frontend review 140,
 * FR-1, FR-6, FR-10; build plan 07 §1.2).
 *
 * Presentation only: it reads existing fields and returns what to show. It
 * never changes a number that is sent to the server, and `lib/pricing.ts`
 * stays the only place that computes a total.
 */
export type PriceDisplay =
  | { kind: "on_request" }
  | { kind: "amount"; amount: Money; prefix: "from" | null; unit: "per adult" | "per booking"; note: "instant" | "inquiry" | null };

function positive(m: Money | undefined): m is Money {
  return !!m && m.inr > 0 && m.aed > 0;
}

/**
 * - Adult price not above zero in either currency → `on_request`, whatever
 *   `quoteOnly` says, so "0" can never sit beside "from".
 * - `quoteOnly` with a price → "from … per booking", no note.
 * - Inquiry → "from … per adult", note `inquiry`.
 * - Instant → "per adult", note `instant`; prefix "from" on cards and when the
 *   listing has more than one variant, otherwise none.
 *
 * `surface` defaults to `"page"`.
 */
export function priceDisplayFor(
  a: Pick<Activity, "price" | "quoteOnly" | "fulfilmentMode" | "variants">,
  opts?: { surface?: "card" | "page" },
): PriceDisplay {
  const adult = a.price?.adult;
  if (!positive(adult)) return { kind: "on_request" };
  if (a.quoteOnly) return { kind: "amount", amount: adult, prefix: "from", unit: "per booking", note: null };
  if (a.fulfilmentMode !== "instant") return { kind: "amount", amount: adult, prefix: "from", unit: "per adult", note: "inquiry" };
  const surface = opts?.surface ?? "page";
  const many = (a.variants?.length ?? 0) > 1;
  return { kind: "amount", amount: adult, prefix: surface === "card" || many ? "from" : null, unit: "per adult", note: "instant" };
}

/** True only when both fields say so. The only gate for the words "Instant confirmation". */
export function isInstantConfirmation(a: Pick<Activity, "fulfilmentMode" | "confirmation">): boolean {
  return a.fulfilmentMode === "instant" && a.confirmation === "instant";
}

/**
 * No source field exists yet (B-8), so this returns null for every listing
 * today. `price.compareAt` is not a source: it has no name or date behind it
 * (D-4).
 */
export function referencePriceFor(_a: Pick<Activity, "price">): { amount: Money; caption: string } | null {
  return null;
}

/**
 * True when the listing may show a book-online path ("Book now", the card
 * payment line): an instant listing that is not quote-only and has a price to
 * show. A zero price reads "Price on request" (`priceDisplayFor`), and "Book
 * now" must never sit beside it, so such a listing shows the ask-us path
 * instead (FR-1). Display only: `ctaFor().route` and the cart are unchanged.
 */
export function bookableOnline(a: Pick<Activity, "price" | "fulfilmentMode" | "quoteOnly">): boolean {
  return a.fulfilmentMode === "instant" && !a.quoteOnly && positive(a.price?.adult);
}

/**
 * Card pill text (owner change 2). Same values as `ctaFor().cardAction`,
 * except that a listing with no price to show reads "See details" (FR-1).
 */
export function cardCue(a: Pick<Activity, "price" | "fulfilmentMode" | "quoteOnly">): "Book now" | "See details" {
  return bookableOnline(a) ? "Book now" : "See details";
}

/**
 * The lowest per-adult price among listings that show one, for a "From …"
 * line over a whole list (the landing sticky bar). Each currency takes its own
 * minimum, so "from" is true in INR and in AED. Listings priced per booking or
 * on request are left out. Null when no listing shows a per-adult amount.
 */
export function lowestAdultPrice(list: readonly Pick<Activity, "price" | "quoteOnly" | "fulfilmentMode" | "variants">[]): Money | null {
  let low: Money | null = null;
  for (const a of list) {
    const d = priceDisplayFor(a, { surface: "card" });
    if (d.kind !== "amount" || d.unit !== "per adult") continue;
    low = low ? { inr: Math.min(low.inr, d.amount.inr), aed: Math.min(low.aed, d.amount.aed) } : { inr: d.amount.inr, aed: d.amount.aed };
  }
  return low;
}
