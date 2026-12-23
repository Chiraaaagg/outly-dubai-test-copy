import type { ReactNode } from "react";
import { Breadcrumbs, type Crumb } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

/**
 * Compact page header for the discovery lists: category, collection and the
 * full catalogue (frontend review 140, FR-30, FR-22; preview P03, P04, P08;
 * plan 11 B5-2).
 *
 * On sand, no photo and no text over a scrim: breadcrumb, H1, an optional
 * summary of at most two lines with "Read more" as a native disclosure
 * (`<details>`, no client code), an optional count line, then whatever the
 * page puts under it (the jump chips on `/activities`). Kept short so the
 * grid starts in the first screen at 375px.
 *
 * Nothing renders for copy that is missing: a summary with no letters in it
 * (a stored "." for example) is left out, so the header never prints a lone
 * full stop.
 */

/** Longer than this, the summary may run past two lines on a 375px phone and gets "Read more". */
export const SUMMARY_CLAMP_CHARS = 90;
/** Up to this length the summary fits two lines from `sm` up, so the toggle is hidden there. */
export const SUMMARY_FITS_FROM_SM_CHARS = 120;

/** True when the text says something: at least one letter, not only punctuation or spaces. */
export function hasCopy(text: string | null | undefined): text is string {
  return typeof text === "string" && /\p{L}/u.test(text);
}

/**
 * The first sentence of a block of copy, trimmed; "" when the copy is empty
 * or has no letters. A sentence ends at ".", "!" or "?" followed by a space
 * and a capital letter, a digit or an opening quote.
 */
export function summarySentence(text: string | null | undefined): string {
  if (!hasCopy(text)) return "";
  const trimmed = text.trim().replace(/\s+/g, " ");
  const [first] = trimmed.split(/(?<=[.!?])\s+(?=[\p{Lu}\d"“‘'])/u);
  return hasCopy(first) ? first.trim() : "";
}

/** True when `text` holds more than its first sentence (so a separate "About" section adds something). */
export function hasMoreThanSummary(text: string | null | undefined): boolean {
  if (!hasCopy(text)) return false;
  const all = text.trim().replace(/\s+/g, " ");
  return all.length > summarySentence(all).length;
}

export function CategoryHeader({
  crumbs,
  title,
  summary,
  count,
  children,
  className,
}: {
  crumbs: Crumb[];
  title: string;
  /** One sentence or two. Clamped to two lines with "Read more" when long; left out when it has no letters. */
  summary?: string;
  /** A count line, for example "39 experiences". */
  count?: string;
  children?: ReactNode;
  className?: string;
}) {
  const text = hasCopy(summary) ? summary.trim() : "";
  const long = text.length > SUMMARY_CLAMP_CHARS;
  const fitsFromSm = text.length <= SUMMARY_FITS_FROM_SM_CHARS;

  return (
    <header className={cn("border-b border-ink-200 bg-sand", className)}>
      <div className="container-page pb-5 pt-4 sm:pb-7 sm:pt-6">
        <Breadcrumbs items={crumbs} className="mb-2" />
        <h1 className="max-w-3xl text-[1.75rem] leading-tight sm:text-4xl">{title}</h1>

        {text ? (
          <div className="group/summary mt-2 max-w-[68ch]">
            <p
              className={cn(
                "text-[0.975rem] leading-relaxed text-ink-700",
                long && "line-clamp-2 group-has-[[open]]/summary:line-clamp-none",
                long && fitsFromSm && "sm:line-clamp-none",
              )}
            >
              {text}
            </p>
            {long ? (
              // Native disclosure: opening it lifts the two-line clamp on the text above. The full
              // text is always in the DOM, so a screen reader reads all of it either way.
              <details className={cn("group/more", fitsFromSm && "sm:hidden")}>
                <summary className="-ml-0.5 inline-flex min-h-11 cursor-pointer list-none items-center rounded px-0.5 text-sm font-semibold text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900 [&::-webkit-details-marker]:hidden">
                  <span className="group-open/more:hidden">Read more</span>
                  <span className="hidden group-open/more:inline">Show less</span>
                </summary>
              </details>
            ) : null}
          </div>
        ) : null}

        {count ? (
          // Under "Read more" the toggle's 44px row is the gap; where the toggle is hidden, a normal gap.
          <p className={cn("text-sm text-ink-600 tnum", !long ? "mt-2" : fitsFromSm ? "mt-0 sm:mt-2" : "mt-0")}>{count}</p>
        ) : null}

        {children}
      </div>
    </header>
  );
}
