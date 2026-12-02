/*
 * Undo Pill, imported from 21st.dev.
 * Author: arihantcodes_1f7b8c4d. Source: https://21st.dev/@arihantcodes_1f7b8c4d/components/undo-pill
 * (demo id 29941, component id 16202), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 29941).
 * Licence: 21st.dev, owner's Pro licence; no licence field in the get_component
 * result (the listing page itself was not read).
 * Unedited reference copy: docs/21st-dev/vendor/undo-pill-arihantcodes.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 2, package B2-0; plan doc 10
 * sections 3.4 and 5, lead gate 2.0):
 *   - structure kept: a dark rounded-full pill holding a draining countdown
 *     ring, the message, a small dot and the Undo button; the countdown pauses
 *     while the pill is hovered or holds focus, and the ring's track brightens
 *     while it is paused;
 *   - driven by the app provider (`useApp().undo`, shown by toaster.tsx), not
 *     by its own state: no `open`, `duration`, `onExpire` or rAF timer here.
 *     The provider's timer ends the offer (8 seconds); hover and focus call
 *     `pauseUndo` (via `onPauseChange`) so the provider's timer and the ring
 *     stop together. When it expires nothing is lost: the removal stands;
 *   - Escape dismisses the pill and never undoes (the source undid on Escape);
 *   - Undo is a real button 44px high; a dismiss button of 44px with the name
 *     "Dismiss" added; both reachable by Tab, and nothing moves focus when the
 *     pill appears;
 *   - the source's own `role="status" aria-live="polite"` removed: the message
 *     is announced by the toaster's always-mounted polite live region, so the
 *     pill never sits in a second live region;
 *   - the seconds digit inside the ring (9px, aria-hidden) removed: below the
 *     12px floor and a second clock for the same thing; the ring stays;
 *   - `framer-motion` (not installed; mapped to nothing, not to `motion/react`,
 *     because the toaster is on every page): the spring entrance is the
 *     existing `rise` keyframe on `--ease-out-soft` over 280ms (`motion-safe`
 *     only); the ring is a CSS animation on a pathLength-1 circle, paused with
 *     `animation-play-state`, and hidden under reduced motion; the pill hides
 *     at once (no undo bounce or exit fade), so show and hide are instant
 *     under reduced motion;
 *   - the countdown does not start when the pill appears: it is held until
 *     the visitor is seen to move on, by a real pointer move or a press
 *     anywhere, or by focus leaving the pill after it had it (independent
 *     review of Batch 2, S-3; WCAG 2.2.1). A keyboard or screen-reader user,
 *     who makes no pointer move, keeps the offer until they reach it, press
 *     Control/Command+Z (toaster.tsx), dismiss it, or leave the page;
 *   - focus never drops to <body> (review S-2): dismissing from inside the
 *     pill (the X or Escape) returns focus to where it came from, else to
 *     the main content; after Undo the caller moves it to the restored item
 *     and the toaster falls back to the main content;
 *   - the source library's own product name removed from the header;
 *   - tokens: ink-900 pill, white text, sun-500 focus ring, `--shadow-pop`;
 *     no `dark:` classes and no `transition-all`.
 */
"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { focusOrMain } from "@/lib/focus-main";
import { UNDO_ARIA_KEYSHORTCUTS } from "@/lib/undo-keys";
import { cn } from "@/lib/utils";

export interface UndoPillProps {
  /** What was just removed, e.g. "Removed from saved". */
  message: string;
  /** Text of the undo button. Default "Undo". */
  undoLabel?: string;
  /** Undo was pressed: restore, then clear the offer. */
  onUndo: () => void;
  /** The dismiss button or Escape: clear the offer; the removal stands. */
  onDismiss: () => void;
  /**
   * True while the countdown must wait: from the moment the pill appears until the visitor moves on
   * (a pointer move or press, or focus leaving the pill), and while it is hovered or holds focus.
   */
  onPauseChange?: (paused: boolean) => void;
  /** How long the ring takes to drain; the same value as the provider's timer. */
  durationMs?: number;
  className?: string;
}

const RING_SIZE = 18;
const RING_RADIUS = 7;
const RING_CENTER = RING_SIZE / 2;

const ON_DARK_BUTTON =
  "inline-flex min-h-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150 " +
  "hover:bg-white/10 active:bg-white/20 focus-visible:outline-sun-500";

