"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { CalendarDays, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar, keyToUtc, shortDateLabel } from "@/components/ui/calendar";
import { NumberStepper } from "@/components/ui/number-stepper";
import { Sheet } from "@/components/ui/sheet";
import { track } from "@/lib/analytics";
import { guestRowAges, type GuestRowAge, type PaxAgeType } from "@/lib/pax-ages";
import type { ActivityStatus, PaxCount } from "@/lib/types";
import { cn, dubaiToday, formatDateKey, paxLabel, paxTotal } from "@/lib/utils";
import { longTimesClass, nextUsableIndex, revealTime, rowNeighbour, SCROLL_AFTER_SLOTS } from "./time-slot-picker";

/**
 * Date, time and guest selection.
 *
 * All three are bottom sheets on mobile (thumb-reachable, PRD §6) and inline
 * popovers on desktop. Availability is passed in rather than fetched here, so
 * the same components work on the ADP (live supplier availability), in search
 * (no availability) and in booking modification (supplier-constrained).
 *
 * Frontend review 140, package B3-1 (owner picks 13, 14, 15: keep as built,
 * restyle and fix only). The date strip lives in `date-strip.tsx`, the month
 * grid in `ui/calendar.tsx` and the stepper in `ui/number-stepper.tsx`; this
 * file keeps every export's name and props. Every date here is the Dubai
 * calendar day (FR-35).
 */

/* ---------------------------------------------------------------------------
 * Date strip — the fast path (date-strip.tsx)
 * ------------------------------------------------------------------------ */

export { DateStrip, visitDateLabel } from "./date-strip";

/* ---------------------------------------------------------------------------
 * Full calendar — for dates beyond the strip
 * ------------------------------------------------------------------------ */

export function DatePickerSheet({
  open,
  onClose,
  value,
  onChange,
  statusFor,
  title = "Choose your date",
  description,
  max,
}: {
  open: boolean;
  onClose: () => void;
  value: string;
  onChange: (date: string) => void;
  /** Only when a real read supplies it: a "sold_out" day cannot be chosen and says so. No other mark is shown. */
  statusFor?: (date: string) => ActivityStatus;
  /** The sheet's title: "Planned visit date" for an open-dated ticket (`visitDateLabel`). */
  title?: string;
  /** One sentence under the title, when the caller has one to say. No availability claim. */
  description?: string;
  /** The last day that can be chosen, `YYYY-MM-DD`. */
  max?: string;
}) {
  // The Dubai date, whatever the visitor's clock says (FR-35). The sheet's content renders only on the client.
  const today = dubaiToday();
  return (
    <Sheet open={open} onClose={onClose} title={title} description={description}>
      <Calendar
        value={value}
        min={today}
        max={max}
        today={today}
        unavailable={statusFor ? (key) => (statusFor(key) === "sold_out" ? "Sold out" : null) : undefined}
        onSelect={(key) => {
          onChange(key);
          track("date_selected", { selected_date: key });
          onClose();
        }}
      />
    </Sheet>
  );
}

export function DateField({
  value,
  onClick,
  label = "Date",
  className,
}: {
  value: string;
  onClick: () => void;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      className={cn(
        "flex min-h-13 w-full items-center gap-3 rounded-[var(--radius-control)] border border-ink-200 bg-paper px-3.5 text-left transition-colors hover:border-ink-500",
        className,
      )}
    >
      <CalendarDays className="h-5 w-5 shrink-0 text-sun-500" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-xs font-bold uppercase tracking-wide text-ink-500">{label}</span>
        <span className="block truncate text-sm font-bold text-ink-900 tnum">
          {keyToUtc(value) ? shortDateLabel(value) : formatDateKey(value)}
        </span>
      </span>
    </button>
  );
}

/* ---------------------------------------------------------------------------
 * Guests
 * ------------------------------------------------------------------------ */

