"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { variantById } from "@/lib/pricing";
import type { Activity, Money, PaxCount } from "@/lib/types";
import { EMPTY_PAX, dubaiToday, paxTotal } from "@/lib/utils";

/**
 * Shared booking state for the product page (frontend review 140, build plan
 * 11 §1.3, package B3-0).
 *
 * One provider per product page holds:
 *  - the visitor's selection (date, time, guests, option, extras): the five
 *    values the booking widget kept in its own `useState`, lifted with the
 *    same types and initial values (`initialBookingSelection`);
 *  - the widget's published snapshot: display values only (labels, the
 *    widget's own breakdown total, the primary action's label and state).
 *    The sticky bar and the mobile booking entry read it and never compute a
 *    price; the widget stays the only place that computes a breakdown;
 *  - whether the booking sheet is open;
 *  - whether the in-page booking action is on screen (the sticky bar hides
 *    while it is);
 *  - the server's Dubai date (`today`), so the page can be built ahead
 *    (static or ISR) and still hydrate without a mismatch: the server render
 *    and the hydration render use `today`, then the live Dubai date takes
 *    over (`useDubaiToday`). A selection still on a server date that has
 *    passed moves to the live Dubai date once, after hydration
 *    (`staleDateBump`).
 *
 * No request, quote, cart payload or stored value is read or written here.
 */

export interface BookingSelection {
  /** Dubai service date, `YYYY-MM-DD`. */
  date: string;
  time?: string;
  pax: PaxCount;
  /** Optional, as in the widget today: a listing with no options has none. */
  variantId?: string;
  addOnIds: string[];
}

/** Display values only, published by the widget. */
export interface BookingSnapshot {
  /** False until the visitor picks a date or guests. */
  chosen: boolean;
  /** "Sat 5 Dec" (`bookingDateLabel`). */
  dateLabel: string | null;
  /** "2 guests" (`bookingGuestsLabel`). */
  guestsLabel: string | null;
  /** The widget's own breakdown total; null = price on request. */
  total: Money | null;
  cta: { label: string; disabled: boolean; reason?: string };
  /** False = "Not bookable right now". */
  bookable: boolean;
}

/** The widget's initial values today: the page's date or Dubai today, the first stored time, two adults, the recommended option, no extras. */
export function initialBookingSelection(
  activity: Pick<Activity, "timeSlots" | "variants">,
  initialDate?: string,
  now?: Date,
): BookingSelection {
  return {
    date: initialDate ?? dubaiToday(now),
    time: activity.timeSlots[0],
    pax: EMPTY_PAX,
    variantId: variantById(activity)?.id ?? activity.variants[0]?.id,
    addOnIds: [],
  };
}

/** A patch applied to the selection. Keys present in `patch` replace, even when `undefined` (clearing the time). The same object comes back when nothing changes. */
export function mergeSelection(prev: BookingSelection, patch: Partial<BookingSelection>): BookingSelection {
  let changed = false;
  for (const key of Object.keys(patch) as (keyof BookingSelection)[]) {
    if (!Object.is(prev[key], patch[key])) {
      changed = true;
      break;
    }
  }
  return changed ? { ...prev, ...patch } : prev;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Sat 5 Dec" for a `YYYY-MM-DD` service date; the same on the server and in every time zone. Null for anything else. */
export function bookingDateLabel(dateKey: string | undefined | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey ?? "");
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1) return null;
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "2 guests", "1 guest"; null with nobody chosen. Counts every guest row, infants included. */
export function bookingGuestsLabel(pax: PaxCount): string | null {
  const n = paxTotal(pax);
  if (n <= 0) return null;
  return `${n} guest${n === 1 ? "" : "s"}`;
}

const subscribeNothing = () => () => {};

/**
 * The Dubai date: `serverToday` on the server and during hydration (so both
 * renders agree), the live Dubai date after it. Without `serverToday` the
 * date at render, as before.
 */
export function useLiveDubaiToday(serverToday: string | null | undefined): string {
  return useSyncExternalStore(
    subscribeNothing,
    () => dubaiToday(),
    () => serverToday ?? dubaiToday(),
  );
}

/**
 * The live Dubai date when the selection should move to it, else null. Only
 * while the selection is still the provider's first one (nothing chosen or
 * restored yet) and still on the server's date, and that date has passed (a
 * page built on an earlier day, or rendered just before midnight in Dubai).
 * Any other date the page was given (a `?date=` link) is never moved.
 */
export function staleDateBump(
  current: BookingSelection,
  first: BookingSelection,
  serverToday: string | null | undefined,
  liveToday: string,
): string | null {
  if (current !== first || !serverToday || current.date !== serverToday) return null;
  return serverToday < liveToday ? liveToday : null;
}

interface BookingContextValue {
  /** The server's Dubai date, when the page passed one. */
  today: string | null;
  selection: BookingSelection;
  update: (patch: Partial<BookingSelection>) => void;
  snapshot: BookingSnapshot | null;
  publish: (s: BookingSnapshot) => void;
  sheetOpen: boolean;
  openSheet: () => void;
  closeSheet: () => void;
  inView: boolean;
  watch: (el: HTMLElement | null) => (() => void) | void;
}

const BookingContext = createContext<BookingContextValue | null>(null);

