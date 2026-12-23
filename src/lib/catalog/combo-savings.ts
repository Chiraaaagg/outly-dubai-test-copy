import type { Activity, Combo, Money } from "../types";

/**
 * A combo's saving, computed from today's part prices (frontend review 140,
 * FR-2; owner change 3; build plan 07 §1.3).
 *
 * The hand-typed comparison figure on the combo record is never read here
 * and never displayed again: `separate` is the sum of the live parts' adult
 * prices. Presentation only; the bundle price sent to the server is not
 * touched.
 */
export type ComboResolution =
  | { state: "incomplete" } // a component is missing or has no price
  | { state: "no_saving"; separate: Money } // all parts resolve, sum is not above the bundle
  | { state: "saving"; separate: Money; saving: Money }; // computed from today's part prices

function positive(m: Money | undefined): m is Money {
  return !!m && m.inr > 0 && m.aed > 0;
}

/**
 * `incomplete` when the combo lists no parts, a part is not in `included`, a
 * part has no adult price, or the bundle itself has no price (a saving
 * against a zero bundle would be the whole price). A saving is returned only
 * when it is positive in both INR and AED.
 */
export function comboSavings(
  combo: Pick<Combo, "includedSlugs" | "bundlePrice">,
  included: Pick<Activity, "slug" | "price">[],
): ComboResolution {
  if (!combo.includedSlugs.length || !positive(combo.bundlePrice)) return { state: "incomplete" };
  const bySlug = new Map(included.map((a) => [a.slug, a]));
  const separate: Money = { inr: 0, aed: 0 };
  for (const slug of combo.includedSlugs) {
    const adult = bySlug.get(slug)?.price?.adult;
    if (!positive(adult)) return { state: "incomplete" };
    separate.inr += adult.inr;
    separate.aed += adult.aed;
  }
  const saving: Money = { inr: separate.inr - combo.bundlePrice.inr, aed: separate.aed - combo.bundlePrice.aed };
  if (saving.inr > 0 && saving.aed > 0) return { state: "saving", separate, saving };
  return { state: "no_saving", separate };
}

/**
 * How many of the combo's parts resolve in `included`: the count a card may
 * print next to a resolution from `comboSavings` (never `includedSlugs.length`,
 * which counts slugs that may no longer exist). Distinct slugs only.
 */
export function resolvedPartCount(combo: Pick<Combo, "includedSlugs">, included: Pick<Activity, "slug">[]): number {
  const live = new Set(included.map((a) => a.slug));
  return new Set(combo.includedSlugs.filter((slug) => live.has(slug))).size;
}