const PAX_ROWS: { key: keyof PaxCount & PaxAgeType; label: string; min: number; words: [string, string] }[] = [
  { key: "adult", label: "Adults", min: 1, words: ["adult", "adults"] },
  { key: "child", label: "Children", min: 0, words: ["child", "children"] },
  { key: "infant", label: "Infants", min: 0, words: ["infant", "infants"] },
  { key: "senior", label: "Seniors", min: 0, words: ["senior", "seniors"] },
];

/** The page's own age wording (no variant): "Age 12+", "Age 3–11", "Under 3 · usually free", "Age 60+ · …". */
const PAGE_ROW_AGES = guestRowAges(undefined);

/** "age 3–11" from the hint "Age 3–11 · not available on this option". */
function bandWords(hint: string): string {
  const band = hint.split(" · ")[0] ?? "";
  return band.charAt(0).toLowerCase() + band.slice(1);
}

/**
 * The one muted line for the rows an option cannot book (FR-37: no dead
 * rows). Visible with the short ranges; for screen readers in words. Null
 * when every row can be booked.
 */
export function closedRowsLine(rows: { label: string; age: GuestRowAge }[]): { visible: string; spoken: string } | null {
  if (rows.length === 0) return null;
  return {
    visible: `Not available on this option: ${rows.map((r) => `${r.label} (${bandWords(r.age.hint)})`).join(", ")}.`,
    spoken: rows.map((r) => `${r.label}: ${r.age.srHint}.`).join(" "),
  };
}

/** A guest limit in words: a row at its option's limit, or the whole group at the most it can be. */
export function guestLimitWords(limit: { row: [string, string]; max: number } | { total: number }): string {
  if ("total" in limit) return `Up to ${limit.total} guests.`;
  return `Up to ${limit.max} ${limit.max === 1 ? limit.row[0] : limit.row[1]} on this option.`;
}