function sameSnapshot(a: BookingSnapshot | null, b: BookingSnapshot): boolean {
  return (
    !!a &&
    a.chosen === b.chosen &&
    a.dateLabel === b.dateLabel &&
    a.guestsLabel === b.guestsLabel &&
    a.bookable === b.bookable &&
    (a.total === b.total || (!!a.total && !!b.total && a.total.inr === b.total.inr && a.total.aed === b.total.aed)) &&
    a.cta.label === b.cta.label &&
    a.cta.disabled === b.cta.disabled &&
    a.cta.reason === b.cta.reason
  );
}

export function BookingStateProvider({
  initial,
  today,
  children,
}: {
  initial: BookingSelection;
  /** The server's Dubai date (`dubaiToday()` in the page). */
  today?: string;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<BookingSelection>(initial);
  // The first selection object: `mergeSelection` returns a new object on any change, so identity says "untouched".
  const [first] = useState(selection);
  const liveToday = useLiveDubaiToday(today);
  useEffect(() => {
    // A functional update, so a restore or a choice applied before this runs is never overwritten.
    setSelection((prev) => {
      const next = staleDateBump(prev, first, today, liveToday);
      return next ? { ...prev, date: next } : prev;
    });
  }, [first, today, liveToday]);
  const [snapshot, setSnapshot] = useState<BookingSnapshot | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Assume the in-page action is on screen until an observer says otherwise, so the bar never flashes in on load.
  const [inView, setInView] = useState(true);

  const update = useCallback((patch: Partial<BookingSelection>) => setSelection((prev) => mergeSelection(prev, patch)), []);
  // The widget publishes on every render; an equal snapshot keeps the old object, so readers do not re-render.
  const publish = useCallback((s: BookingSnapshot) => setSnapshot((prev) => (sameSnapshot(prev, s) ? prev : s)), []);
  const openSheet = useCallback(() => setSheetOpen(true), []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);

  // In-view tracking: one observer for every element handed to `ref` (the widget's action, the mobile entry's action).
  // On screen = any of them intersects the viewport; a hidden element (display: none) never does.
  const seen = useRef(new Map<HTMLElement, boolean>());
  const observer = useRef<IntersectionObserver | null>(null);
  const recompute = useCallback(() => {
    let any = false;
    for (const v of seen.current.values()) any ||= v;
    setInView(any);
  }, []);
  const watch = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      if (typeof IntersectionObserver === "undefined") {
        // No observer: treat the action as off screen, so the bar stays available.
        seen.current.set(el, false);
        recompute();
        return () => {
          seen.current.delete(el);
          recompute();
        };
      }
      observer.current ??= new IntersectionObserver((entries) => {
        for (const e of entries) if (seen.current.has(e.target as HTMLElement)) seen.current.set(e.target as HTMLElement, e.isIntersecting);
        recompute();
      });
      seen.current.set(el, false);
      observer.current.observe(el);
      return () => {
        observer.current?.unobserve(el);
        seen.current.delete(el);
        recompute();
      };
    },
    [recompute],
  );
  useEffect(() => {
    // Nothing registered after mount: no in-page action to watch, so it is not on screen.
    if (seen.current.size === 0) setInView(false);
    return () => {
      observer.current?.disconnect();
      observer.current = null;
    };
  }, []);

  const value = useMemo<BookingContextValue>(
    () => ({ today: today ?? null, selection, update, snapshot, publish, sheetOpen, openSheet, closeSheet, inView, watch }),
    [today, selection, update, snapshot, publish, sheetOpen, openSheet, closeSheet, inView, watch],
  );
  return <BookingContext.Provider value={value}>{children}</BookingContext.Provider>;
}

function useBookingContext(hook: string): BookingContextValue {
  const ctx = useContext(BookingContext);
  if (!ctx) throw new Error(`${hook} must be used inside <BookingStateProvider>.`);
  return ctx;
}

/** The selection and its updater (the widget, the mobile entry). Throws outside the provider. */
export function useBookingSelection(): [BookingSelection, (patch: Partial<BookingSelection>) => void] {
  const ctx = useBookingContext("useBookingSelection");
  return [ctx.selection, ctx.update];
}

/** The Dubai date for the strip, the calendar and the widgets: the server's on the server and during hydration, the live one after. */
export function useDubaiToday(): string {
  return useLiveDubaiToday(useContext(BookingContext)?.today);
}

/** The widget's last published snapshot; null before the widget publishes, or outside the provider. The bar and the mobile entry read this. */
export function useBookingSnapshot(): BookingSnapshot | null {
  return useContext(BookingContext)?.snapshot ?? null;
}

const NOOP = () => {};

/** The widget only: publishes its display values. A no-op outside the provider. */
export function usePublishBooking(): (s: BookingSnapshot) => void {
  return useContext(BookingContext)?.publish ?? NOOP;
}

/** The booking sheet's open state. Closed, with no-op actions, outside the provider. */
export function useBookingSheet(): { open: boolean; openSheet: () => void; closeSheet: () => void } {
  const ctx = useContext(BookingContext);
  return { open: ctx?.sheetOpen ?? false, openSheet: ctx?.openSheet ?? NOOP, closeSheet: ctx?.closeSheet ?? NOOP };
}

/**
 * Whether an in-page booking action is on screen. Put `ref` on each action
 * that should hide the sticky bar while visible (React 19 callback ref with
 * cleanup, so several elements can share it). Outside the provider: in view,
 * and `ref` does nothing.
 */
export function useWidgetInView(): { inView: boolean; ref: (el: HTMLElement | null) => void } {
  const ctx = useContext(BookingContext);
  return { inView: ctx?.inView ?? true, ref: (ctx?.watch ?? NOOP) as (el: HTMLElement | null) => void };
}
