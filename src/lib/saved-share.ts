/**
 * The shareable saved list (frontend review 140, Batch 7, package B7-3;
 * preview spec P23; owner decision D-14: the saved list is public and
 * shareable).
 *
 * The saved list lives in this browser only (localStorage, no server copy;
 * backend item B-20). A shared link therefore carries the list itself: the
 * listing slugs and nothing else (`/saved?items=a,b`). No name, no contact
 * detail, no prices. The link is read back as untrusted input: only
 * slug-shaped values are kept, duplicates dropped, the count capped, and the
 * page shows a listing only when the live catalogue has it.
 *
 * Pure: no window, no storage, no catalogue fetch. Callers pass what they read.
 */

/** The query parameter that carries the shared slugs. */
export const SHARED_ITEMS_PARAM = "items";

/** The most listings a shared link carries, and the most a shared link opens. */
export const SHARED_LIST_MAX = 24;

/** A catalogue slug: lowercase letters and digits in hyphen-joined words. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX_LENGTH = 120;

export function isListingSlug(value: string): boolean {
  return value.length > 0 && value.length <= SLUG_MAX_LENGTH && SLUG.test(value);
}

/** Slug-shaped, unique, in first-seen order, at most `SHARED_LIST_MAX`. */
export function cleanSlugs(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const slug = raw.trim();
    if (!isListingSlug(slug) || out.includes(slug)) continue;
    out.push(slug);
    if (out.length === SHARED_LIST_MAX) break;
  }
  return out;
}

/**
 * The path a shared list opens: `/saved?items=a,b`. Slugs need no escaping
 * (their alphabet is URL-safe), so the comma stays readable in the link.
 * An empty list is plain `/saved`.
 */
export function sharedListHref(slugs: readonly string[]): string {
  const clean = cleanSlugs(slugs);
  return clean.length ? `/saved?${SHARED_ITEMS_PARAM}=${clean.join(",")}` : "/saved";
}

/** The absolute link to share, on the origin the visitor is on. */
export function sharedListUrl(origin: string, slugs: readonly string[]): string {
  return `${origin.replace(/\/+$/, "")}${sharedListHref(slugs)}`;
}

/** Reads the `items` value of a shared link. Anything that is not a slug is ignored. */
export function parseSharedItems(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return cleanSlugs(raw.slice(0, SHARED_LIST_MAX * (SLUG_MAX_LENGTH + 1)).split(","));
}

/** The shared slugs the catalogue has, as the catalogue's records, in the link's order. */
export function resolveSharedList<T extends { slug: string }>(slugs: readonly string[], activities: readonly T[]): T[] {
  const bySlug = new Map(activities.map((a) => [a.slug, a] as const));
  return slugs.map((s) => bySlug.get(s)).filter((a): a is T => Boolean(a));
}

/**
 * Which listings of a shared list are not yet saved on this device, in the
 * link's order. Empty means the visitor already has every one (for example
 * the person who shared it): the page then shows their own list.
 */
export function notYetSaved(shared: readonly string[], saved: readonly string[]): string[] {
  return shared.filter((slug) => !saved.includes(slug));
}