export function GuestSelector({
  value,
  onChange,
  max = 20,
  rows,
  ages = PAGE_ROW_AGES,
  limits,
  notice,
  focusable = false,
  focusRef,
  className,
}: {
  value: PaxCount;
  onChange: (pax: PaxCount) => void;
  max?: number;
  /** Which rows to show (`guestRowsFor`, owner decision 5: no Seniors row without a senior price). Default: all four. */
  rows?: readonly (keyof PaxCount)[];
  /**
   * Age wording per row (`guestRowAges` of the selected option, doc 30 N4, D22). Default: the page's
   * own. A row the option cannot book is not a stepper: it is named in one muted line that says why (FR-37).
   */
  ages?: Record<PaxAgeType, GuestRowAge>;
  /** The most guests per row the selected option takes (`guestRowLimits`, guest picker fix D3); a row at its limit cannot be increased and says so. */
  limits?: Partial<Record<PaxAgeType, number>>;
  /**
   * True: the guest group can take focus (programmatic only, `tabIndex` -1), so the caller can move focus to it (D1,
   * D6). It then shows the product's one focus treatment (`:focus-visible`, globals.css; re-review 111b N3).
   */
  focusable?: boolean;
  /** The guest group element, for the caller to focus from an effect or handler; never read during render. */
  focusRef?: React.Ref<HTMLDivElement>;
  /**
   * What changed for the guests already set when the option changed (`guestAgesNotice`, review 102 N4-02).
   * Given (even null), a polite live region stays mounted above the rows, so the text is announced when it arrives.
   */
  notice?: string | null;
  className?: string;
}) {
  const total = paxTotal(value);
  const uid = useId();
  const shown = PAX_ROWS.filter((row) => !rows || rows.includes(row.key));
  // A row the option cannot book is one muted line, not a stepper that does nothing (FR-37). It keeps its stepper
  // only while it still holds guests (a caller that did not drop them), so they can be removed.
  const closed = shown.filter((row) => !ages[row.key].allowed && value[row.key] <= 0);
  const open = shown.filter((row) => !closed.includes(row));
  const closedLine = closedRowsLine(closed.map((row) => ({ label: row.label, age: ages[row.key] })));
  const closedId = `${uid}-closed`;
  const noticeId = `${uid}-notice`;
  const totalId = `${uid}-total`;
  const atTotal = total >= max;
  // The notice and the closed rows describe the group, so focus moved onto it reads why (re-review 111b N2).
  const describedBy = [notice ? noticeId : null, closedLine ? closedId : null].filter(Boolean).join(" ") || undefined;

  const set = (key: keyof PaxCount, next: number) => {
    const updated = { ...value, [key]: next };
    onChange(updated);
    track("guest_count_changed", {
      guest_count: paxTotal(updated),
      pax_breakdown: paxLabel(updated),
    });
  };

  return (
    <div
      ref={focusRef}
      role="group"
      aria-label="Guests"
      aria-describedby={describedBy}
      tabIndex={focusable ? -1 : undefined}
      className={cn("space-y-1", className)}
    >
      {notice !== undefined && (
        <div role="status" aria-live="polite">
          {notice ? <p id={noticeId} className="mb-2 rounded-[var(--radius-control)] bg-sun-50 p-3 text-xs font-semibold leading-relaxed text-sun-800">{notice}</p> : null}
        </div>
      )}
      {open.map((row) => {
        const age = ages[row.key];
        const hintId = `${uid}-${row.key}-age`;
        const limitId = `${uid}-${row.key}-limit`;
        const limit = limits?.[row.key];
        const count = value[row.key];
        const atLimit = age.allowed && limit !== undefined && count >= limit;
        // The most this row can take now: its option's limit, and what the group has left.
        const rowMax = Math.min(limit ?? Number.POSITIVE_INFINITY, count + Math.max(0, max - total));
        const increaseDescribedBy = atLimit ? `${hintId} ${limitId}` : age.allowed && atTotal ? `${hintId} ${totalId}` : hintId;
        return (
          <div key={row.key} className="flex items-center justify-between gap-4 py-2.5">
            <div className="min-w-0">
              <p className="text-[0.95rem] font-bold text-ink-900">{row.label}</p>
              {/* The visible hint uses symbols ("3–11", "12+"); screen readers get it in words (N4 accessibility). */}
              <p id={hintId} className="text-xs text-ink-500">
                <span aria-hidden="true">{age.hint}</span>
                <span className="sr-only">{age.srHint}</span>
              </p>
              {atLimit && limit !== undefined && (
                <p id={limitId} className="mt-0.5 text-xs font-semibold text-ink-700">
                  {guestLimitWords({ row: row.words, max: limit })}
                </p>
              )}
            </div>
            <NumberStepper
              label={row.label}
              value={count}
              min={row.min}
              max={rowMax}
              unavailable={!age.allowed}
              describedBy={hintId}
              increaseDescribedBy={increaseDescribedBy}
              onChange={(next) => set(row.key, next)}
            />
          </div>
        );
      })}

      {atTotal && (
        <p id={totalId} className="pt-1 text-xs font-semibold text-ink-700">
          {guestLimitWords({ total: max })}
        </p>
      )}

      {closedLine && (
        <p id={closedId} className="pt-1 text-xs text-ink-500">
          <span aria-hidden="true">{closedLine.visible}</span>
          <span className="sr-only">{closedLine.spoken}</span>
        </p>
      )}
    </div>
  );
}

export function GuestField({
  value,
  onClick,
  className,
}: {
  value: PaxCount;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      className={cn(
        "flex min-h-13 w-full items-center gap-3 rounded-[var(--radius-control)] border border-ink-200 bg-paper px-3.5 text-left transition-colors hover:border-ink-500",
        className,
      )}
    >
      <Users className="h-5 w-5 shrink-0 text-sun-500" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-xs font-bold uppercase tracking-wide text-ink-500">Guests</span>
        <span className="block truncate text-sm font-bold text-ink-900">{paxLabel(value)}</span>
      </span>
    </button>
  );
}

export function GuestSheet({
  open,
  onClose,
  value,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  value: PaxCount;
  onChange: (pax: PaxCount) => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Who's coming?"
      footer={
        <Button block onClick={onClose}>
          Done · {paxLabel(value)}
        </Button>
      }
    >
      <GuestSelector value={value} onChange={onChange} />
    </Sheet>
  );
}

