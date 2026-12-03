"use client";

/*
 * Underline Tabs with Icons (p-tabs-9), imported from 21st.dev.
 * Author: coss.com. Source: https://21st.dev/@coss.com/components/p-tabs-9
 * (demo id 29421, component id 15731), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 29421).
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the listing.
 * Unedited reference copy: docs/21st-dev/vendor/p-tabs-9-coss.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 7, package B7-2; plan 11,
 * owner pick 29, used as page links):
 *   - the source's helper `p-tabs-9-utils/tabs` (Tabs, TabsList
 *     variant="underline", TabsTab, TabsPanel) did not arrive with the
 *     retrieval; it is rebuilt here at its minimum: a bordered row of items,
 *     each an icon above its label, the current one underlined;
 *   - the tabs are page links, so tab semantics (tablist, tab, tabpanel,
 *     roving tabindex, arrow keys) are replaced by a `nav` named by `label`
 *     holding a list of links; the current page's link carries
 *     `aria-current="page"` and Tab moves through the links as usual;
 *   - no panels: each link loads its own page;
 *   - kept from the source: the 16px icons, `aria-hidden` and at 60% opacity,
 *     above the label with a 6px gap; the underline variant on a bottom
 *     border;
 *   - the underline is a 2px ink-900 bottom border on the current link (the
 *     source's indicator and its motion lived in the missing helper); colour
 *     only changes with `motion-safe:`;
 *   - every link is at least 44px tall; labels never wrap;
 *   - the row scrolls sideways on phones (no scrollbar shown) and on mount
 *     scrolls itself so the current link is fully in view, with no page
 *     scroll and no smooth scrolling (`revealScrollLeft`, pure and tested);
 *   - an optional `end` slot sits last in the list, pushed to the right
 *     (account: "Sign out");
 *   - `py-[calc(--spacing(2)-1px)]` and `h-auto!` replaced by plain spacing
 *     classes; OUTLYY ink tokens and the site focus outline, drawn inside the
 *     item so the scrolling row does not clip it; no `dark:` classes; no new
 *     package (no Radix tabs).
 */

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface NavTabItem {
  href: string;
  label: string;
  /** Decorative icon shown above the label (rendered inside an `aria-hidden` wrapper). */
  icon?: ReactNode;
  /** True for the page the visitor is on: marked with `aria-current="page"`. */
  current?: boolean;
}

/** Item and visible window of the scrolling row, in the row's own pixels. */
export interface RevealBox {
  /** Item start, measured from the start of the scrollable content. */
  left: number;
  width: number;
}
export interface RevealView {
  scrollLeft: number;
  width: number;
}

/**
 * Where the row must scroll so the item is fully in view with `pad` pixels of
 * room, or null when it already is. Never negative.
 */
export function revealScrollLeft(item: RevealBox, view: RevealView, pad = 16): number | null {
  const start = item.left - pad;
  const end = item.left + item.width + pad;
  const viewEnd = view.scrollLeft + view.width;
  if (start >= view.scrollLeft && end <= viewEnd) return null;
  if (start < view.scrollLeft || item.width + 2 * pad > view.width) return Math.max(0, start);
  return Math.max(0, end - view.width);
}

/** Classes shared by the links and anything placed in the `end` slot, so they line up. */
export const NAV_TAB_ITEM_CLASS =
  "flex min-h-11 flex-col items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold motion-safe:transition-colors focus-visible:outline-offset-[-3px]";

export function NavTabs({
  label,
  items,
  end,
  className,
}: {
  /** Names the navigation landmark, e.g. "Account". */
  label: string;
  items: NavTabItem[];
  /** Last item in the row, pushed to the right (a sign-out button, for example). */
  end?: ReactNode;
  className?: string;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const currentHref = items.find((i) => i.current)?.href;

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el) return;
    const target = revealScrollLeft(
      { left: el.offsetLeft, width: el.offsetWidth },
      { scrollLeft: list.scrollLeft, width: list.clientWidth },
    );
    if (target !== null) list.scrollLeft = target;
  }, [currentHref]);

  return (
    <nav aria-label={label} className={cn("border-b border-ink-200", className)}>
      <ul ref={listRef} className="no-scrollbar relative -mb-px flex gap-1 overflow-x-auto">
        {items.map((item) => (
          <li key={item.href} className="flex shrink-0">
            <Link
              href={item.href}
              aria-current={item.current ? "page" : undefined}
              className={cn(
                NAV_TAB_ITEM_CLASS,
                item.current
                  ? "border-ink-900 text-ink-900"
                  : "border-transparent text-ink-700 hover:border-ink-300 hover:text-ink-900",
              )}
            >
              {item.icon ? (
                <span aria-hidden="true" className="flex size-4 items-center justify-center opacity-60 [&_svg]:size-4">
                  {item.icon}
                </span>
              ) : null}
              {item.label}
            </Link>
          </li>
        ))}
        {end ? <li className="ml-auto flex shrink-0 pl-2">{end}</li> : null}
      </ul>
    </nav>
  );
}