export function UndoPill({
  message,
  undoLabel = "Undo",
  onUndo,
  onDismiss,
  onPauseChange,
  durationMs = 8000,
  className,
}: UndoPillProps) {
  const hovered = useRef(false);
  const focused = useRef(false);
  // Held from the start: the countdown waits until the visitor is seen to move on (WCAG 2.2.1).
  const waiting = useRef(true);
  // What the provider was last told; it starts counting, so the first sync holds it.
  const pausedRef = useRef(false);
  // Mirrors the pause into render so the ring stops and its track brightens.
  const [paused, setPaused] = useState(true);
  // Where focus was before it entered the pill, to give it back on dismiss.
  const cameFrom = useRef<HTMLElement | null>(null);

  const syncPaused = useCallback(() => {
    const next = hovered.current || focused.current || waiting.current;
    if (next === pausedRef.current) return;
    pausedRef.current = next;
    setPaused(next);
    onPauseChange?.(next);
  }, [onPauseChange]);

  useEffect(() => {
    syncPaused();
    // A pointer that really moves (a layout shift under a resting mouse has no movement) or a press
    // anywhere means the visitor has moved on: the countdown starts. Keyboard and screen-reader use
    // makes neither, so for them the offer waits.
    const release = (event: PointerEvent) => {
      if (!waiting.current) return;
      if (event.type === "pointermove" && event.movementX === 0 && event.movementY === 0) return;
      waiting.current = false;
      syncPaused();
    };
    window.addEventListener("pointermove", release);
    window.addEventListener("pointerdown", release);
    return () => {
      window.removeEventListener("pointermove", release);
      window.removeEventListener("pointerdown", release);
    };
  }, [syncPaused]);

  // Dismissing removes the focused button with the pill: give focus back first, never to <body>.
  const dismiss = () => {
    if (focused.current) focusOrMain(cameFrom.current);
    onDismiss();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    dismiss();
  };

  return (
    <div
      data-undo-pill=""
      onPointerEnter={() => {
        hovered.current = true;
        syncPaused();
      }}
      onPointerLeave={() => {
        hovered.current = false;
        syncPaused();
      }}
      onFocus={(event) => {
        if (!focused.current) {
          const from = event.relatedTarget;
          cameFrom.current = from instanceof HTMLElement && !event.currentTarget.contains(from) ? from : null;
        }
        focused.current = true;
        syncPaused();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focused.current = false;
          // The visitor reached the offer and left it: from now on it counts down.
          waiting.current = false;
          syncPaused();
        }
      }}
      onKeyDown={onKeyDown}
      className={cn(
        "pointer-events-auto inline-flex max-w-full select-none items-center gap-2 rounded-full bg-ink-900 py-0.5 pl-3.5 pr-0.5 text-sm text-white shadow-[var(--shadow-pop)]",
        "motion-safe:animate-[rise_280ms_var(--ease-out-soft)_both]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="relative inline-flex shrink-0 items-center justify-center motion-reduce:hidden"
        style={{ width: RING_SIZE, height: RING_SIZE }}
      >
        <svg viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} width={RING_SIZE} height={RING_SIZE} className="-rotate-90">
          <circle
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={2}
            className={cn("transition-[stroke] duration-200", paused ? "stroke-white/45" : "stroke-white/25")}
          />
          <circle
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={2}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray="1"
            className="stroke-white"
            style={{
              animation: `undo-ring ${durationMs}ms linear both`,
              animationPlayState: paused ? "paused" : "running",
            }}
          />
        </svg>
      </span>

      <span className="min-w-0 py-2">{message}</span>

      <span aria-hidden="true" className="h-1 w-1 shrink-0 rounded-full bg-white/30" />

      <button
        type="button"
        onClick={onUndo}
        aria-label={`${undoLabel}: ${message}`}
        aria-keyshortcuts={UNDO_ARIA_KEYSHORTCUTS}
        className={cn(ON_DARK_BUTTON, "px-3 font-bold underline-offset-2 hover:underline focus-visible:underline")}
      >
        {undoLabel}
      </button>
      <button type="button" onClick={dismiss} className={cn(ON_DARK_BUTTON, "w-11 text-white/80 hover:text-white")}>
        <X className="h-4 w-4" aria-hidden="true" />
        <span className="sr-only">Dismiss</span>
      </button>
    </div>
  );
}
