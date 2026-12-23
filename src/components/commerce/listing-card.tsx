/*
 * Product Listing Card, imported from 21st.dev.
 * Author: shadcnstore. Source: https://21st.dev/@shadcnstore/components/product-card-1
 * (demo id 28227, component id 14632), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 28227).
 * Licence: 21st.dev, owner's Pro licence; no licence field in the get_component
 * result (the listing page itself was not read).
 * Unedited reference copy: docs/21st-dev/vendor/product-card-1-shadcnstore.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Kept from the author: one card per listing, a media box on top with a
 * rounded inner radius, then the title, then a details column whose last row
 * (price) is pushed to the bottom (`mt-auto`) so cards in a row line up, an
 * action area beside the price, a border with no resting shadow, and a hover
 * that raises the shadow.
 *
 * Adaptations for OUTLYY (frontend review 140, plan 10 §3.1 and B2-1; owner
 * changes 2 and 6 of 2 December 2026):
 *   - the grid wrapper, the "Today's Best Deals" heading and the demo data
 *     import (`product-card-1-data`, not shipped) removed: this file is one
 *     card, and each page keeps its own grid;
 *   - shadcn `Card`, `CardContent`, `CardFooter` replaced by a plain
 *     `<article>`; no shadcn file added;
 *   - the "Add to Cart" `Button` removed (owner change 2: no button, no
 *     Compare on cards); in its place a small pill cue ("Book now" /
 *     "See details"), 32px high, `aria-hidden` and not a link, because the
 *     whole card is already one link;
 *   - the title is the only `<a>`, stretched over the card with the
 *     `stretched-link` utility; heading level is a prop (default h3, the
 *     author's h2 would break the page outline inside a section);
 *   - `<img>` replaced by a `media` slot (a `Scene`, so the curated-image
 *     rules and `priority` keep working); 4:3 box (16:9 on request) instead
 *     of the author's square, `object-cover` instead of `object-contain`;
 *   - the struck "original price" removed (no source for it, D-4); the price
 *     row takes a `price` node (`CardPrice` or a combo price) instead of a
 *     hard-coded `$` amount;
 *   - added slots: one photo badge (top left), one `action` outside the link
 *     (the 44px heart), an `overlay` for the unavailable line, one meta line;
 *   - hover per owner change 6 through the `card-hover` and
 *     `card-photo-zoom` utilities (lift 2px with a soft shadow over 280ms,
 *     photo 3% over 500ms) and the pill fill, on hover-capable pointers only;
 *     no underline; the author's `transition-shadow duration-300` dropped;
 *   - sizes and colours on OUTLYY tokens: `--radius-card` (20px), 1px
 *     `ink-200` border, 12px padding, `--radius-control` photo, display face 17px
 *     title on two lines, 13px `ink-600` meta; dark-mode classes removed (the
 *     site is light only);
 *   - no `"use client"` and no hooks: the card renders on the server for
 *     combos and collections and inside the client `ActivityCard`.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ListingCardProps {
  href: string;
  title: string;
  /** Default "h3". */
  headingAs?: "h2" | "h3";
  /** A `<Scene/>`; the card sets the box ratio and the 12px radius. */
  media: ReactNode;
  /** Default "4/3". */
  mediaRatio?: "4/3" | "16/9";
  /** At most one, top left of the photo. */
  badge?: ReactNode;
  /** Top right of the photo, outside the link (the heart). */
  action?: ReactNode;
  /** Over the photo: the "sold out" line of the unavailable state. */
  overlay?: ReactNode;
  /** One line, 13px ink-600; omitted when empty. */
  meta?: string;
  /** `<CardPrice/>` or a combo price. */
  price?: ReactNode;
  /** Pill text. Hidden from assistive technology; not a link. */
  cue?: string;
  /** "Book now" style: ink-900 border, fills on hover. */
  cueStrong?: boolean;
  /** Analytics, on the one link. */
  onOpen?: () => void;
  layout?: "grid" | "rail";
  className?: string;
}

export function ListingCard({
  href,
  title,
  headingAs: Heading = "h3",
  media,
  mediaRatio = "4/3",
  badge,
  action,
  overlay,
  meta,
  price,
  cue,
  cueStrong,
  onOpen,
  layout = "grid",
  className,
}: ListingCardProps) {
  return (
    <article
      className={cn(
        "card-hover group relative flex h-full flex-col gap-1.5 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-3",
        layout === "rail" && "w-[17rem] sm:w-[19rem]",
        className,
      )}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-[var(--radius-control)] bg-ink-100",
          mediaRatio === "16/9" ? "aspect-[16/9]" : "aspect-[4/3]",
        )}
      >
        <div className="card-photo-zoom h-full w-full">{media}</div>
        {overlay}
        {badge ? <div className="absolute left-2 top-2">{badge}</div> : null}
      </div>

      <Heading className="mt-1.5 line-clamp-2 font-display text-[1.0625rem] font-bold leading-[1.3] tracking-[-0.01em] text-ink-900">
        <Link href={href} onClick={onOpen} className="stretched-link">
          {title}
        </Link>
      </Heading>

      {/* Outside the link and above its stretched area: its own tab stop. After the heading in the
          DOM (drawn over the photo by its absolute position), so the title is read and tabbed first. */}
      {action ? <div className="absolute right-[1.125rem] top-[1.125rem] z-10">{action}</div> : null}

      {meta ? <p className="line-clamp-2 text-[0.8125rem] leading-snug text-ink-600">{meta}</p> : null}

      {price || cue ? (
        <div className="mt-auto flex items-end justify-between gap-3 pt-1">
          <div className="min-w-0">{price}</div>
          {cue ? (
            <span
              aria-hidden="true"
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1 rounded-full border pl-3.5 pr-3 text-[0.8125rem] font-bold leading-none text-ink-900",
                "transition-[background-color,color,border-color] duration-[250ms] ease-[var(--ease-out-soft)]",
                cueStrong
                  ? "border-ink-900 [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-ink-900 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-white"
                  : "border-ink-300 [@media(hover:hover)_and_(pointer:fine)]:group-hover:border-ink-900",
              )}
            >
              {cue}
              <ChevronRight
                className="h-3.5 w-3.5 transition-transform duration-[250ms] ease-[var(--ease-out-soft)] [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
