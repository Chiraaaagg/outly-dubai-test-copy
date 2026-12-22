/*
 * Product Grid Skeleton (v-skeleton-11), imported from 21st.dev.
 * Author: cnippet-dev. Source: https://21st.dev/@cnippet-dev/components/v-skeleton-11
 * (demo id 19021, component id 9613), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 19021).
 * Licence: 21st.dev, owner's Pro licence; no licence field in the get_component
 * result (the listing page itself was not read).
 * Unedited reference copy: docs/21st-dev/vendor/v-skeleton-11-cnippet-dev.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 2, package B2-0; plan doc 10
 * sections 3.1 and 5, lead gate 2.0):
 *   - structure kept: a grid of bordered cards, each a full-width photo block
 *     with no radius of its own, then a padded body with a title bar and a
 *     price row whose price block sits left and the action block right;
 *   - shadcn `Skeleton` (`v-skeleton-11-utils/skeleton`, not in the repository)
 *     replaced by OUTLYY's own `Skeleton` on the existing `skeleton` utility in
 *     globals.css (one shimmer; the global reduced-motion rule stills it); no
 *     new file under ui/shadcn and no new package;
 *   - the five-star rating row and its count removed (no ratings on cards);
 *   - the card follows the listing card anatomy (plan section 3.1) block for
 *     block: 20px card radius, 1px ink-200 border, 12px padding, a 4:3 photo
 *     with the 12px control radius inside the padding (not the source's square
 *     edge-to-edge photo), two title lines (display face 17px / 1.3), one meta
 *     line (13px), then the price row (`mt-auto`, 4px top padding, 12px gap)
 *     whose price block has CardPrice's two lines (a 28px amount line and a
 *     16px unit line) and the 32px pill block on its right;
 *   - the grid's columns are passed in so each caller matches its real grid;
 *     the default is the /search results grid (1, 2 from sm, 3 from xl), not
 *     the source's fixed two columns in a 512px box;
 *   - every block is `aria-hidden`; each grid carries one `role="status"` with
 *     the text "Loading experiences" (not one per card, and none in the source);
 *   - the source's `default export Particle` became named exports
 *     `Skeleton`, `ActivityCardSkeleton`, `SkeletonGrid`, which primitives.tsx
 *     re-exports so no caller changes its import. This file imports nothing
 *     from primitives.tsx (no cycle);
 *   - tokens instead of `rounded-xl border` / `rounded-md`; no `dark:` classes.
 *
 * `RowSkeleton` (Batch 7, package B7-2; preview spec P22) is OUTLYY's own, not
 * from the source: the account rows are kept as built (owner pick 30), so the
 * skeleton copies that row's box on the same `skeleton` utility. No retrieval.
 */
import { cn } from "@/lib/utils";

/** One shimmering block. Decorative: hidden from assistive technology. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton", className)} aria-hidden="true" />;
}

/**
 * The blocks of one card skeleton, top to bottom, as the listing card (plan
 * section 3.1) lays out its parts. Each block carries `data-skeleton` with its
 * name so the anatomy can be checked against the card.
 */
export const CARD_SKELETON_BLOCKS = ["photo", "title", "title", "meta", "price", "cue"] as const;

/** One listing card while it loads: same box, paddings and line heights as the real card. */
export function ActivityCardSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-full flex-col gap-1.5 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-3",
        className,
      )}
    >
      <div data-skeleton="photo" className="skeleton aspect-[4/3] w-full rounded-[var(--radius-control)]" />
      {/* Title: two lines of 17px at 1.3 line height, 6px under the photo. */}
      <div className="mt-1.5">
        <div className="flex h-[1.381rem] items-center">
          <div data-skeleton="title" className="skeleton h-3.5 w-full" />
        </div>
        <div className="flex h-[1.381rem] items-center">
          <div data-skeleton="title" className="skeleton h-3.5 w-3/5" />
        </div>
      </div>
      {/* Meta: one line of 13px at the snug line height. */}
      <div className="flex h-[1.117rem] items-center">
        <div data-skeleton="meta" className="skeleton h-3 w-2/3" />
      </div>
      {/* Price row as ListingCard draws it, with the 32px pill cue on its right.
          The price block follows CardPrice: the amount on a text-xl line
          (28px), 2px gap, then the unit on a text-2xs line (16px). */}
      <div className="mt-auto flex items-end justify-between gap-3 pt-1">
        <div data-skeleton="price" className="flex min-w-0 flex-col gap-y-0.5">
          <div className="flex h-7 items-center">
            <div className="skeleton h-5 w-24" />
          </div>
          <div className="flex h-4 items-center">
            <div className="skeleton h-2.5 w-16" />
          </div>
        </div>
        <div data-skeleton="cue" className="skeleton h-8 w-24 shrink-0 rounded-full" />
      </div>
    </div>
  );
}

/** The /search results grid: one column, two from `sm`, three from `xl`. */
export const SEARCH_GRID_COLUMNS = "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3";

/**
 * A grid of card skeletons, announced once as "Loading experiences".
 * `columns` takes the caller's own grid column classes so the skeleton
 * occupies exactly the space the loaded cards will.
 */
export function SkeletonGrid({
  count = 6,
  columns = SEARCH_GRID_COLUMNS,
  className,
}: {
  count?: number;
  columns?: string;
  className?: string;
}) {
  return (
    <div role="status" aria-live="polite" className={cn("grid gap-5", columns, className)}>
      <span className="sr-only">Loading experiences</span>
      {Array.from({ length: count }, (_, i) => (
        <ActivityCardSkeleton key={i} />
      ))}
    </div>
  );
}

/** The blocks of one row skeleton, in the order the account row draws its parts. */
export const ROW_SKELETON_BLOCKS = ["title", "meta", "status", "action"] as const;

/**
 * List rows while they load (account Trips and Overview): `count` bordered
 * rows with the account row's box (20px radius, 1px ink-200 border, 16px
 * padding, 20px from `sm`), a title bar, a meta bar, a status bar and, from
 * `sm`, the 44px action block on the right. Announced once with `label`;
 * every row is hidden from assistive technology.
 */
export function RowSkeleton({
  count = 3,
  label = "Loading",
  className,
}: {
  count?: number;
  label?: string;
  className?: string;
}) {
  return (
    <div role="status" aria-live="polite" className={className}>
      <span className="sr-only">{label}</span>
      <ul aria-hidden="true" className="space-y-4">
        {Array.from({ length: count }, (_, i) => (
          <li
            key={i}
            className="flex items-center justify-between gap-4 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4 sm:p-5"
          >
            <div className="min-w-0 flex-1">
              <div data-skeleton="title" className="skeleton h-5 w-full max-w-[320px]" />
              <div data-skeleton="meta" className="skeleton mt-2.5 h-3.5 w-full max-w-[220px]" />
              <div data-skeleton="status" className="skeleton mt-2 h-3.5 w-full max-w-[260px]" />
            </div>
            <div data-skeleton="action" className="skeleton hidden h-11 w-[130px] shrink-0 rounded-[var(--radius-control)] sm:block" />
          </li>
        ))}
      </ul>
    </div>
  );
}
