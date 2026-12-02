import { activities as fixtureActivities } from "./data/activities";
import { priceDisplayFor } from "./catalog/price-display";
import { amountIn, formatIn, isDisplayCurrency, type DisplayCurrency } from "./currency";
import type { PublicActivity } from "./catalog/public-activity";
import type { Activity, Money, SearchFilters, SearchResult, SortKey } from "./types";

/**
 * Search, filtering and ranking.
 *
 * "Recommended" is business-weighted, not pure relevance (PRD §5.3). Pure
 * relevance surfaces Tier A attraction tickets and destroys the take rate.
 * These weights are the thing an admin edits without a deploy (AC-SRCH-05);
 * they live in one object so that swap is a config read, not a refactor.
 */
export const RANKING_WEIGHTS = {
  relevance: 0.4,
  conversion: 0.2,
  margin: 0.25,
  supplierReliability: 0.15,
  /** Margin score by tier — the take-rate ladder expressed as ranking bias. */
  tierScore: { A: 0.15, B: 0.85, C: 1, D: 0.9, E: 0.7 } as Record<string, number>,
};

const DURATION_BUCKETS: Record<"short" | "half" | "full" | "any", (m: number) => boolean> = {
  short: (m) => m <= 120,
  half: (m) => m > 120 && m <= 300,
  full: (m) => m > 300,
  any: () => true,
};

export type SuggestSource = Pick<Activity, "slug" | "title" | "subtitle" | "location" | "categorySlug" | "collectionSlugs"> & { price: { adult: Activity["price"]["adult"] }; seo: { keywords: string[] } };

function textScore(a: SuggestSource, q?: string): number {
  if (!q) return 0.5;
  const needle = q.trim().toLowerCase();
  if (!needle) return 0.5;
  const haystacks: [string, number][] = [
    [a.title.toLowerCase(), 1],
    [a.subtitle.toLowerCase(), 0.6],
    [a.categorySlug, 0.5],
    [a.location.toLowerCase(), 0.4],
    [a.seo.keywords.join(" "), 0.5],
    [a.collectionSlugs.join(" "), 0.3],
  ];
  let best = 0;
  for (const [hay, weight] of haystacks) {
    if (hay.includes(needle)) best = Math.max(best, weight);
    else {
      const words = needle.split(/\s+/).filter(Boolean);
      const hits = words.filter((w) => w.length > 2 && hay.includes(w)).length;
      if (hits) best = Math.max(best, (hits / words.length) * weight * 0.8);
    }
  }
  return best;
}

/**
 * Price steps of the filter panel, per display currency (frontend review
 * 140, FR-24; build plan 07 and 10, B2-3). The visitor picks a step in the
 * currency they see; the URL carries `maxPrice` and `priceCcy`, and
 * `matches()` compares in that currency, so an AED step filters on the AED
 * price and is never a rupee figure in disguise.
 */
export const PRICE_STEPS: Record<DisplayCurrency, readonly number[]> = {
  INR: [3000, 6000, 10000],
  AED: [150, 300, 500],
  USD: [40, 80, 140],
};

/** `priceCcy` from the URL. Absent or unknown means INR, so links made before it existed keep working. */
export function parsePriceCcy(raw: string | null | undefined): DisplayCurrency | undefined {
  return isDisplayCurrency(raw) ? raw : undefined;
}

/** The currency `maxPrice` and `minPrice` are in. */
export const priceCcyOf = (f: Pick<SearchFilters, "priceCcy">): DisplayCurrency => f.priceCcy ?? "INR";

/**
 * What filtering and sorting may be given: the full server document, or the
 * public one the browser gets from /api/catalog, which has no `supplier`
 * block (security audit M3b). Only the "Recommended" score reads it.
 */
type RankableActivity = PublicActivity & { supplier?: Activity["supplier"] };

/**
 * Reliability used when the supplier block is absent (a PublicActivity).
 * The midpoint of the 0–100 score: it is the same for every such listing, so
 * it never reorders them. The server snapshot always carries the block, so
 * server-side ranking is unchanged.
 */
const NEUTRAL_SUPPLIER_RELIABILITY = 50;

