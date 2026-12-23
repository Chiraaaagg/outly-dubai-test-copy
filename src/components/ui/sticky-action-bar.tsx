"use client";

/**
 * StickyActionBar — the one bar fixed to the bottom of a page: a short summary
 * on the left and one primary action on the right.
 *
 * Adapted from "Bottom Menu" by 0xUrvish (21st.dev demo id 10458, component id
 * 7158, https://21st.dev/@0xUrvish/components/bottom-menu), retrieved 2 Dec 2026
 * through the connected 21st.dev MCP. Licence: 21st.dev, owner's Pro licence; no
 * separate licence line on the listing. Verbatim copy:
 * docs/21st-dev/vendor/bottom-menu-0xurvish.tsx.txt. Frontend review 140,
 * package F-1, owner pick 19, repurposed as a summary + one-button bar:
 *
 *  - Kept from the author: the bar shell (one bordered row of controls on the
 *    page's surface, fixed to the bottom) and its show / hide motion.
 *  - Removed with the repurpose: the five icon-only buttons, the submenus, the
 *    off-screen measuring copy and `react-use-measure`, the `@hugeicons/*`
 *    icons (none installed), `motion/react` (a CSS transition does the one
 *    show / hide), the backdrop blur and the blur crossfades.
 *  - Added: a named region; full width, paper, `--shadow-sticky`, 68px plus the
 *    safe-area inset; hidden means `inert` and out of view; show / hide is
 *    240ms in / 160ms out on cubic-bezier(0.32,0.72,0,1), the slide only under
 *    `motion-safe:`, a fade under reduced motion; the bar publishes its height
 *    as `--sticky-bar-h` on `<html>` and sets `data-sticky-bar` there while it
 *    is shown, so `scroll-padding-bottom` (globals.css) keeps a focused field
 *    clear of it and the floating WhatsApp button and cookie banner can step
 *    aside.
 *
 * One bar per page. The caller owns when it shows (`visible`), for instance
 * false while the in-page booking action is on screen.
 */

import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export const STICKY_BAR_HEIGHT_VAR = "--sticky-bar-h";
export const STICKY_BAR_ATTR = "data-sticky-bar";

/** The parts of `document.documentElement` the publisher touches (structural, for the unit test). */
export interface StickyBarRoot {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/**
 * Publishes the bar's height on the root. A hidden bar, or one with no height
 * (hidden by a breakpoint class), publishes 0 and clears the attribute.
 */
export function publishStickyBar(root: StickyBarRoot, visible: boolean, height: number): void {
  const px = visible && height > 0 ? Math.ceil(height) : 0;
  root.style.setProperty(STICKY_BAR_HEIGHT_VAR, `${px}px`);
  if (px > 0) root.setAttribute(STICKY_BAR_ATTR, "");
  else root.removeAttribute(STICKY_BAR_ATTR);
}

/** Removes everything the bar published (on unmount). */
export function clearStickyBar(root: StickyBarRoot): void {
  root.style.removeProperty(STICKY_BAR_HEIGHT_VAR);
  root.removeAttribute(STICKY_BAR_ATTR);
}

/** Classes of the bar in each state (exported for the unit test). */
export function stickyBarClasses(visible: boolean): string {
  return cn(
    "fixed inset-x-0 bottom-0 z-40 border-t border-ink-200 bg-paper pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-sticky)]",
    "transition-[transform,opacity] ease-[cubic-bezier(0.32,0.72,0,1)]",
    visible
      ? "opacity-100 duration-[240ms]"
      : "pointer-events-none opacity-0 duration-[160ms] motion-safe:[transform:translateY(100%)]",
  );
}

export function StickyActionBar({
  label,
  visible = true,
  summary,
  action,
  className,
}: {
  /** Names the region, e.g. "Book this experience". */
  label: string;
  /** Default true. False: out of view, `inert`, height published as 0. */
  visible?: boolean;
  /** Left side, at most two short lines. */
  summary?: ReactNode;
  /** Right side: one primary `Button` or `ButtonLink`. */
  action: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const measure = () => publishStickyBar(root, visible, el.getBoundingClientRect().height);
    measure();
    const observer = visible && typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [visible]);

  useEffect(() => () => clearStickyBar(document.documentElement), []);

  return (
    <div
      ref={ref}
      role="region"
      aria-label={label}
      inert={!visible}
      data-visible={visible ? "true" : "false"}
      className={cn(stickyBarClasses(visible), className)}
    >
      <div className="mx-auto flex min-h-[68px] w-full max-w-7xl items-center gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">{summary}</div>
        <div className="shrink-0">{action}</div>
      </div>
    </div>
  );
}
