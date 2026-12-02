import { computeBreakdown, pageUnitPrice, variantById, type PricedActivity } from "../pricing";
import type { AddOn, Money, PaxCount } from "../types";
import { paxTotal } from "../utils";
import { referencePriceFor } from "./price-display";

/**
 * Display labels for option and extra prices on the booking widget
 * (frontend review 140, build plan 11 §1.4, package B3-0).
 *
 * Presentation only. Every amount comes from the existing functions in
 * `lib/pricing.ts` (`pageUnitPrice`, `computeBreakdown`), which stays the
 * only place a price is computed; nothing here changes a number sent to the
 * server, and `lib/pricing.ts` is not edited.
 */

export interface OptionPriceLabel {
  /** The option's own price, never a difference from another option. */
  amount: Money;
  /** "per adult", or "for your 2 guests" on a private option. */
  unit: string;
  /** True on a private option: `amount` is what the breakdown charges the current party. */
  party: boolean;
}

function positive(m: Money): boolean {
  return m.inr > 0 && m.aed > 0;
}

/**
 * What an option card shows as its price. Null means no price to show
 * (on request, quote only, or an unknown option): the card prints none.
 *
 * - A shared option: its own adult price (`pageUnitPrice`, the figure the
 *   breakdown charges each adult on it), "per adult". A negative `delta`
 *   simply gives a lower own price; no "+" or "-" difference is ever shown.
 * - A private option: the total the existing breakdown charges for the
 *   guests chosen now (`computeBreakdown(...).total`, extras left out),
 *   "for your N guests". With no guests chosen it falls back to the adult
 *   price per adult.
 */
export function optionPriceLabel(
  activity: PricedActivity,
  variantId: string | undefined,
  pax: PaxCount,
): OptionPriceLabel | null {
  // A listing on request or quoted per booking shows no per-option figure (priceDisplayFor, FR-1).
  if (activity.quoteOnly || !positive(activity.price.adult)) return null;
  const variant = variantById(activity, variantId);
  if (!variant) return null;
  const adult = pageUnitPrice(activity, variant, "adult");
  if (!positive(adult)) return null;
  const guests = paxTotal(pax);
  if (variant.isPrivate && guests > 0) {
    // Extras are left out, so the option's own price shows.
    const total = computeBreakdown(activity, pax, variant.id, []).total;
    if (positive(total)) return { amount: total, unit: `for your ${guests} guest${guests === 1 ? "" : "s"}`, party: true };
  }
  return { amount: adult, unit: "per adult", party: false };
}

/**
 * The unit printed after an extra's price: "per guest" when the breakdown
 * charges it for each billable guest (`perPerson`), else "per booking".
 * Wording from the preview's extras (C6).
 */
export function extraUnitLabel(addOn: Pick<AddOn, "perPerson">): "per guest" | "per booking" {
  return addOn.perPerson ? "per guest" : "per booking";
}

/** An extra with no charge: the card says "No extra charge" instead of a price and unit (breakdown wording). */
export function isFreeExtra(addOn: Pick<AddOn, "price">): boolean {
  return addOn.price.inr === 0 && addOn.price.aed === 0;
}

export const FREE_EXTRA_TEXT = "No extra charge";

/**
 * The caption under a sourced reference price, or null. `referencePriceFor`
 * returns null for every listing until a source field exists (B-8, D-4), so
 * this is null everywhere today and no struck price or saving is printed.
 */
export function referencePriceCaption(activity: Pick<PricedActivity, "price">): string | null {
  return referencePriceFor(activity)?.caption ?? null;
}