export function matches(a: PublicActivity, f: SearchFilters): boolean {
  if (f.q && textScore(a, f.q) === 0) return false;
  if (f.category && a.categorySlug !== f.category && !a.secondaryCategorySlugs.includes(f.category))
    return false;
  if (f.minPrice != null && amountIn(a.price.adult, priceCcyOf(f)) < f.minPrice) return false;
  if (f.maxPrice != null && amountIn(a.price.adult, priceCcyOf(f)) > f.maxPrice) return false;
  if (f.dietary?.length && !f.dietary.every((d) => a.dietary.includes(d))) return false;
  if (f.suitability?.length && !f.suitability.every((s) => a.suitability.includes(s))) return false;
  if (f.privateOnly && !a.isPrivate && !a.variants.some((v) => v.isPrivate)) return false;
  if (f.pickup && !a.pickupIncluded) return false;
  // "Instant" means instant *fulfilment*, not the supplier's confirmation type.
  if (f.instant && a.fulfilmentMode !== "instant") return false;
  if (f.freeCancellation && a.freeCancellationHours <= 0) return false;
  if (f.duration && f.duration !== "any" && !DURATION_BUCKETS[f.duration](a.durationMinutes))
    return false;

  // No date excludes anything (PRD-6): search has no real availability to
  // assert, and "unknown" is not "unavailable" — a short-notice traveller is
  // still a lead (pivot §3.7: no invented scarcity). The quote checks the
  // real answer for instant items.
  //
  // Rating excludes nothing either (frontend review 140, FR-4): live listings
  // carry no rating, so an old `?rating=` link would empty the results with
  // no filter on screen to remove.
  return true;
}

function recommendedScore(a: RankableActivity, f: SearchFilters): number {
  const w = RANKING_WEIGHTS;
  const relevance = textScore(a, f.q);
  // Proxy for conversion rate until we have real data; review volume + rating.
  const conversion = Math.min(1, (a.rating / 5) * 0.6 + Math.min(a.bookedThisMonth / 1200, 1) * 0.4);
  const margin = w.tierScore[a.tier] ?? 0.5;
  const reliability = (a.supplier?.reliability ?? NEUTRAL_SUPPLIER_RELIABILITY) / 100;
  return (
    relevance * w.relevance +
    conversion * w.conversion +
    margin * w.margin +
    reliability * w.supplierReliability
  );
}

/** 1 for a listing that shows "Price on request" (no adult price), else 0. */
const onRequest = (a: PublicActivity): number => (priceDisplayFor(a).kind === "on_request" ? 1 : 0);

/**
 * Listings with no price ("Price on request") sort after priced ones under
 * "Recommended" and both price orders, so a zero is never shown first as the
 * cheapest or best match (frontend review 140, FR-1). Array sort is stable,
 * so the order within each group is unchanged.
 *
 * "rating" and "popularity" sort as "Recommended": live listings carry no
 * ratings or booking counts, and the sort menu no longer offers them (FR-4).
 */
export function sortActivities<T extends RankableActivity>(list: T[], sort: SortKey, f: SearchFilters): T[] {
  const copy = [...list];
  switch (sort) {
    case "price_asc":
      return copy.sort((a, b) => onRequest(a) - onRequest(b) || a.price.adult.inr - b.price.adult.inr);
    case "price_desc":
      return copy.sort((a, b) => onRequest(a) - onRequest(b) || b.price.adult.inr - a.price.adult.inr);
    case "duration":
      return copy.sort((a, b) => a.durationMinutes - b.durationMinutes);
    default: {
      const score = new Map(copy.map((a) => [a, recommendedScore(a, f)]));
      return copy.sort((a, b) => onRequest(a) - onRequest(b) || score.get(b)! - score.get(a)!);
    }
  }
}

/**
 * AC-SRCH-01: never render an empty state from over-constrained filters.
 * We relax one constraint at a time, most-restrictive first, and name the one
 * we dropped so the customer understands what changed.
 */
