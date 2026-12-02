"use client";

/**
 * Accordion / FAQ: one answer open at a time.
 *
 * Adapted from "Single Open Accordion" by ibrandify (21st.dev demo id 37545,
 * component id 21021, https://21st.dev/@ibrandify/components/single-open-accordion),
 * retrieved 2 Dec 2026 through the connected 21st.dev MCP. Licence: 21st.dev,
 * owner's Pro licence; no separate licence line on the listing. Verbatim copy:
 * docs/21st-dev/vendor/single-open-accordion-ibrandify.tsx.txt. Frontend review
 * 140, package F-2, owner pick 27 (one open at a time, chosen over multi-open):
 *
 *  - Kept from the author: one item open at a time (opening one closes the
 *    other), button + `aria-expanded` + `aria-controls` inside a heading, ids
 *    from `useId`, ArrowUp / ArrowDown / Home / End between the questions, the
 *    plus icon on the right.
 *  - Removed: the wrapper card with its "Good to know" kicker, `h2` title and
 *    description (pages own their headings), the category pill, the
 *    "No questions available." text, shadcn colour tokens.
 *  - Changed: no `role="region"` on the panels (contract 1.5); a closed panel
 *    is `hidden` (the author's `grid-rows-[0fr] opacity-0` left links inside
 *    closed answers focusable), upgraded after mount to `hidden="until-found"`
 *    so find-in-page opens the matching answer; closed answers stay in the
 *    server HTML for the FAQPage JSON-LD and search engines; the plus no
 *    longer rotates, it becomes a minus (colour change only, so nothing moves
 *    under reduced motion); 44px triggers; OUTLYY tokens and focus outline;
 *    heading level set by the caller (default `h3`).
 *  - Added: `linkable` gives each question a stable id built from its text and
 *    a "link to this question" anchor; the item named in the URL hash opens on
 *    load and on `hashchange`. `idPrefix` names those ids (default "faq"), so
 *    two linkable lists on one page do not collide.
 *
 * Every item is rendered, in order, with nothing dropped: the FAQPage JSON-LD
 * a page builds from the same array always has the same count as the page.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Link2, Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Faq } from "@/lib/types";

/** Stable, URL-safe ids for each question: `${prefix}-${slug}`, deduplicated in order. */
export function faqAnchorIds(items: readonly Faq[], prefix = "faq"): string[] {
  const seen = new Map<string, number>();
  return items.map((item, i) => {
    const slug =
      item.q
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60)
        .replace(/-+$/, "") || String(i + 1);
    const n = (seen.get(slug) ?? 0) + 1;
    seen.set(slug, n);
    return `${prefix}-${n === 1 ? slug : `${slug}-${n}`}`;
  });
}

/** Index of the item a URL hash names, or -1. Accepts "#id", "id" and encoded hashes. */
export function faqIndexForHash(hash: string, anchorIds: readonly string[]): number {
  let id = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!id) return -1;
  try {
    id = decodeURIComponent(id);
  } catch {
    // A malformed escape: compare the raw text.
  }
  return anchorIds.indexOf(id);
}

/** Which question the arrow keys move focus to, or -1 for a key the list does not handle. */
export function nextTriggerIndex(key: string, index: number, count: number): number {
  if (count < 1) return -1;
  switch (key) {
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return -1;
  }
}

/** Trigger classes (exported for the unit test): 44px minimum, colour change only. */
export const ACCORDION_TRIGGER_CLASS =
  "flex min-h-11 w-full items-center justify-between gap-4 px-4 py-4 text-left text-[0.975rem] font-bold text-ink-900 transition-colors hover:bg-shell/70 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink-800 sm:px-5";

