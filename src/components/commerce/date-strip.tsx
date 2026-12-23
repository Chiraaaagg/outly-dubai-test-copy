"use client";

import { useSyncExternalStore } from "react";
import { CalendarDays } from "lucide-react";
import { dateParts, dayMonthLabel, keyToUtc, longDateLabel, shiftDays, shortDateLabel } from "@/components/ui/calendar";
import { track } from "@/lib/analytics";
import type { ActivityStatus } from "@/lib/types";
import { cn, toDateKey } from "@/lib/utils";
import { useDubaiToday } from "./booking-state";

/**
 * Date strip — the fast path: a row of tappable days, then "More dates".
 *
 * Owner pick 13: keep as built, restyle and fix only (frontend review 140,
 * package B3-1, FR-35). Moved out of pickers.tsx, which re-exports it with
 * the same name and props.
 *
 *  - The strip starts at the Dubai date (`useDubaiToday`: the server's date
 *    until hydration, then the live one), never the visitor's clock. When
 *    the visitor's own date differs, the first chip reads "Today in Dubai".
 *    The visitor's date is read only after hydration, so the server and the
 *    first client render agree.
 *  - Each chip is named in full ("Wednesday 2 December 2026"); its visible
 *    parts are short.
 *  - The chosen date is written out under the strip, also when it was
 *    picked in the calendar and has no chip.
 *  - "More dates" appears when the caller gives `onMore` (it opens the
 *    calendar sheet).
 *  - 44px targets.
 */

/** The strip's dates: `days` keys from `start`. */
export function stripDates(start: string, days: number): string[] {
  return Array.from({ length: Math.max(0, days) }, (_, i) => shiftDays(start, i));
}

/**
 * The words on one chip. The chip for the Dubai date reads "Today"; with
 * "in Dubai" under it when the visitor's own date is known and differs.
 */
export function stripChipText(
  key: string,
  { dubaiDate, visitorDate }: { dubaiDate: string; visitorDate: string | null },
): { top: string; day: number; bottom: string; label: string } {
  const { weekday, day, month } = dateParts(key);
  if (key !== dubaiDate) return { top: weekday, day, bottom: month, label: longDateLabel(key) };
  const differs = visitorDate !== null && visitorDate !== dubaiDate;
  return {
    top: "Today",
    day,
    bottom: differs ? "in Dubai" : month,
    label: `${differs ? "Today in Dubai" : "Today"}, ${longDateLabel(key)}`,
  };
}

/** The line under the strip. */
export function dateEcho(value: string | null | undefined): { chosen: string | null; text: string } {
  if (!value || !keyToUtc(value)) return { chosen: null, text: "Dates follow the Dubai calendar." };
  const chosen = shortDateLabel(value);
  return { chosen, text: `Chosen: ${chosen} (Dubai date)` };
}

/**
 * The label of the date control: "Planned visit date" for an open-dated
 * ticket (the ticket is not tied to the day; the date is when the guest
 * plans to go), "Preferred date" when the team confirms the date, otherwise
 * "Visit date".
 */
export function visitDateLabel({ openDated = false, inquiry = false }: { openDated?: boolean; inquiry?: boolean } = {}): string {
  if (openDated) return "Planned visit date";
  if (inquiry) return "Preferred date";
  return "Visit date";
}

const subscribeNothing = () => () => {};

/** The visitor's own calendar date, or null on the server and during hydration. */
export function useVisitorToday(): string | null {
  return useSyncExternalStore(
    subscribeNothing,
    () => toDateKey(new Date()),
    () => null,
  );
}

const CHIP_CLASS =
  "rail-item flex min-h-11 min-w-[4.5rem] flex-col items-center justify-center gap-0.5 rounded-[var(--radius-control)] border px-3 py-2 text-center transition-colors";

export function DateStrip({
  value,
  onChange,
  statusFor,
  days = 10,
  from,
  label = "Choose a date",
  labelledBy,
  onMore,
  moreExpanded,
  className,
}: {
  value: string;
  onChange: (date: string) => void;
  /** Only when a real read supplies it: "sold_out" disables the day with the words, "limited" says "Few left". */
  statusFor?: (date: string) => ActivityStatus;
  days?: number;
  /** The first day; default the Dubai date. */
  from?: string;
  /** Names the group of days when there is no visible label (`labelledBy`). */
  label?: string;
  /** Id of a visible label for the group ("Visit date"). */
  labelledBy?: string;
  /** Shows "More dates", which calls this (open the calendar sheet). */
  onMore?: () => void;
  /** Whether the calendar opened by "More dates" is open. */
  moreExpanded?: boolean;
  className?: string;
}) {
  // The server's Dubai date until hydration is done (inside BookingHost), then the live one: no mismatch on a page built earlier.
  const dubaiDate = useDubaiToday();
  const visitorDate = useVisitorToday();
  const dates = stripDates(from ?? dubaiDate, days);
  const inStrip = dates.includes(value);
  const echo = dateEcho(value);
  const pickedElsewhere = Boolean(echo.chosen) && !inStrip;

  return (
    <div className={className}>
      <div
        className="rail -mx-1 px-1"
        role="group"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
      >
        {dates.map((d) => {
          const status = statusFor?.(d) ?? "available";
          const selected = d === value;
          const soldOut = status === "sold_out";
          const limited = status === "limited" && !selected && !soldOut;
          const chip = stripChipText(d, { dubaiDate, visitorDate });
          return (
            <button
              key={d}
              type="button"
              disabled={soldOut}
              onClick={() => {
                onChange(d);
                track("date_selected", { selected_date: d });
              }}
              aria-pressed={selected}
              aria-label={`${chip.label}${soldOut ? ", sold out" : limited ? ", few left" : ""}`}
              className={cn(
                CHIP_CLASS,
                selected
                  ? "border-ink-900 bg-ink-900 text-white"
                  : soldOut
                    ? "cursor-not-allowed border-ink-200 bg-ink-100 text-ink-500"
                    : "border-ink-200 bg-paper text-ink-800 hover:border-ink-500",
              )}
            >
              <span aria-hidden="true" className="text-xs font-semibold uppercase tracking-wide">
                {chip.top}
              </span>
              <span aria-hidden="true" className="font-display text-lg font-bold leading-none tnum">
                {chip.day}
              </span>
              <span aria-hidden="true" className="text-xs">
                {chip.bottom}
              </span>
              {limited && (
                <span aria-hidden="true" className="text-xs font-bold text-[var(--color-warning)]">
                  Few left
                </span>
              )}
              {soldOut && (
                <span aria-hidden="true" className="text-xs font-bold">
                  Sold out
                </span>
              )}
            </button>
          );
        })}
        {onMore && (
          <button
            type="button"
            onClick={onMore}
            aria-haspopup="dialog"
            aria-expanded={moreExpanded}
            aria-pressed={pickedElsewhere}
            className={cn(
              CHIP_CLASS,
              pickedElsewhere
                ? "border-ink-900 bg-ink-900 text-white"
                : "border-dashed border-ink-300 bg-paper text-ink-800 hover:border-ink-500",
            )}
          >
            <CalendarDays aria-hidden="true" className="h-5 w-5" />
            <span className="text-xs font-semibold">
              {pickedElsewhere ? (
                <>
                  {dayMonthLabel(value)}
                  <span className="sr-only">, more dates</span>
                </>
              ) : (
                "More dates"
              )}
            </span>
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-ink-600">
        {echo.chosen ? (
          <>
            Chosen: <b className="font-bold text-ink-900 tnum">{echo.chosen}</b> (Dubai date)
          </>
        ) : (
          echo.text
        )}
      </p>
    </div>
  );
}
