/*
 * Shop by Category Grid (Ecommerce4), imported from 21st.dev.
 * Author: ziegfiroyt. Source: https://21st.dev/@ziegfiroyt/components/ecommerce4
 * (demo id 29288, component id 15598), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 29288).
 * Licence: 21st.dev, owner's Pro licence; no licence field in the get_component
 * result (the listing page itself was not read).
 * Unedited reference copy: docs/21st-dev/vendor/ecommerce4-ziegfiroyt.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Kept from the author: the whole tile is one link; the photo fills a rounded
 * tile with a bottom gradient; the name and the count line sit over the photo
 * at the bottom, white, with a small arrow that moves on hover; the photo
 * zooms on hover; the grid's wide-screen column rule (3 columns for five tiles
 * or more, else 4 when the count divides by 4, 3 when it divides by 3, else 2)
 * in `CategoryTileGrid`.
 *
 * Adaptations for OUTLYY (frontend review 140, plan 10 B2-1 pick 3):
 *   - one tile is its own export (`CategoryTile`) with plain props (`href`,
 *     `title`, `image`, `count`) so category tiles now and traveller-type
 *     tiles in Batch 5 use it; `CategoryTileGrid` keeps the author's grid
 *     without the section header (badge, heading, description), since every
 *     page draws its own `SectionHeading`; the grid is a list (`ul`/`li`),
 *     two columns from the smallest phone (author: one column below `sm`),
 *     as the preview's tile grid has it;
 *   - the "Featured" badge removed (shadcn `Badge` is not in the repository
 *     and nothing in the catalogue stands behind "featured"); no emoji;
 *   - the description line removed; the count line shows only when a count
 *     is passed ("39 experiences", "1 experience"), so no dangling " · ";
 *   - `<img>` replaced by `Scene` (curated photos, lazy loading, decorative
 *     `alt=""`, since the tile's name is the link text);
 *   - contrast: `Scene`'s own scrim is kept and the author's
 *     `from-black/90 via-black/40` gradient is kept at a lighter
 *     `from-ink-900/70 via-ink-900/20`, so white text holds at least 4.5:1
 *     over a white photo at the title line; the author's `text-white/80` and
 *     `text-white/90` lines became `text-white`;
 *   - zoom limited to 3% over 500ms on hover-capable pointers through the
 *     `card-photo-zoom` utility (author: `scale-105`); the arrow's 4px nudge
 *     became 2px, also on hover-capable pointers only; reduced motion stills
 *     both through the global rule;
 *   - the author's `aspect-[3/2] md:aspect-square` box became one 4:3 default
 *     (the card photo ratio), so a caller's `className` ratio replaces it at
 *     every width (the home grid passes its own); radius `--radius-card`;
 *     display face 17px name, 13px count;
 *   - no `"use client"` (the author marked it, but nothing in it needs the
 *     client); dark-mode classes and `bg-muted` mapped onto OUTLYY tokens.
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Scene } from "@/components/ui/scene";
import { cn } from "@/lib/utils";

export interface CategoryTileProps {
  href: string;
  title: string;
  /** Image ref or scene key, as `Scene` takes it. */
  image: string;
  /** Number of experiences behind the tile; the count line is omitted without it. */
  count?: number;
  className?: string;
}

export function categoryCountLine(count: number | undefined): string | null {
  if (count == null || !Number.isFinite(count) || count < 0) return null;
  return count === 1 ? "1 experience" : `${count} experiences`;
}

export function CategoryTile({ href, title, image, count, className }: CategoryTileProps) {
  const countLine = categoryCountLine(count);
  return (
    <Link
      href={href}
      className={cn(
        "group relative block aspect-[4/3] overflow-hidden rounded-[var(--radius-card)] bg-ink-100",
        className,
      )}
    >
      <div className="absolute inset-0">
        <div className="card-photo-zoom h-full w-full">
          <Scene src={image} alt="" scrim />
        </div>
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-ink-900/70 via-ink-900/20 to-transparent" />
      </div>

      <div className="absolute inset-x-0 bottom-0 p-4">
        <h3 className="font-display text-[1.0625rem] font-bold leading-tight text-white">{title}</h3>
        <div className="mt-1 flex items-center gap-1.5 text-[0.8125rem] text-white">
          {countLine ? <span>{countLine}</span> : null}
          <ArrowRight
            aria-hidden="true"
            className="h-4 w-4 transition-transform duration-[250ms] ease-[var(--ease-out-soft)] [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:translate-x-0.5"
          />
        </div>
      </div>
    </Link>
  );
}

/** The author's wide-screen column rule, unchanged. */
export function categoryGridColumns(n: number): 2 | 3 | 4 {
  return n >= 5 ? 3 : n % 4 === 0 ? 4 : n % 3 === 0 ? 3 : 2;
}

export function CategoryTileGrid({ tiles, className }: { tiles: CategoryTileProps[]; className?: string }) {
  if (tiles.length === 0) return null;
  const cols = categoryGridColumns(tiles.length);
  return (
    <ul
      className={cn(
        "grid grid-cols-2 gap-3 sm:gap-4",
        cols === 4 ? "lg:grid-cols-4" : cols === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2",
        className,
      )}
    >
      {tiles.map((t) => (
        <li key={t.href}>
          <CategoryTile {...t} />
        </li>
      ))}
    </ul>
  );
}
