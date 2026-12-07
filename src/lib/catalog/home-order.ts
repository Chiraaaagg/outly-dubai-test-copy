import type { Activity, Tier } from "../types";
import { bookableOnline, priceDisplayFor } from "./price-display";

/**
 * Home rail order (frontend review 140, FR-23; build plan 11, B5-0; preview
 * spec P01 section 3).
 *
 * There is no popularity or featured field that means anything yet (B-9:
 * `bookedThisMonth` and `rating` are zero), so the order is a stated rule
 * over fields that exist:
 *
 *  1. bookable online first (`bookableOnline`), then other priced listings,
 *     then price on request;
 *  2. within each group, cheapest per-adult price first;
 *  3. ties keep the catalogue order (stable);
 *  4. one card per attraction: a second listing for the same
 *     `attractionSlug` is dropped;
 *  5. at most `HOME_RAIL_MAX`.
 *
 * Presentation only: it reads fields and returns an order. It never changes a
 * price, a route or what is sent to the server.
 */
export const HOME_RAIL_MAX = 8;

type OrderInput = Pick<Activity, "slug" | "price" | "quoteOnly" | "fulfilmentMode" | "variants" | "attractionSlug">;

/** 0 = books online, 1 = priced but checked first, 2 = price on request. */
export function bookableRank(a: Pick<Activity, "price" | "quoteOnly" | "fulfilmentMode" | "variants">): 0 | 1 | 2 {
  if (priceDisplayFor(a, { surface: "card" }).kind === "on_request") return 2;
  return bookableOnline(a) ? 0 : 1;
}

export function homeRailOrder<T extends OrderInput>(list: readonly T[], max: number = HOME_RAIL_MAX): T[] {
  const sorted = list
    .map((a, i) => ({ a, i }))
    .sort((x, y) => bookableRank(x.a) - bookableRank(y.a) || adultInr(x.a) - adultInr(y.a) || x.i - y.i)
    .map(({ a }) => a);

  const seenAttractions = new Set<string>();
  const seenSlugs = new Set<string>();
  const out: T[] = [];
  for (const a of sorted) {
    if (out.length >= Math.max(0, max)) break;
    if (seenSlugs.has(a.slug)) continue;
    if (a.attractionSlug) {
      if (seenAttractions.has(a.attractionSlug)) continue;
      seenAttractions.add(a.attractionSlug);
    }
    seenSlugs.add(a.slug);
    out.push(a);
  }
  return out;
}

/**
 * Languages a guided tour may be run in that most OUTLYY visitors do not book
 * (P01: "no other-language guide tours" on the home rail). English and Hindi
 * are not in the list.
 */
const OTHER_GUIDE_LANGUAGES = [
  "Arabic", "Chinese", "Czech", "Dutch", "Farsi", "French", "German", "Greek", "Hebrew", "Hungarian", "Italian",
  "Japanese", "Kazakh", "Korean", "Mandarin", "Persian", "Polish", "Portuguese", "Romanian", "Russian", "Spanish",
  "Turkish", "Ukrainian",
];
const LANG = OTHER_GUIDE_LANGUAGES.join("|");
const OTHER_LANGUAGE_TOUR = new RegExp(`\\b(?:${LANG})[- ](?:speaking|language|guided?)\\b|\\b(?:guide|tour) in (?:${LANG})\\b`, "i");

/** True when the title says the tour is run in a language other than English or Hindi. */
export function isOtherLanguageGuideTour(a: Pick<Activity, "title">): boolean {
  return OTHER_LANGUAGE_TOUR.test(a.title);
}

/**
 * "Good places to start" on home: Tier B and C only (AC-HP-05: Tier A tickets
 * never sit in a hero rail), no other-language guide tours, then
 * `homeRailOrder`.
 */
export function goodPlacesToStart<T extends OrderInput & Pick<Activity, "tier" | "title">>(
  list: readonly T[],
  max: number = HOME_RAIL_MAX,
): T[] {
  const tiers: readonly Tier[] = ["B", "C"];
  return homeRailOrder(
    list.filter((a) => tiers.includes(a.tier) && !isOtherLanguageGuideTour(a)),
    max,
  );
}

function adultInr(a: Pick<Activity, "price">): number {
  const inr = a.price?.adult?.inr;
  return typeof inr === "number" && inr > 0 ? inr : Number.POSITIVE_INFINITY;
}
