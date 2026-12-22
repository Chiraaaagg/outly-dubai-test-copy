"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";
import { BookingStateProvider, initialBookingSelection, useBookingSheet } from "./booking-state";
import { BookingWidget, type WidgetPlacement } from "./booking-widget";
import { ComboBooking } from "./combo-booking";
import type { ComboResolution } from "@/lib/catalog/combo-savings";
import type { LineRestoreReason } from "@/lib/pricing";
import type { Activity, Combo } from "@/lib/types";
import type { PublicActivity } from "@/lib/catalog/public-activity";

/**
 * Where the booking widget lives (frontend review 140, build plan 11 §B3-3;
 * owner decision D-9).
 *
 * One widget instance per page: in the right column from 1024px, inside the
 * booking sheet (kept mounted, so its state and focus targets survive) below
 * it. The mobile entry (`booking-entry.tsx`) and the sticky bar
 * (`sticky-booking-bar.tsx`) open that sheet. All of them read one
 * `BookingStateProvider`, so `BookingHost` wraps the whole page body.
 *
 * Product page (server component), as B3-4 mounts it:
 *
 *   <BookingHost activity={activity} initialDate={date} today={dubaiToday()}>
 *     …gallery, title, facts, price…
 *     <BookingEntry activity={activity} />            // phones, after the price
 *     …sections…
 *     <aside className="lg:sticky lg:top-(--header-offset)">          // no id: the slot carries id="book"
 *       <BookingWidgetHost activity={activity} initialDate={date} retimeItemId={…} restoreReason={…} />
 *     </aside>
 *     <StickyBookingBar activity={activity} />
 *   </BookingHost>
 *
 * Combo page (static, ISR): `BookingHost` with no `activity` and
 * `today`, `ComboBookingEntry`,
 * `ComboBookingHost`, `ComboStickyBookingBar`.
 *
 * The width is known only on the client. The server and the hydration render
 * put the widget in the column (shown from 1024px only) as "pending", which
 * asks nothing; once the width is known it becomes "column" in place (no
 * remount on a desktop) or moves into the sheet on a phone.
 */

export const BOOKING_COLUMN_QUERY = "(min-width: 1024px)";

/** A combo: no stored times and no options, so the selection has neither. */
const NO_LISTING: Pick<Activity, "timeSlots" | "variants"> = { timeSlots: [], variants: [] };

/**
 * The page's booking state. `activity` gives the widget's initial time and option; a combo passes none.
 * `today` is the server's Dubai date (`dubaiToday()` in the page): the first date when the page gives none, and the
 * date the strip starts at until hydration is done, so a page built ahead hydrates without a mismatch.
 */
export function BookingHost({
  activity,
  initialDate,
  today,
  children,
}: {
  activity?: Pick<Activity, "timeSlots" | "variants">;
  initialDate?: string;
  today?: string;
  children: ReactNode;
}) {
  return (
    <BookingStateProvider initial={initialBookingSelection(activity ?? NO_LISTING, initialDate ?? today)} today={today}>
      {children}
    </BookingStateProvider>
  );
}

function subscribeColumn(onChange: () => void): () => void {
  const query = window.matchMedia(BOOKING_COLUMN_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Pure mapping, exported for the unit test: unknown width (server, hydration) is "pending". */
export function placementFor(wide: boolean | null): WidgetPlacement {
  if (wide === null) return "pending";
  return wide ? "column" : "sheet";
}

/** "column" from 1024px, "sheet" below, "pending" on the server and during hydration. */
export function useWidgetPlacement(): WidgetPlacement {
  const wide = useSyncExternalStore<boolean | null>(
    subscribeColumn,
    () => window.matchMedia(BOOKING_COLUMN_QUERY).matches,
    () => null,
  );
  return placementFor(wide);
}

/** The column wrapper's classes: while pending it shows from 1024px only, so a phone never flashes the column widget. */
export function slotClass(placement: WidgetPlacement): string | undefined {
  return placement === "pending" ? "hidden lg:block" : undefined;
}

/**
 * The one place the widget renders. `children` is called with the placement.
 * `id` (default "book") stays on the widget in both places: the retime links
 * end in `#book` and the e2e tests read `#book`.
 */
export function BookingSheetSlot({
  title,
  id = "book",
  children,
}: {
  /** The booking sheet's title. */
  title: string;
  id?: string;
  children: (placement: WidgetPlacement) => ReactNode;
}) {
  const placement = useWidgetPlacement();
  const { open, closeSheet } = useBookingSheet();

  // Widened past 1024px with the sheet open: the widget is back in the column, so the sheet is closed.
  useEffect(() => {
    if (placement === "column" && open) closeSheet();
  }, [placement, open, closeSheet]);

  if (placement === "sheet") {
    return (
      <Sheet open={open} onClose={closeSheet} title={title} keepMounted>
        <div id={id}>{children("sheet")}</div>
      </Sheet>
    );
  }
  return (
    <div id={id} className={slotClass(placement)}>
      {children(placement)}
    </div>
  );
}

/** The booking sheet's title by listing mode. */
export function bookingSheetTitle(name: string, mode: Activity["fulfilmentMode"], opts: { quoteOnly?: boolean } = {}): string {
  if (opts.quoteOnly) return "Request a quote";
  return mode === "instant" ? `Book ${name}` : "Check availability";
}

/** Product page: the widget in the column or the sheet. */
export function BookingWidgetHost({
  activity,
  initialDate,
  retimeItemId,
  restoreReason,
  similarHref,
  className,
}: {
  activity: PublicActivity;
  initialDate?: string;
  retimeItemId?: string;
  restoreReason?: LineRestoreReason;
  /** "See similar experiences" for a listing that is currently unavailable (P12). */
  similarHref?: string;
  className?: string;
}) {
  // Kept here, above the placement switch, so a widget moved between the column and the sheet restores a line once.
  const [restoredId, setRestoredId] = useState<string | null>(null);
  return (
    <BookingSheetSlot title={bookingSheetTitle(activity.title, activity.fulfilmentMode, { quoteOnly: activity.quoteOnly })}>
      {(placement) => (
        <BookingWidget
          activity={activity}
          initialDate={initialDate}
          retimeItemId={retimeItemId}
          restoreReason={restoreReason}
          placement={placement}
          restoredLine={[restoredId, setRestoredId]}
          similarHref={similarHref}
          className={className}
        />
      )}
    </BookingSheetSlot>
  );
}

/** Combo page: the package panel in the column or the sheet. */
export function ComboBookingHost({ combo, resolution }: { combo: Combo; resolution: ComboResolution }) {
  return (
    <BookingSheetSlot title={bookingSheetTitle(combo.name, combo.fulfilmentMode)}>
      {(placement) => <ComboBooking combo={combo} resolution={resolution} placement={placement} />}
    </BookingSheetSlot>
  );
}
