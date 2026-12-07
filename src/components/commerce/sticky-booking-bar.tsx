"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Amount } from "./price";
import { useBookingSheet, useBookingSnapshot, useWidgetInView, type BookingSnapshot } from "./booking-state";
import { bookableOnline, priceDisplayFor } from "@/lib/catalog/price-display";
import type { Activity, Combo, FulfilmentMode } from "@/lib/types";
import type { PublicActivity } from "@/lib/catalog/public-activity";

/**
 * Sticky booking bar (frontend review 140, preview C7, package B3-3; owner
 * decision D-9), on the shared shell of `ui/sticky-action-bar.tsx`.
 *
 *  - Left: before a choice the listing's price ("from AED 135 per adult",
 *    `priceDisplayFor`); after it the selection, "Sat 5 Dec · 2 guests", over
 *    the widget's own total. The bar reads the widget's published snapshot
 *    (`booking-state.tsx`) and never computes a price.
 *  - Right: one button by listing mode, "Book now", "Check availability" or
 *    "Request a quote"; "Ask us" when the listing cannot be booked online.
 *    It opens the booking sheet, where the widget lives below 1024px.
 *  - Hidden and `inert` while an in-page booking action is on screen (the
 *    mobile entry's or the widget's) and while the sheet is open. Below
 *    1024px only. No WhatsApp button (the one WhatsApp control is in the
 *    widget); the floating WhatsApp button hides itself while the bar shows.
 *
 * Must sit inside the page's `BookingHost` (`booking-widget-host.tsx`).
 * Outside it the bar never shows.
 */

/** The bar's (and the mobile entry's) button text by listing mode (preview C7). */
export function bookingActionLabel(mode: FulfilmentMode, opts: { quoteOnly?: boolean } = {}): "Request a quote" | "Book now" | "Check availability" {
  if (opts.quoteOnly) return "Request a quote";
  return mode === "instant" ? "Book now" : "Check availability";
}

/** Shown when the widget says the listing cannot be booked online (preview P12). */
export const NOT_BOOKABLE_TEXT = "Not bookable right now";
export const ASK_US_TEXT = "Ask us";

/**
 * Whether the listing can be booked from the page right now, from its fields
 * alone, so the server HTML and the widget agree before the widget publishes
 * (Batch 3 review S7). The widget publishes the same value as `bookable`:
 *  - a quote-only listing: yes (its action is "Request a quote");
 *  - a listing that is currently unavailable: as its mode says (D19: it stays
 *    an inquiry listing, so its inquiry button stays);
 *  - an instant listing: only with a price to show (`bookableOnline`, FR-1);
 *  - an inquiry listing: yes.
 */
export function listingBookable(a: Pick<Activity, "price" | "fulfilmentMode" | "quoteOnly" | "currentlyUnavailable">): boolean {
  if (a.quoteOnly) return true;
  return a.fulfilmentMode !== "instant" || bookableOnline(a);
}

/**
 * What the left side shows (exported for the unit test):
 * - "unbookable": the widget published `bookable: false`, or, before it
 *   publishes (server HTML, no JavaScript), the listing is not bookable
 *   (`listingBookable`, passed as `bookable`);
 * - "selection": a choice was made; `line` is "Sat 5 Dec · 2 guests" and the
 *   total is the snapshot's (null = price on request);
 * - "before": no snapshot yet, or nothing chosen: the listing's price.
 */
export type BarSummary =
  | { kind: "unbookable" }
  | { kind: "selection"; line: string; total: BookingSnapshot["total"] }
  | { kind: "before" };

export function barSummary(snapshot: BookingSnapshot | null, bookable = true): BarSummary {
  if (!(snapshot ? snapshot.bookable : bookable)) return { kind: "unbookable" };
  if (snapshot?.chosen) {
    const line = [snapshot.dateLabel, snapshot.guestsLabel].filter(Boolean).join(" · ");
    if (line) return { kind: "selection", line, total: snapshot.total };
  }
  return { kind: "before" };
}

/** Whether the bar shows: never while an in-page action is on screen or the sheet is open. */
export function barVisible(inView: boolean, sheetOpen: boolean): boolean {
  return !inView && !sheetOpen;
}

function BookingBar({
  regionLabel,
  actionLabel,
  before,
  bookable = true,
}: {
  regionLabel: string;
  actionLabel: string;
  before: ReactNode;
  /** From the listing's fields (`listingBookable`): decides the server HTML until the widget publishes. */
  bookable?: boolean;
}) {
  const snapshot = useBookingSnapshot();
  const sheet = useBookingSheet();
  const { inView } = useWidgetInView();
  const summary = barSummary(snapshot, bookable);

  return (
    <StickyActionBar
      label={regionLabel}
      visible={barVisible(inView, sheet.open)}
      className="lg:hidden"
      summary={
        summary.kind === "unbookable" ? (
          <p className="font-display text-base font-bold leading-tight text-ink-900">{NOT_BOOKABLE_TEXT}</p>
        ) : summary.kind === "selection" ? (
          <>
            <p className="truncate text-xs text-ink-600 tnum">{summary.line}</p>
            <p className="font-display text-lg font-bold leading-tight tnum text-ink-900">
              {summary.total ? <Amount money={summary.total} /> : "Price on request"}
            </p>
          </>
        ) : (
          before
        )
      }
      action={
        <Button
          size="md"
          onClick={(e) => {
            // Focus the button first, so the sheet returns focus to it on close (Safari does not focus a clicked button).
            e.currentTarget.focus();
            sheet.openSheet();
          }}
          aria-haspopup="dialog"
        >
          {summary.kind === "unbookable" ? ASK_US_TEXT : actionLabel}
        </Button>
      }
    />
  );
}

/** Product page bar. The page import from `booking-widget.tsx` keeps working (re-exported there). */
export function StickyBookingBar({ activity }: { activity: PublicActivity }) {
  const display = priceDisplayFor(activity, { surface: "page" });
  return (
    <BookingBar
      regionLabel="Book this experience"
      actionLabel={bookingActionLabel(activity.fulfilmentMode, { quoteOnly: activity.quoteOnly })}
      bookable={listingBookable(activity)}
      before={
        display.kind === "amount" ? (
          <p className="text-sm text-ink-700">
            {display.prefix === "from" ? "from " : null}
            <span className="font-display text-lg font-bold tnum text-ink-900">
              <Amount money={display.amount} />
            </span>{" "}
            {display.unit}
          </p>
        ) : (
          <p className="font-display text-base font-bold leading-tight text-ink-900">Price on request</p>
        )
      }
    />
  );
}

/** Combo page bar: the package price per adult before a choice (preview P06). */
export function ComboStickyBookingBar({ combo }: { combo: Pick<Combo, "bundlePrice" | "fulfilmentMode"> }) {
  return (
    <BookingBar
      regionLabel="Book this package"
      actionLabel={bookingActionLabel(combo.fulfilmentMode)}
      before={
        <p className="text-sm text-ink-700">
          from{" "}
          <span className="font-display text-lg font-bold tnum text-ink-900">
            <Amount money={combo.bundlePrice} />
          </span>{" "}
          per adult
        </p>
      }
    />
  );
}