/* ---------------------------------------------------------------------------
 * Time slots
 * ------------------------------------------------------------------------ */

/** Keys the long time list handles itself; every other key keeps its native behaviour. */
const NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

export function TimeSlots({
  slots,
  value,
  onChange,
  className,
}: {
  slots: { time: string; status: ActivityStatus | string; spotsLeft?: number }[];
  value?: string;
  onChange: (time: string) => void;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const hintId = useId();
  const [focused, setFocused] = useState<number | null>(null);
  // A long list (up to 96 times) is one Tab stop with arrow keys, Home and End, like the listed-time picker;
  // a short list keeps one Tab stop per time, as before.
  const long = slots.length > SCROLL_AFTER_SLOTS;
  const open = (i: number) => !!slots[i] && slots[i].status !== "sold_out";
  const selected = slots.findIndex((s, i) => s.time === value && open(i));
  const stop = focused !== null && open(focused) ? focused : selected >= 0 ? selected : slots.findIndex((_, i) => open(i));

  // Show the chosen time inside the scroll box when the list mounts or the choice changes, never moving the page.
  useLayoutEffect(() => {
    if (long && selected >= 0) revealTime(refs.current[selected]);
  }, [long, selected, slots.length]);

  if (!slots.length) return null;

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!NAV_KEYS.has(event.key)) return; // Tab, Enter and Space keep their native behaviour.
    const usableAt = slots.map((_, i) => open(i));
    const next =
      event.key === "ArrowUp" || event.key === "ArrowDown"
        ? rowNeighbour(
            index,
            event.key === "ArrowDown" ? 1 : -1,
            refs.current.map((b) => (b ? { top: b.offsetTop, center: b.offsetLeft + b.offsetWidth / 2 } : null)),
            usableAt,
          )
        : nextUsableIndex(event.key, index, slots.map((slot, i) => ({ time: slot.time, status: usableAt[i] ? "available" : "sold_out" })), 1);
    // A navigation key is consumed even at the first or last row, so it never scrolls the page or box instead.
    event.preventDefault();
    if (next === null) return;
    refs.current[next]?.focus();
  };

  return (
    <div
      className={cn("flex flex-wrap gap-2", longTimesClass(slots.length), className)}
      role="group"
      aria-label="Choose a time"
      aria-describedby={long ? hintId : undefined}
      data-times-scroll={long || undefined}
    >
      {long && (
        <span id={hintId} hidden>
          Use the arrow keys to move between times, then Enter to choose one.
        </span>
      )}
      {slots.map((slot, index) => {
        const soldOut = slot.status === "sold_out";
        const isSelected = slot.time === value;
        return (
          <button
            key={slot.time}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            disabled={soldOut}
            aria-pressed={isSelected}
            tabIndex={long ? (index === stop ? 0 : -1) : undefined}
            onFocus={long ? () => setFocused(index) : undefined}
            // Leaving the list: the Tab stop goes back to the chosen (or first open) time, as in the listed-time picker.
            onBlur={
              long
                ? (event) => {
                    if (!event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) setFocused(null);
                  }
                : undefined
            }
            onKeyDown={long ? (event) => onKey(event, index) : undefined}
            onClick={() => {
              onChange(slot.time);
              track("time_selected", { selected_time: slot.time });
            }}
            className={cn(
              "rounded-full border px-3.5 py-2 text-sm font-semibold transition-colors",
              isSelected
                ? "border-ink-900 bg-ink-900 text-white"
                : soldOut
                  ? "cursor-not-allowed border-ink-200 bg-ink-100 text-ink-400 line-through"
                  : "border-ink-300 bg-paper text-ink-800 hover:border-ink-900",
            )}
          >
            {slot.time}
            {slot.status === "limited" && !isSelected && (
              <span className="ml-1.5 text-xs font-bold text-[var(--color-warning)]">
                {slot.spotsLeft} left
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