const RELAXATION_ORDER: {
  key: keyof SearchFilters;
  /** One complete sentence naming the constraint we dropped and what is shown. */
  describe: (f: SearchFilters) => string;
}[] = [
  {
    key: "dietary",
    describe: (f) =>
      `No ${f.dietary?.join(" and ")} options match your other filters. We’ve kept the matches for your other filters. Check the food notes on each card or ask us about kitchen arrangements.`,
  },
  {
    key: "suitability",
    describe: () =>
      "No experience matches every suitability filter. Check each card for the features it offers.",
  },
  {
    key: "privateOnly",
    describe: () => "No private-only options here. Showing shared experiences, several of which have a private upgrade.",
  },
  { key: "pickup", describe: () => "None of these results includes hotel pickup. Check each listing for where to meet and ask about transfers if you need one." },
  { key: "duration", describe: () => "Nothing in that duration. Showing everything else that matches." },
  {
    key: "maxPrice",
    describe: (f) =>
      `Nothing under ${formatIn(f.maxPrice ?? 0, priceCcyOf(f))} matches. Showing the next cheapest options.`,
  },
  { key: "instant", describe: () => "No instant-confirmation options. Showing experiences the operator confirms." },
  { key: "freeCancellation", describe: () => "None of these results offers free cancellation. Check each listing for the policy that applies." },
];

function relax(f: SearchFilters, list: Activity[]): { message: string; activities: Activity[] } | undefined {
  for (const step of RELAXATION_ORDER) {
    if (f[step.key] == null) continue;
    const next: SearchFilters = { ...f, [step.key]: undefined };
    const hits = list.filter((a) => matches(a, next));
    if (hits.length) {
      return {
        message: step.describe(f),
        activities: sortActivities(hits, next.sort ?? "recommended", next).slice(0, 8),
      };
    }
  }
  return undefined;
}

export const PAGE_SIZE = 12;

/**
 * `list` is the catalogue to search — server pages pass the DB-backed
 * snapshot (src/lib/catalog/server.ts); client callers default to fixtures.
 */
export function searchActivities(filters: SearchFilters, list: Activity[] = fixtureActivities): SearchResult {
  const hits = list.filter((a) => matches(a, filters));
  const sorted = sortActivities(hits, filters.sort ?? "recommended", filters);
  return {
    activities: sorted,
    total: sorted.length,
    relaxed: sorted.length === 0 ? relax(filters, list) : undefined,
    appliedFilters: filters,
  };
}

/** Search suggestions — the homepage/header autocomplete. */
export interface Suggestion {
  label: string;
  sub: string;
  href: string;
  kind: "activity" | "category" | "collection" | "attraction" | "intent";
  /** The adult price, set only when the listing has one; the search box draws "from" with every currency. */
  price?: Money;
}

/**
 * Suggested searches shown before the visitor types ("Try a search"). Each
 * `sub` only describes where the link goes: no price, no popularity, no
 * promise about what the listing includes (frontend review 140, FR-15).
 */
export const POPULAR_SEARCHES: Suggestion[] = [
  { label: "Desert safari with Jain food", sub: "Desert safari", href: "/activities/evening-desert-safari-veg-jain", kind: "intent" },
  { label: "Burj Khalifa tickets", sub: "Tickets", href: "/lp/burj-khalifa-tickets", kind: "intent" },
  { label: "Dhow cruise dinner", sub: "Cruises", href: "/lp/marina-cruise-dubai", kind: "intent" },
  { label: "Abu Dhabi day trip", sub: "Day tours from Dubai", href: "/abu-dhabi-day-tours-from-dubai", kind: "intent" },
  { label: "Things to do with kids", sub: "Collection", href: "/collections/dubai-with-kids", kind: "intent" },
];

export function suggest(query: string, limit = 7, list: readonly SuggestSource[] = fixtureActivities): Suggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return POPULAR_SEARCHES.slice(0, limit);
  return list
    .map((a) => ({ a, score: textScore(a, q) }))
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
    .map(({ a }): Suggestion => {
      const place = (a.location.split("·")[0] ?? "").trim();
      // "from" only beside a real price, drawn by the search box in the visitor's
      // currency (FR-24); a listing with no adult price says so (FR-1).
      const priced = a.price.adult.inr > 0 && a.price.adult.aed > 0;
      return {
        label: a.title,
        sub: priced ? place : `${place} · Price on request`,
        href: `/activities/${a.slug}`,
        kind: "activity",
        ...(priced ? { price: a.price.adult } : {}),
      };
    });
}

/** Filters that matter to Indian travellers, in the order they matter. */
export const FILTER_GROUPS = [
  { id: "price", label: "Price" },
  { id: "category", label: "Category" },
  { id: "dietary", label: "Food" },
  { id: "suitability", label: "Who's coming" },
  { id: "convenience", label: "Booking convenience" },
  { id: "duration", label: "Duration" },
] as const;
