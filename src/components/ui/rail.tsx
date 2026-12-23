"use client";

import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Rail — the horizontal carousel used by every merchandising row.
 *
 * Owner pick 23, "keep as built" (build plan 11, B5-0): native scroll-snap on
 * a plain scroll container, restyled. It works with touch, trackpad, keyboard
 * and screen readers for free, degrades to a plain scrolling list without JS,
 * and adds no bundle weight.
 *
 *  - At most `max` items (default 8). A rail is a short list, not a catalogue
 *    (FR-23); the "See all" link beside the heading is the way to the rest.
 *  - Proximity snap, so a slow drag is never yanked back to an edge.
 *  - 44px arrows on hover-capable pointers only, and only when there is
 *    somewhere to scroll. No dots, no autoplay.
 *  - A position cue ("1 of 8") on touch, where there are no arrows. It is a
 *    visual hint only (`aria-hidden`): a screen reader reads the items.
 *  - Nothing moves at first paint. Arrow scrolling is smooth unless the
 *    visitor asks for reduced motion.
 */
export const RAIL_MAX = 8;

export function Rail({
  children,
  className,
  itemClassName,
  ariaLabel,
  max = RAIL_MAX,
}: {
  children: ReactNode;
  className?: string;
  /** Classes for the scroll container (the name predates this file's restyle). */
  itemClassName?: string;
  ariaLabel: string;
  /** Most items shown. Extra children are not rendered. */
  max?: number;
}) {
  const items = Children.toArray(children).slice(0, Math.max(0, max));
  const count = items.length;
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState({ atStart: true, atEnd: false, scrollable: false, position: 1 });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const scrollable = el.scrollWidth > el.clientWidth + 8;
    const atStart = el.scrollLeft <= 4;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    const position = atEnd ? el.children.length : nearestItem(el);
    setState((prev) =>
      prev.scrollable === scrollable && prev.atStart === atStart && prev.atEnd === atEnd && prev.position === position
        ? prev
        : { scrollable, atStart, atEnd, position },
    );
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [update, count]);

  const nudge = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * Math.max(280, el.clientWidth * 0.8), behavior: reduce ? "auto" : "smooth" });
  };

  return (
    <div className={cn("relative", className)}>
      <div
        ref={ref}
        className={cn(
          // Spelled out rather than the `rail` utility, whose snap is mandatory.
          "no-scrollbar -mx-4 flex snap-x snap-proximity scroll-px-4 gap-4 overflow-x-auto overscroll-x-contain px-4 pb-2 sm:mx-0 sm:scroll-px-0 sm:px-0",
          itemClassName,
        )}
        role="region"
        aria-label={ariaLabel}
        tabIndex={0}
      >
        {items}
      </div>

      {state.scrollable && (
        <div className="pointer-events-none absolute inset-y-0 -left-3 -right-3 hidden items-center justify-between [@media(hover:hover)_and_(pointer:fine)]:flex">
          <RailButton dir="left" onClick={() => nudge(-1)} disabled={state.atStart} />
          <RailButton dir="right" onClick={() => nudge(1)} disabled={state.atEnd} />
        </div>
      )}

      {count > 1 && (
        // Reserved from the first paint, shown once the rail is known to scroll,
        // so nothing below it moves.
        <p
          aria-hidden="true"
          className={cn(
            "mt-2 text-[0.8125rem] tabular-nums text-ink-600 [@media(hover:hover)_and_(pointer:fine)]:hidden",
            !state.scrollable && "invisible",
          )}
        >
          {`${state.position} of ${count}`}
        </p>
      )}
    </div>
  );
}

/** 1-based index of the item whose leading edge is nearest the rail's snap line. */
function nearestItem(el: HTMLElement): number {
  const pad = Number.parseFloat(getComputedStyle(el).scrollPaddingLeft) || 0;
  const line = el.getBoundingClientRect().left + pad;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  Array.from(el.children).forEach((child, i) => {
    const d = Math.abs(child.getBoundingClientRect().left - line);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  });
  return best + 1;
}

function RailButton({
  dir,
  onClick,
  disabled,
}: {
  dir: "left" | "right";
  onClick: () => void;
  disabled: boolean;
}) {
  const Icon = dir === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={dir === "left" ? "Scroll left" : "Scroll right"}
      className={cn(
        "pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full border border-ink-200 bg-paper text-ink-800 shadow-[var(--shadow-lift)]",
        "transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] hover:border-ink-300 active:scale-[0.97] motion-reduce:transition-opacity motion-reduce:active:scale-100",
        disabled && "pointer-events-none opacity-0",
      )}
    >
      <Icon className="h-5 w-5" aria-hidden="true" />
    </button>
  );
}

export function RailItem({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("rail-item", className)}>{children}</div>;
}
