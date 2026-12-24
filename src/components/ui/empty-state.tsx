/*
 * Empty State, imported from 21st.dev.
 * Author: wensity. Source: https://21st.dev/@wensity/components/empty-state
 * (demo id 27575, component id 14058), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 27575).
 * Licence: 21st.dev, owner's Pro licence; no licence field in the get_component
 * result (the listing page itself was not read).
 * Unedited reference copy: docs/21st-dev/vendor/empty-state-wensity.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 2, package B2-0; plan doc 10
 * section 5, owner change 7):
 *   - structure kept: one centred column, plain (no box), the art slot first,
 *     then the heading and a short line, then a centred, wrapping action row;
 *     the source's icon frame (`EmptyStateIllustration`, a bordered square)
 *     kept for callers that pass an icon and no illustration;
 *   - props are OUTLYY's existing ones, unchanged (`title`, `body`, `action`,
 *     `secondary`, `icon`, `illustration`, `headingAs`) plus the source's
 *     `className`; the source's `description` is `body`, its `footer` slot is
 *     `secondary`, shown in the same action row as before;
 *   - the art slot takes the brand illustration
 *     (`/brand/empty/outlyy-empty-<name>.svg`, `alt=""`, intrinsic 320 x 200
 *     kept so nothing shifts), capped at 200px wide on phones and 320px from
 *     `sm`;
 *   - the heading is a real heading at the level passed in (h3 by default),
 *     not the source's `<p>`; its `text-lg` class is pinned by the checkout
 *     tests, so it stays;
 *   - column width 520px (preview `.empty`), body text ink-700;
 *   - `framer-motion` (not installed) removed: the art's entrance (opacity and
 *     a 0.92 scale on a near-critically damped spring) is the existing
 *     `pop-in` keyframe (0.94 scale) on `--ease-out-soft` over 280ms, as CSS,
 *     `motion-safe` only. No client directive: the component stays a server
 *     component and adds no motion code to any page;
 *   - `data-wensity-primitive` and the `--primitive-*` / `--foreground`
 *     variables replaced by OUTLYY tokens; no `dark:` classes; the source draws
 *     no button of its own (callers pass `Button` / `ButtonLink`).
 */
import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/** The brand pack's empty-state illustrations (brand/10-empty-states). */
export type EmptyIllustration =
  | "saved"
  | "bookings"
  | "inquiries"
  | "search"
  | "filters"
  | "cart"
  | "offline"
  | "notifications";

export function EmptyState({
  title,
  body,
  action,
  secondary,
  icon,
  illustration,
  headingAs: Heading = "h3",
  className,
}: {
  title: string;
  body: string;
  action?: ReactNode;
  secondary?: ReactNode;
  icon?: ReactNode;
  /** The title's heading level: h3 by default; h1 where the empty state is the page's only content. */
  headingAs?: "h1" | "h2" | "h3";
  /**
   * Brand illustration to show instead of the icon frame. Decorative
   * (`alt=""`): the heading and body already carry the meaning. Fixed
   * intrinsic size so it reserves its space and never shifts the layout.
   */
  illustration?: EmptyIllustration;
  className?: string;
}) {
  return (
    <div className={cn("mx-auto flex max-w-[520px] flex-col items-center gap-4 px-4 py-8 text-center", className)}>
      <div className="w-full motion-safe:animate-[pop-in_280ms_var(--ease-out-soft)_both]">
        {illustration ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/brand/empty/outlyy-empty-${illustration}.svg`}
            alt=""
            width={320}
            height={200}
            loading="lazy"
            decoding="async"
            className="mx-auto h-auto w-full max-w-[200px] sm:max-w-[320px]"
          />
        ) : (
          <div
            className="mx-auto flex size-16 items-center justify-center rounded-[var(--radius-control)] border border-ink-200 bg-paper text-ink-600"
            aria-hidden="true"
          >
            {icon ?? <Info className="h-6 w-6" />}
          </div>
        )}
      </div>
      <div className="flex flex-col items-center gap-1.5">
        <Heading className="text-lg">{title}</Heading>
        <p className="max-w-md text-sm leading-relaxed text-ink-700">{body}</p>
      </div>
      {(action || secondary) && (
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {action}
          {secondary}
        </div>
      )}
    </div>
  );
}
