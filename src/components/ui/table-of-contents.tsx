"use client";

/*
 * Table Of Contents, imported from 21st.dev.
 * Author: vamsiy78. Source: https://21st.dev/@vamsiy78/components/table-of-contents
 * (demo id 47268, component id 27297), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 47268). The source's first line
 * credits "Ballmac UI" (ui.ballmac.com); that site's licence was not read.
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the listing.
 * Unedited reference copy: docs/21st-dev/vendor/table-of-contents-vamsiy78.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 7, package B7-1, pick 32):
 *   - structure kept: a `nav` named by its title, a bordered list of real
 *     `#id` links, `aria-current="location"` on the section in view, the
 *     author's sliding indicator through `motion/react` `layoutId`, indent by
 *     heading level;
 *   - the three helper files the retrieval did not include are replaced here:
 *     `useScrollSpy` is a small scroll listener (one measurement per frame,
 *     passive) over the pure `activeTocId`; `scrollToId` is dropped in favour
 *     of the browser's own `#id` jump, so the page's `scroll-margin`, the
 *     global smooth scrolling and its reduced-motion override all apply and
 *     the URL hash updates without `history.replaceState`; `spring.snappy` is
 *     the motion budget's 160ms `cubic-bezier(0.32,0.72,0,1)`, instant under
 *     reduced motion; `useMessages` (i18n) is dropped, the title is a prop;
 *   - items are always passed in: the author's auto-collect, which wrote ids
 *     onto page headings, is removed so no id can clash;
 *   - below `lg` the list folds into a 44px "Contents" button with
 *     `aria-expanded` (plan 11, B7-1: collapsed on phones); it folds again
 *     when a link is chosen; from `lg` the list is always shown;
 *   - links are at least 44px tall; the title is sentence case, not the
 *     author's uppercase tracking (kicker rule); OUTLYY ink tokens, the
 *     site's focus outline, no `dark:` classes; no rotation (the button's
 *     chevron swaps instead of turning).
 */

import * as React from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export interface TocItem {
  /** The id of the section or heading in the page. */
  id: string;
  /** Text of the link. */
  title: string;
  /** Heading level (2 = top level, 3 = indented, and so on). */
  level?: number;
}

export interface TableOfContentsProps extends Omit<React.ComponentProps<"nav">, "children" | "title"> {
  items: TocItem[];
  /** Title above the list, the phone button's label, and the accessible name of the navigation. */
  title?: string;
  /** Pixels reserved at the top for the sticky header; a section counts as reached when its top passes this line. */
  offset?: number;
  /** Below `lg`, fold the list behind a "Contents" button. Default true. */
  collapsible?: boolean;
  /** Called when the reader chooses a link. */
  onNavigate?: (id: string) => void;
}

/** The motion budget's ease (preview spec): 160ms, instant under reduced motion. */
const INDICATOR_EASE = [0.32, 0.72, 0, 1] as const;

/**
 * The section in view: the last one whose top has passed the offset line, or
 * the last one when the page is scrolled to the bottom (short closing sections
 * never reach the line). `null` before the first section is reached.
 * `positions` are in page order.
 */
export function activeTocId(positions: readonly { id: string; top: number }[], offset: number, atBottom = false): string | null {
  if (!positions.length) return null;
  if (atBottom) return positions[positions.length - 1].id;
  let active: string | null = null;
  for (const p of positions) {
    if (p.top - offset <= 1) active = p.id;
    else break;
  }
  return active;
}

function useScrollSpy(ids: readonly string[], offset: number): string | null {
  const [active, setActive] = React.useState<string | null>(null);
  const key = ids.join("\n");

  React.useEffect(() => {
    const list = key ? key.split("\n") : [];
    if (!list.length) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const positions = list.flatMap((id) => {
        const el = document.getElementById(id);
        return el ? [{ id, top: el.getBoundingClientRect().top }] : [];
      });
      const doc = document.documentElement;
      const atBottom = window.innerHeight + window.scrollY >= doc.scrollHeight - 2;
      setActive(activeTocId(positions, offset, atBottom));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [key, offset]);

  return active;
}

export function TableOfContents({
  items,
  title = "Contents",
  offset = 128,
  collapsible = true,
  onNavigate,
  className,
  ...props
}: TableOfContentsProps) {
  const reduce = useReducedMotion();
  const uid = React.useId();
  const indicatorId = `toc-${uid}`;
  const listId = `toc-list-${uid}`;
  const [open, setOpen] = React.useState(false);
  const ids = React.useMemo(() => items.map((i) => i.id), [items]);
  const active = useScrollSpy(ids, offset);

  if (!items.length) return null;
  const base = Math.min(...items.map((i) => i.level ?? 2));
  const Chevron = open ? ChevronUp : ChevronDown;

  return (
    <nav aria-label={title} data-slot="table-of-contents" className={cn("text-sm", className)} {...props}>
      {collapsible && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-ink-200 bg-paper px-4 text-left font-semibold text-ink-900 lg:hidden"
        >
          {title}
          <Chevron className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      )}
      <p className={cn("mb-2 font-semibold text-ink-900", collapsible && "hidden lg:block")}>{title}</p>
      <ul
        id={listId}
        className={cn(
          "relative grid gap-0.5 border-s border-ink-200",
          collapsible && "mt-2 lg:mt-0",
          collapsible && !open && "hidden lg:grid",
        )}
      >
        {items.map((item) => {
          const isActive = item.id === active;
          return (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                aria-current={isActive ? "location" : undefined}
                data-active={isActive || undefined}
                onClick={() => {
                  setOpen(false);
                  onNavigate?.(item.id);
                }}
                style={{ paddingInlineStart: `${0.75 + ((item.level ?? 2) - base) * 0.75}rem` }}
                className="relative -ms-px flex min-h-11 items-center py-2 pe-2 leading-snug text-ink-700 hover:text-ink-900 hover:underline hover:underline-offset-2 data-[active]:font-semibold data-[active]:text-ink-900"
              >
                {isActive && (
                  <motion.span
                    layoutId={indicatorId}
                    aria-hidden="true"
                    className="absolute inset-y-2 start-0 w-0.5 rounded-full bg-sun-500"
                    transition={reduce ? { duration: 0 } : { duration: 0.16, ease: INDICATOR_EASE }}
                  />
                )}
                {item.title}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export default TableOfContents;