export function Accordion({
  items,
  defaultOpen = 0,
  className,
  onToggle,
  linkable = false,
  idPrefix = "faq",
  headingLevel = 3,
}: {
  items: Faq[];
  /** Index open on first render, or -1 for all closed. */
  defaultOpen?: number;
  className?: string;
  onToggle?: (question: string, open: boolean) => void;
  /** Give each question a stable id and a link to it; the item named in the URL hash opens. */
  linkable?: boolean;
  /** Prefix of the question ids when `linkable` (default "faq"). */
  idPrefix?: string;
  /** Level of the heading around each question (default 3). */
  headingLevel?: 2 | 3 | 4;
}) {
  const [open, setOpen] = useState<number>(defaultOpen);
  const baseId = useId();
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const panels = useRef<(HTMLDivElement | null)[]>([]);
  const anchorIds = linkable ? faqAnchorIds(items, idPrefix) : [];
  const anchorKey = anchorIds.join(" ");
  const Heading = `h${headingLevel}` as "h3";

  // Open the question the URL names, on load and whenever the hash changes.
  useEffect(() => {
    if (!anchorKey) return;
    const ids = anchorKey.split(" ");
    const fromHash = () => {
      const i = faqIndexForHash(window.location.hash, ids);
      if (i >= 0) setOpen(i);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [anchorKey]);

  // Progressive enhancement: closed answers become `hidden="until-found"`, so
  // the browser's find-in-page can reveal them; the match then opens that item.
  // React renders plain `hidden` (it has no "until-found" value), which is what
  // the server HTML and browsers without support keep.
  useEffect(() => {
    const cleanups: (() => void)[] = [];
    panels.current.forEach((el, i) => {
      if (!el) return;
      if (i !== open) el.setAttribute("hidden", "until-found");
      const onMatch = () => setOpen(i);
      el.addEventListener("beforematch", onMatch);
      cleanups.push(() => el.removeEventListener("beforematch", onMatch));
    });
    return () => cleanups.forEach((fn) => fn());
  }, [open, items.length]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = nextTriggerIndex(event.key, index, items.length);
    if (next < 0) return;
    event.preventDefault();
    triggers.current[next]?.focus();
  };

  return (
    <div className={cn("divide-y divide-ink-200 overflow-hidden rounded-[var(--radius-card)] border border-ink-200 bg-paper", className)}>
      {items.map((item, i) => {
        const isOpen = open === i;
        const panelId = `${baseId}-panel-${i}`;
        const buttonId = `${baseId}-button-${i}`;
        const anchorId = linkable ? anchorIds[i] : undefined;
        return (
          <div key={`${i}-${item.q}`} id={anchorId} className={anchorId ? "scroll-mt-(--header-offset)" : undefined}>
            <div className="flex items-stretch">
              <Heading className="min-w-0 flex-1">
                <button
                  ref={(el) => {
                    triggers.current[i] = el;
                  }}
                  id={buttonId}
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => {
                    const next = isOpen ? -1 : i;
                    setOpen(next);
                    onToggle?.(item.q, next === i);
                  }}
                  onKeyDown={(e) => onKeyDown(e, i)}
                  className={ACCORDION_TRIGGER_CLASS}
                >
                  <span>{item.q}</span>
                  {isOpen ? (
                    <Minus aria-hidden="true" className="h-5 w-5 shrink-0 text-ink-500" />
                  ) : (
                    <Plus aria-hidden="true" className="h-5 w-5 shrink-0 text-ink-500" />
                  )}
                </button>
              </Heading>
              {anchorId && (
                <a
                  href={`#${anchorId}`}
                  onClick={() => setOpen(i)}
                  aria-label={`Link to this question: ${item.q}`}
                  className="flex w-11 shrink-0 items-center justify-center text-ink-500 transition-colors hover:bg-shell/70 hover:text-ink-800 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink-800"
                >
                  <Link2 aria-hidden="true" className="h-4 w-4" />
                </a>
              )}
            </div>
            <div
              ref={(el) => {
                panels.current[i] = el;
              }}
              id={panelId}
              hidden={!isOpen}
              className="px-4 pb-4 text-[0.95rem] leading-relaxed text-ink-600 sm:px-5"
            >
              {item.a}
            </div>
          </div>
        );
      })}
    </div>
  );
}
