"use client";

import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatePickerSheet, DateStrip, visitDateLabel } from "./pickers";
import { useBookingSelection, useBookingSheet, useBookingSnapshot, useWidgetInView } from "./booking-state";
import { ASK_US_TEXT, bookingActionLabel, listingBookable } from "./sticky-booking-bar";
import type { Combo } from "@/lib/types";
import type { PublicActivity } from "@/lib/catalog/public-activity";
import { cn, paxLabel } from "@/lib/utils";

/**
 * Mobile booking entry (frontend review 140, preview P09 to P12, package
 * B3-3; owner decision D-9): right after the price on phones, a compact
 * start that shares the page's booking state (`booking-state.tsx`):
 *
 *  - the date strip (five days from the Dubai date, then "More dates" for
 *    the calendar), writing the same date the widget reads;
 *  - the guests as one summary row that opens the booking sheet;
 *  - one primary action that opens the booking sheet, where the widget
 *    takes the option, time and extras and adds to the trip. The entry never
 *    adds to the cart, asks for a price or computes one.
 *
 * Quote-only listings show only "Request a quote"; a listing that cannot be
 * booked online shows only "Ask us": decided on the server from the listing's
 * fields (`listingBookable`), then from the widget's snapshot, which says the
 * same (Batch 3 review S7). Hidden from 1024px, where the
 * widget sits in the right column. While its action is on screen the sticky
 * bar stays hidden (`useWidgetInView`). Must sit inside `BookingHost`.
 */

function EntryShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-4 rounded-[var(--radius-tile)] border border-ink-200 bg-paper p-4 lg:hidden", className)} data-booking-entry="">
      {children}
    </div>
  );
}

/** Opens the booking sheet after focusing the clicked control, so the sheet returns focus to it (Safari does not focus a clicked button). */
function useOpenSheetFrom(): (e: MouseEvent<HTMLButtonElement>) => void {
  const { openSheet } = useBookingSheet();
  return (e) => {
    e.currentTarget.focus();
    openSheet();
  };
}

function EntryAction({ label }: { label: string }) {
  const openFrom = useOpenSheetFrom();
  const { ref } = useWidgetInView();
  return (
    <div ref={ref}>
      <Button block size="lg" onClick={openFrom} aria-haspopup="dialog">
        {label}
      </Button>
    </div>
  );
}

function EntryBody({
  dateLabel,
  actionLabel,
  bookable = true,
  className,
}: {
  dateLabel: string;
  actionLabel: string;
  /** From the listing's fields (`listingBookable`): decides the server HTML until the widget publishes. */
  bookable?: boolean;
  className?: string;
}) {
  const [selection, update] = useBookingSelection();
  const snapshot = useBookingSnapshot();
  const openFrom = useOpenSheetFrom();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const uid = useId();
  const dateLabelId = `${uid}-date`;
  const guestsLabelId = `${uid}-guests`;
  const guestsValueId = `${uid}-guests-value`;

  // The listing cannot be booked online (the widget says so, or before it publishes, its fields): no date or guests here.
  if (!(snapshot ? snapshot.bookable : bookable)) {
    return (
      <EntryShell className={className}>
        <EntryAction label={ASK_US_TEXT} />
      </EntryShell>
    );
  }

  return (
    <EntryShell className={className}>
      <div>
        <p id={dateLabelId} className="mb-2 text-sm font-bold text-ink-900">
          {dateLabel}
        </p>
        <DateStrip
          value={selection.date}
          onChange={(date) => update({ date })}
          days={5}
          labelledBy={dateLabelId}
          onMore={() => setCalendarOpen(true)}
          moreExpanded={calendarOpen}
        />
      </div>

      <div>
        <p id={guestsLabelId} className="mb-1 text-sm font-bold text-ink-900">
          Guests
        </p>
        <button
          type="button"
          onClick={openFrom}
          aria-haspopup="dialog"
          aria-labelledby={`${guestsLabelId} ${guestsValueId}`}
          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-control)] border border-ink-200 bg-paper px-3.5 text-left transition-colors hover:border-ink-500 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800"
        >
          <span id={guestsValueId} className="flex min-w-0 items-center gap-2 text-sm font-bold text-ink-900">
            <Users className="h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
            <span className="truncate tnum">{paxLabel(selection.pax)}</span>
            <span className="sr-only">, change</span>
          </span>
          <span aria-hidden="true" className="shrink-0 text-sm font-bold text-sun-700 underline underline-offset-2">
            Change
          </span>
        </button>
      </div>

      <EntryAction label={actionLabel} />

      <DatePickerSheet
        open={calendarOpen}
        onClose={() => setCalendarOpen(false)}
        value={selection.date}
        onChange={(date) => update({ date })}
        title={dateLabel}
      />
    </EntryShell>
  );
}

/** After the price on the product page, phones only. */
export function BookingEntry({ activity, className }: { activity: PublicActivity; className?: string }) {
  const actionLabel = bookingActionLabel(activity.fulfilmentMode, { quoteOnly: activity.quoteOnly });
  // A quote has no date or guests to set here (preview P10): one button under the price.
  if (activity.quoteOnly) {
    return (
      <EntryShell className={className}>
        <EntryAction label={actionLabel} />
      </EntryShell>
    );
  }
  return (
    <EntryBody
      className={className}
      dateLabel={visitDateLabel({ openDated: activity.openDatedTicket, inquiry: activity.fulfilmentMode !== "instant" })}
      actionLabel={actionLabel}
      bookable={listingBookable(activity)}
    />
  );
}

/** After the package price on the combo page, phones only (preview P06). */
export function ComboBookingEntry({ combo, className }: { combo: Pick<Combo, "fulfilmentMode">; className?: string }) {
  return <EntryBody className={className} dateLabel="First activity date" actionLabel={bookingActionLabel(combo.fulfilmentMode)} />;
}
