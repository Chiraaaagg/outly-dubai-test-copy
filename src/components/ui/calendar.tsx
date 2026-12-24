"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Calendar — one month grid for choosing a single service date.
 *
 * Owner pick 14: keep as built (frontend review 140, package B3-1). This is
 * the month grid that lived inside `DatePickerSheet` (pickers.tsx), moved
 * here and fixed, with no new look from a library:
 *
 *  - Dates are `YYYY-MM-DD` keys read as plain calendar days (UTC fields), so
 *    the grid, its labels and "today" never depend on the visitor's own time
 *    zone. The caller passes the Dubai date as `min` (FR-35).
 *  - No availability claim: no legend, no dots, no "live availability" line.
 *    A day the caller says cannot be chosen carries the reason in words.
 *  - Each day is named in full for screen readers ("Saturday 5 December 2026");
 *    the weekday header is visual only.
 *  - Keyboard: one Tab stop in the grid; arrow keys move by a day or a week,
 *    Home and End to the start and end of the week, PageUp and PageDown by a
 *    month (with Shift, by a year). Focus never leaves the allowed range.
 *  - Previous month is disabled at the first month that has a day to choose;
 *    next month at the last one when there is a `max`.
 *  - The chosen day is written out above the grid.
 *  - 44px targets for the month buttons and the days.
 */

// --- date keys (pure, time-zone free) ---------------------------------------------

const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Monday first, as in the preview (C6 date sheet). */
const HEADER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The date key as a UTC midnight; null for anything that is not a real `YYYY-MM-DD` day ("2027-02-30" included). */
export function keyToUtc(key: string | null | undefined): Date | null {
  const m = KEY.exec(key ?? "");
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? d : null;
}

/** `YYYY-MM-DD` of a date's UTC fields. */
export function utcToKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function must(key: string): Date {
  const d = keyToUtc(key);
  if (!d) throw new Error(`Not a date key: ${key}`);
  return d;
}

/** The key `n` days later (earlier when negative). */
export function shiftDays(key: string, n: number): string {
  const d = must(key);
  d.setUTCDate(d.getUTCDate() + n);
  return utcToKey(d);
}

/** The key `n` months later, the day kept or cut to the month's last day (31 Jan + 1 month = 28 Feb). */
export function shiftMonths(key: string, n: number): string {
  const d = must(key);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return utcToKey(target);
}

/** The first day of the key's month. */
export function monthStart(key: string): string {
  return `${key.slice(0, 7)}-01`;
}

