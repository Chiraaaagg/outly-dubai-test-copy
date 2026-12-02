import type { Activity, Dietary, Suitability } from "../types";

/**
 * Resolve a curated list before rendering it (frontend review 140, FR-3;
 * build plan 07 §1.4).
 *
 * - The order of `slugs` is kept; slugs not in the catalogue are skipped.
 * - Fewer than `min` curated hits → `fallback` (a tag, category or keyword
 *   rule that means the same thing); still fewer than `min` → `none`.
 * - A section renders only when `source !== "none"`; counts on screen are
 *   `items.length`. "hand-picked" and "ordered deliberately" are allowed only
 *   when `source === "curated"`.
 *
 * `min` is treated as at least 1, so a resolved section is never empty.
 * `limit` caps the returned items after the `min` check.
 */
export function resolveCurated<T extends { slug: string }>(opts: {
  slugs: readonly string[];
  catalogue: readonly T[];
  min: number;
  limit?: number;
  fallback?: (catalogue: readonly T[]) => T[];
}): { items: T[]; source: "curated" | "rule" | "none" } {
  const min = Math.max(1, opts.min);
  const cap = (items: T[]) => (opts.limit !== undefined && opts.limit >= 0 ? items.slice(0, opts.limit) : items);

  const bySlug = new Map<string, T>();
  for (const item of opts.catalogue) if (!bySlug.has(item.slug)) bySlug.set(item.slug, item);

  const curated = unique(opts.slugs.map((s) => bySlug.get(s)).filter((x): x is T => x !== undefined));
  if (curated.length >= min) return { items: cap(curated), source: "curated" };

  if (opts.fallback) {
    const ruled = unique(opts.fallback(opts.catalogue));
    if (ruled.length >= min) return { items: cap(ruled), source: "rule" };
  }
  return { items: [], source: "none" };
}

function unique<T extends { slug: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    if (seen.has(i.slug)) return false;
    seen.add(i.slug);
    return true;
  });
}

/* ---------------------------------------------------------------------------
 * Fallback rules (FR-3): a tag, category or keyword that means the same thing
 * as a curated list. Shared so the home tiles, the collection pages, the
 * attraction pages and the landing pages apply the same rule to the same list.
 * ------------------------------------------------------------------------ */

export type CuratedRule = (list: readonly Activity[]) => Activity[];

/** Listings suitable for the given traveller tag. */
export const bySuitability =
  (tag: Suitability): CuratedRule =>
  (list) =>
    list.filter((a) => a.suitability.includes(tag));

/** Listings whose primary category is `slug`. */
export const byCategory =
  (slug: string): CuratedRule =>
  (list) =>
    list.filter((a) => a.categorySlug === slug);

/** Listings tagged with any of the given dietary options. */
export const byDietary =
  (...tags: Dietary[]): CuratedRule =>
  (list) =>
    list.filter((a) => tags.some((t) => a.dietary.includes(t)));

/** Listings whose title contains `text`, case-insensitive. */
export const titleIncludes =
  (text: string): CuratedRule =>
  (list) => {
    const needle = text.toLowerCase();
    return list.filter((a) => a.title.toLowerCase().includes(needle));
  };

/**
 * The rule for each editorial collection that has one. Collections without a
 * clear rule have none: they show the empty state instead of a stand-in list.
 */
export const COLLECTION_FALLBACK: Readonly<Record<string, CuratedRule>> = {
  "dubai-with-kids": bySuitability("kids"),
  "dubai-honeymoon": bySuitability("couples"),
  "senior-friendly": bySuitability("seniors"),
  "jain-veg-friendly": byDietary("jain", "veg"),
  "luxury-dubai": byCategory("luxury-experiences"),
};
