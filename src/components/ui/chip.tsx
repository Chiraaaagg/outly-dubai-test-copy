/*
 * Chips with no animation: the shared chip classes, `ChipLink` and
 * `RemovableChip`. Part of the Chip Group import (kuratlielia, 21st.dev demo
 * id 35042); provenance, licence and adaptations are in the header of
 * `./chip-group.tsx`, and the import is recorded in THIRD-PARTY-NOTICES.md.
 *
 * Split out of `chip-group.tsx` (frontend review 140, independent review of
 * Batch 2, S-6): only the toggle chips' check mark animates, through
 * `motion/react`. The home quick chips, the search "Browse by category" row
 * and the category, collection, attraction and landing pages draw only
 * `ChipLink`, and the active-filter row only `RemovableChip`; importing them
 * from here keeps `motion` out of those pages. This file must not import
 * `motion` (pinned by `__tests__/chip.test.ts`).
 */
"use client";

import type { ReactNode } from "react";
import { X } from "lucide-react";
import { SiteLink } from "@/components/ui/site-link";
import { cn } from "@/lib/utils";

/** Shared chip box: 44px target, full radius, OUTLYY focus ring. */
export const CHIP =
  "inline-flex min-h-11 cursor-pointer select-none items-center whitespace-nowrap rounded-full border-[1.5px] px-4 " +
  "text-sm font-semibold no-underline motion-safe:transition-colors motion-safe:duration-150 " +
  "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800";
export const CHIP_OFF = "border-ink-300 bg-paper text-ink-900 hover:border-ink-900";
export const CHIP_ON = "border-ink-900 bg-ink-900 text-white hover:bg-ink-800";

/** Same look as an unselected chip, as a link: no check and no pressed state. */
export function ChipLink({
  href,
  children,
  onClick,
}: {
  href: string;
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <SiteLink href={href} onClick={onClick} className={cn(CHIP, CHIP_OFF)}>
      {children}
    </SiteLink>
  );
}

/** An applied filter: selected look, close icon, named "Remove filter: <label>" by the caller. */
export function RemovableChip({
  id,
  label,
  removeLabel,
  onRemove,
  display,
}: {
  /** So focus can be moved to this chip when the one before it is removed. */
  id?: string;
  label: string;
  removeLabel: string;
  onRemove: () => void;
  /** Drawn in place of `label` (for an amount with the Dirham sign). */
  display?: ReactNode;
}) {
  return (
    <button
      id={id}
      type="button"
      onClick={onRemove}
      aria-label={removeLabel}
      className={cn(CHIP, CHIP_ON, "gap-1.5 pr-3")}
    >
      <span>{display ?? label}</span>
      <X className="h-4 w-4 shrink-0" aria-hidden="true" />
    </button>
  );
}
