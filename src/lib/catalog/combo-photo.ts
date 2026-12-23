import type { Activity, Combo } from "../types";

/**
 * The photo a combo card shows (frontend review 140, FR-25; build plan 11,
 * B5-1, lead decision after B5-0).
 *
 * A combo record has no operator photo of its own: its `heroImage` is an
 * `img:combo:…` ref, which `Scene` draws as the branded tile (no stock photo
 * under a product's name). So the card borrows an operator photo from its
 * parts:
 *
 *  1. the combo's own `heroImage` when it is already an operator photo
 *     (an http(s) URL);
 *  2. otherwise the first operator photo of the first resolved part, in the
 *     combo's own order, then the next part's, and so on;
 *  3. a photo the page already shows (`isTaken`) is skipped, so one page
 *     never shows the same photo twice;
 *  4. with no operator photo left, the combo's `heroImage` is returned
 *     unchanged and `Scene` draws the branded tile.
 *
 * Display only: it returns an image `src`. It never changes a price, a slug
 * or anything sent to the server.
 */
const OPERATOR_PHOTO = /^https?:\/\//;

export function isOperatorPhoto(src: string | undefined | null): src is string {
  return typeof src === "string" && OPERATOR_PHOTO.test(src);
}

export function comboPhoto(
  combo: Pick<Combo, "includedSlugs" | "heroImage">,
  included: readonly Pick<Activity, "slug" | "images">[],
  isTaken: (src: string) => boolean = () => false,
): string {
  if (isOperatorPhoto(combo.heroImage) && !isTaken(combo.heroImage)) return combo.heroImage;

  const bySlug = new Map(included.map((a) => [a.slug, a] as const));
  for (const slug of new Set(combo.includedSlugs)) {
    for (const src of bySlug.get(slug)?.images ?? []) {
      if (isOperatorPhoto(src) && !isTaken(src)) return src;
    }
  }
  return combo.heroImage;
}
