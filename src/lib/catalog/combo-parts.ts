import type { Activity, Combo } from "@/lib/types";

/**
 * Titles of a combo's parts that resolved to live listings, in the combo's
 * own order, each once (frontend review 140, plan 10 B2-6). Feeds the combo
 * card's "Includes: …" line, so the card names only what the page could
 * resolve; a part that is missing today is left out, never guessed.
 * Pure: reads existing fields, changes nothing that is sent to the server.
 */
export function resolvedPartTitles(
  combo: Pick<Combo, "includedSlugs">,
  included: readonly Pick<Activity, "slug" | "title">[],
): string[] {
  const bySlug = new Map(included.map((a) => [a.slug, a.title] as const));
  const titles: string[] = [];
  for (const slug of new Set(combo.includedSlugs)) {
    const title = bySlug.get(slug)?.trim();
    if (title) titles.push(title);
  }
  return titles;
}
