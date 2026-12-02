"use client";

import Link from "next/link";
import { useRef } from "react";
import { Heart } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { Badge } from "@/components/ui/badge";
import { Scene } from "@/components/ui/scene";
import { CardPrice } from "./price";
import { ListingCard } from "./listing-card";
import { track } from "@/lib/analytics";
import { focusMain, focusOrMain } from "@/lib/focus-main";
import type { CardActivity } from "@/lib/catalog/card";
import { cardModel } from "@/lib/catalog/card-model";
import { cn } from "@/lib/utils";

/**
 * ActivityCard — used on the homepage rails, category grids, search results,
 * SEO landing pages, recommendation carousels, cross-sells and account pages.
 *
 * Built on `ListingCard` (`./listing-card.tsx`, the shadcnstore Product
 * Listing Card imported from 21st.dev; source, licence and adaptations are in
 * that file's header). This file adds the catalogue knowledge: what the card
 * says comes from `cardModel()` in `lib/catalog/card-model.ts`.
 *
 * Anatomy (preview C2, plan 10 §3.1): photo with at most one badge, the 44px
 * heart (always visible, never hover-gated, outside the link), the title as
 * the card's one link, one meta line, the price, and the small pill cue.
 * Tab stops: the link and the heart.
 *
 * Honesty rules (frontend review 140, FR-1, FR-10; owner decisions
 * 2 December 2026):
 *  - the price is drawn from `priceDisplayFor` ("Price on request" when the
 *    listing has no adult price, never "from" beside a zero);
 *  - the one photo badge is "Free cancellation" (only when
 *    `freeCancellationHours > 0`) or "Private"; never a negative, popularity
 *    or urgency badge;
 *  - no Compare, no Add to inquiry, no WhatsApp action on the card (owner
 *    change 2). The pill reads "Book now" only for listings that book online
 *    (`cardCue` / `bookableOnline`) and "See details" for the rest.
 */

type Layout = "grid" | "rail" | "compact" | "row";

/** The parts of `document` the focus move reads; a stand-in in the unit test (no DOM there). */
type FocusDoc = Pick<Document, "querySelectorAll" | "getElementById">;

/** Rendered on the page (not removed, not `display: none`). */
const isShown = (el: Element) => el.getClientRects().length > 0;

/**
 * After Undo on an unsave: the pill that held focus is gone, so focus goes to
 * the restored listing's heart when it is on the page again, otherwise to the
 * main content, never back to `<body>`. `own` is the heart that was pressed;
 * on the saved list that card unmounted with the unsave, so the newly rendered
 * heart is found by its `data-save-slug`.
 */
export function focusRestoredSave(slug: string, own: HTMLElement | null, doc: FocusDoc = document): void {
  const candidates: HTMLElement[] = own?.isConnected ? [own] : [];
  doc.querySelectorAll<HTMLElement>("button[data-save-slug]").forEach((el) => {
    if (el.dataset.saveSlug === slug) candidates.push(el);
  });
  const target = candidates.find(isShown);
  if (target) {
    target.focus();
    return;
  }
  focusMain(doc);
}

/**
 * After an unsave on the saved list the card leaves the page with the pressed
 * heart (independent review of Batch 2, S-2): focus goes to the next card's
 * heart, else the previous card's, else (`null`) the list's heading. The same
 * rule as a cart line's removal (`lib/cart-focus.ts`).
 */
export function heartAfterUnsave<T>(hearts: readonly T[], own: T): T | null {
  const at = hearts.indexOf(own);
  if (at === -1) return null;
  return hearts[at + 1] ?? hearts[at - 1] ?? null;
}

/**
 * Where focus goes once an unsaved card has left the saved list. The list is
 * marked by the page with `data-unsave-list` and names its heading (made
 * focusable with tabIndex -1) in `data-unsave-heading`. Returns the target,
 * or `undefined` when the card is not in such a list (it stays on the page,
 * so focus stays on its heart).
 */
export function unsaveFocusTarget(own: HTMLElement | null, doc: Pick<Document, "getElementById"> = document): HTMLElement | null | undefined {
  const list = own?.closest<HTMLElement>("[data-unsave-list]");
  if (!own || !list) return undefined;
  const hearts = Array.from(list.querySelectorAll<HTMLElement>("button[data-save-slug]"));
  const next = heartAfterUnsave(hearts, own);
  if (next) return next;
  const headingId = list.dataset.unsaveHeading;
  return headingId ? doc.getElementById(headingId) : null;
}