/** "Saturday 5 December 2026". */
export function longDateLabel(key: string): string {
  const d = must(key);
  return `${WEEKDAYS_LONG[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Sat 5 Dec". */
export function shortDateLabel(key: string): string {
  const d = must(key);
  return `${WEEKDAYS_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`;
}

/** "5 Jan". */
export function dayMonthLabel(key: string): string {
  const d = must(key);
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`;
}

/** The three parts of a date chip: "Sat", "5", "Dec". */
export function dateParts(key: string): { weekday: string; day: number; month: string } {
  const d = must(key);
  // `d` is a valid date (must() above), so both lookups are in range.
  return { weekday: WEEKDAYS_SHORT[d.getUTCDay()]!, day: d.getUTCDate(), month: MONTHS_SHORT[d.getUTCMonth()]! };
}

/** "December 2026". */
export function monthTitle(key: string): string {
  const d = must(key);
  return `${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** 0 for Monday to 6 for Sunday. */
function mondayIndex(key: string): number {
  return (must(key).getUTCDay() + 6) % 7;
}

/** The month's cells, Monday first: null for each blank before the 1st, then every day's key. */
export function monthCells(monthKey: string): (string | null)[] {
  const first = monthStart(monthKey);
  const d = must(first);
  const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const lead = mondayIndex(first);
  return [...Array.from({ length: lead }, () => null), ...Array.from({ length: days }, (_, i) => shiftDays(first, i))];
}

/** The days that can be chosen: from `min`, up to `max` when given. */
export interface CalendarRange {
  min: string;
  max?: string;
}

export function inRange(key: string, range: CalendarRange): boolean {
  return key >= range.min && (!range.max || key <= range.max);
}

function clamp(key: string, range: CalendarRange): string {
  if (key < range.min) return range.min;
  if (range.max && key > range.max) return range.max;
  return key;
}

/**
 * Where a key press moves focus from `from` (the WAI-ARIA date picker
 * pattern), kept inside the range; null for a key the grid leaves alone.
 */
export function calendarKeyTarget(key: string, from: string, range: CalendarRange, shift = false): string | null {
  let next: string;
  switch (key) {
    case "ArrowLeft":
      next = shiftDays(from, -1);
      break;
    case "ArrowRight":
      next = shiftDays(from, 1);
      break;
    case "ArrowUp":
      next = shiftDays(from, -7);
      break;
    case "ArrowDown":
      next = shiftDays(from, 7);
      break;
    case "Home":
      next = shiftDays(from, -mondayIndex(from));
      break;
    case "End":
      next = shiftDays(from, 6 - mondayIndex(from));
      break;
    case "PageUp":
      next = shiftMonths(from, shift ? -12 : -1);
      break;
    case "PageDown":
      next = shiftMonths(from, shift ? 12 : 1);
      break;
    default:
      return null;
  }
  return clamp(next, range);
}

/** Whether an earlier month has a day to choose: false at the month of `min`. */
export function canShowPreviousMonth(monthKey: string, range: CalendarRange): boolean {
  return monthStart(monthKey) > monthStart(range.min);
}

/** Whether a later month has a day to choose: false at the month of `max`. */
export function canShowNextMonth(monthKey: string, range: CalendarRange): boolean {
  return !range.max || monthStart(monthKey) < monthStart(range.max);
}

/** The words a day's button is named by. */
export function calendarDayLabel(key: string, opts: { today?: string; reason?: string | null } = {}): string {
  return `${key === opts.today ? "Today in Dubai, " : ""}${longDateLabel(key)}${opts.reason ? `, ${opts.reason}` : ""}`;
}

// --- component --------------------------------------------------------------------

/** 44px square day; the selected day is ink, today has a ring, a day that cannot be chosen is muted. */
const DAY_CLASS =
  "flex aspect-square min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] text-sm font-semibold tnum transition-colors";

const MONTH_BUTTON_CLASS =
  "flex size-11 items-center justify-center rounded-full text-ink-800 transition-colors hover:bg-ink-100 disabled:cursor-not-allowed disabled:text-ink-300 disabled:hover:bg-transparent";

export function Calendar({
  value,
  onSelect,
  min,
  max,
  today = min,
  unavailable,
  className,
}: {
  /** The chosen day, `YYYY-MM-DD`, or null. A chosen day outside the range is still written out above the grid. */
  value: string | null;
  onSelect: (key: string) => void;
  /** The first day that can be chosen (the Dubai date). */
  min: string;
  /** The last day that can be chosen, when there is one. */
  max?: string;
  /** Marked "Today in Dubai" for screen readers and with a ring. Default: `min`. */
  today?: string;
  /** Why a day in the range cannot be chosen, in words ("Sold out"); null when it can. */
  unavailable?: (key: string) => string | null;
  className?: string;
}) {
  const range: CalendarRange = { min, max };
  const start = value && inRange(value, range) ? value : min;
  const [month, setMonth] = useState(() => monthStart(start));
  const [focusKey, setFocusKey] = useState(start);
  const moveFocus = useRef(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const headingId = `${uid}-month`;
  const rangeId = `${uid}-range`;

  // The one Tab stop: the focused day when it is in this month, else the chosen day, else the month's first allowed day.
  const cells = monthCells(month);
  const days = cells.filter((c): c is string => c !== null);
  const stop =
    days.includes(focusKey) && inRange(focusKey, range)
      ? focusKey
      : value && days.includes(value) && inRange(value, range)
        ? value
        : (days.find((d) => inRange(d, range)) ?? days[0]);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${stop}"]`)?.focus();
  }, [stop]);

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, key: string) => {
    const next = calendarKeyTarget(event.key, key, range, event.shiftKey);
    if (next === null) return; // Tab, Enter and Space keep their native behaviour.
    // A navigation key is consumed even at the edge of the range, so it never scrolls the sheet instead.
    event.preventDefault();
    if (next === key) return;
    moveFocus.current = true;
    setFocusKey(next);
    if (monthStart(next) !== month) setMonth(monthStart(next));
  };

  const showMonth = (n: number) => setMonth(shiftMonths(month, n));
  const hasMax = Boolean(max);

  return (
    <div className={cn("space-y-3", className)}>
      <p className="text-sm text-ink-700">
        {value && keyToUtc(value) ? (
          <>
            Chosen: <b className="font-bold text-ink-900 tnum">{longDateLabel(value)}</b>
          </>
        ) : (
          "No date chosen yet."
        )}
      </p>

      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => showMonth(-1)}
          disabled={!canShowPreviousMonth(month, range)}
          className={MONTH_BUTTON_CLASS}
          aria-label="Previous month"
        >
          <ChevronLeft aria-hidden="true" className="h-5 w-5" />
        </button>
        <h3 id={headingId} aria-live="polite" className="font-display text-base font-bold text-ink-900">
          {monthTitle(month)}
        </h3>
        <button
          type="button"
          onClick={() => showMonth(1)}
          disabled={!canShowNextMonth(month, range)}
          className={MONTH_BUTTON_CLASS}
          aria-label="Next month"
        >
          <ChevronRight aria-hidden="true" className="h-5 w-5" />
        </button>
      </div>

      {/* Visual only: every day button carries its weekday in full. */}
      <div aria-hidden="true" className="grid grid-cols-7 gap-1 text-center">
        {HEADER.map((d) => (
          <span key={d} className="py-1 text-xs font-bold uppercase tracking-wide text-ink-500">
            {d}
          </span>
        ))}
      </div>

      <div ref={gridRef} role="group" aria-labelledby={headingId} className="grid grid-cols-7 gap-1 text-center">
        {cells.map((key, i) => {
          if (key === null) return <span key={`blank-${i}`} aria-hidden="true" />;
          const outside = !inRange(key, range);
          const reason = outside ? null : (unavailable?.(key) ?? null);
          const blocked = outside || reason !== null;
          const selected = key === value;
          return (
            <button
              key={key}
              type="button"
              data-date={key}
              data-autofocus={key === stop ? "" : undefined}
              tabIndex={key === stop ? 0 : -1}
              aria-label={calendarDayLabel(key, { today, reason })}
              aria-pressed={selected}
              aria-current={key === today ? "date" : undefined}
              // A day that cannot be chosen stays in the grid, said so, and does nothing (focus can still land on it).
              aria-disabled={blocked || undefined}
              aria-describedby={outside ? rangeId : undefined}
              onKeyDown={(event) => onKey(event, key)}
              onFocus={() => {
                if (!outside) setFocusKey(key);
              }}
              onClick={blocked ? undefined : () => onSelect(key)}
              className={cn(
                DAY_CLASS,
                selected
                  ? "bg-ink-900 text-white"
                  : blocked
                    ? "cursor-not-allowed text-ink-300"
                    : "text-ink-800 hover:bg-shell",
                key === today && !selected && "ring-1 ring-inset ring-ink-400",
              )}
            >
              {Number(key.slice(8))}
            </button>
          );
        })}
      </div>

      <div className="space-y-1 text-xs text-ink-500">
        <p id={rangeId}>
          {hasMax
            ? `Dates before today in Dubai or after ${longDateLabel(max as string)} can't be chosen.`
            : "Dates before today in Dubai can't be chosen."}
        </p>
        <p>Arrow keys move between days.</p>
      </div>
    </div>
  );
}