export function ActivityCard({
  activity,
  layout = "grid",
  position,
  source,
  className,
  unavailable,
  unavailableReason,
  priority,
  undoOnUnsave,
}: {
  activity: CardActivity;
  /**
   * Above the fold. Loads this card's image eagerly so it can serve as the LCP
   * element — every card is lazy by default, which is right for the other two
   * hundred but delays the only image that is on screen at first paint.
   */
  priority?: boolean;
  layout?: Layout;
  position?: number;
  /** Where the card was rendered — flows into analytics as `source`. */
  source?: string;
  className?: string;
  unavailable?: boolean;
  unavailableReason?: string;
  /**
   * When the heart removes this listing from saved, offer "Undo" (the pill in
   * the toaster). Used where the card sits in the saved list itself.
   */
  undoOnUnsave?: boolean;
}) {
  const { isSaved, toggleWishlist, offerUndo, restoreSaved, wishlist } = useApp();
  const heartRef = useRef<HTMLButtonElement>(null);
  const saved = isSaved(activity.slug);
  const href = `/activities/${activity.slug}`;
  const model = cardModel(activity);

  const onOpen = () => {
    track("activity_card_viewed", {
      activity_slug: activity.slug,
      activity_category: activity.categorySlug,
      tier: activity.tier,
      price: activity.price.adult.inr,
      position,
      traffic_source: source,
    });
  };

  if (layout === "row") {
    return (
      <article
        className={cn(
          "card-hover group relative flex gap-3.5 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-3",
          className,
        )}
      >
        <div className="relative aspect-square w-24 shrink-0 overflow-hidden rounded-[var(--radius-control)] bg-ink-100 sm:w-28">
          <div className="card-photo-zoom h-full w-full">
            {/* DECISION (batch D): a listing with no images passes undefined here, as today; see toCartItem in lib/pricing.ts. */}
            <Scene src={activity.images[0] as string} alt={activity.imageAlt} />
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="line-clamp-2 font-display text-[0.95rem] font-bold leading-snug text-ink-900">
            <Link href={href} onClick={onOpen} className="stretched-link">
              {activity.title}
            </Link>
          </h3>
          {model.meta ? <p className="text-[0.8125rem] text-ink-600">{model.meta}</p> : null}
          <div className="mt-auto pt-1">
            <CardPrice display={model.price} />
          </div>
        </div>
      </article>
    );
  }

  const onHeart = () => {
    const removing = saved;
    const slug = activity.slug;
    const index = wishlist.indexOf(slug);
    // Chosen before the unsave, while this card is still in the list.
    const afterUnsave = removing && undoOnUnsave ? unsaveFocusTarget(heartRef.current) : undefined;
    toggleWishlist(slug);
    // On the saved list the card leaves with its heart: move focus once it has gone, never to <body>.
    if (afterUnsave !== undefined) window.setTimeout(() => focusOrMain(afterUnsave), 0);
    if (removing && undoOnUnsave) {
      offerUndo({
        message: "Removed from saved",
        // Back in its old place, with no `activity_saved` event (restoreSaved is not a new save).
        onUndo: () => {
          restoreSaved(slug, index);
          // After the restored card has rendered and the pill has gone.
          window.setTimeout(() => focusRestoredSave(slug, heartRef.current), 0);
        },
      });
    }
  };

  return (
    <ListingCard
      href={href}
      title={activity.title}
      onOpen={onOpen}
      layout={layout === "rail" ? "rail" : "grid"}
      mediaRatio={layout === "compact" ? "16/9" : "4/3"}
      className={className}
      media={
        // DECISION (batch D): a listing with no images passes undefined here, as today; see toCartItem in lib/pricing.ts.
        <Scene
          src={activity.images[0] as string}
          alt={activity.imageAlt}
          priority={priority}
          // Unavailable: only the picture fades (the overlay says why); the text keeps its contrast.
          className={cn(unavailable && "opacity-70 grayscale")}
        />
      }
      badge={
        model.badge && !unavailable ? (
          <Badge tone="trust" size="sm" className="border-transparent bg-paper px-2.5 py-1 text-xs font-bold text-lagoon-700">
            {model.badge}
          </Badge>
        ) : undefined
      }
      overlay={
        unavailable ? (
          <div className="absolute inset-0 flex items-end bg-ink-900/45 p-3">
            <p className="rounded-full bg-paper px-3 py-1.5 text-xs font-bold text-ink-900">
              {unavailableReason ?? "Sold out on your dates"}
            </p>
          </div>
        ) : undefined
      }
      action={
        // Always visible, 44px target. Never hover-gated.
        <button
          ref={heartRef}
          type="button"
          data-save-slug={activity.slug}
          onClick={onHeart}
          aria-pressed={saved}
          aria-label={saved ? `Remove ${activity.title} from saved` : `Save ${activity.title}`}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-paper text-ink-700 transition-[color,transform] duration-150 ease-[var(--ease-out-soft)] hover:text-sunset-500 active:scale-[0.97]"
        >
          <Heart className={cn("h-5 w-5", saved && "fill-sunset-500 text-sunset-500")} aria-hidden="true" />
        </button>
      }
      meta={model.meta}
      price={<CardPrice display={model.price} />}
      cue={model.cue}
      cueStrong={model.cue === "Book now"}
    />
  );
}

/** Sold-out / unavailable variant used by search when a date filter excludes a SKU. */
export function UnavailableActivityCard({
  activity,
  reason,
  nextDates,
}: {
  activity: CardActivity;
  reason: string;
  nextDates?: string[];
}) {
  return (
    <div className="relative">
      <ActivityCard activity={activity} unavailable unavailableReason={reason} />
      {nextDates?.length ? (
        <p className="mt-2 text-xs text-ink-600">
          Next available:{" "}
          <Link
            href={`/activities/${activity.slug}?date=${nextDates[0]}`}
            className="relative after:absolute after:-inset-x-2 after:-inset-y-3.5 after:content-[''] font-bold text-sun-700 underline underline-offset-2"
          >
            {nextDates.slice(0, 3).join(" · ")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
