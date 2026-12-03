"use client";

/*
 * Choice cards, imported from 21st.dev.
 * Author: felipemenezes098. Source:
 * https://21st.dev/@felipemenezes098/components/checkbox-08 (demo id 24928
 * "Default", component id 12162), retrieved 2 Dec 2026 through the connected
 * 21st.dev MCP (get_component 24928), with the shadcn checkbox registry file
 * it imports.
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the
 * listing (the get_component result carries no licence field; lead gate 2.0).
 * The shadcn checkbox registry file is shadcn/ui, MIT (THIRD-PARTY-NOTICES.md,
 * under Alert Dialog).
 * Unedited reference copy: docs/21st-dev/vendor/checkbox-08-felipemenezes098.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md
 * section 8.3. Frontend review 140, Batch 3, package B3-2, owner pick 17.
 *
 * Kept from the author: each choice a whole-card `<label>` holding a
 * horizontal row of title and description, the price, then the checkbox at
 * the trailing edge; cards stacked with a small gap; the shadcn checkbox
 * (Radix Checkbox with a lucide `Check` indicator).
 *
 * Adaptations for OUTLYY (build plan 11, B3-2; preview C6, P11):
 *   - `@radix-ui/react-checkbox` mapped to `Checkbox` from the installed
 *     `radix-ui` package (lead gate import map). The registry `checkbox.tsx`
 *     and the shadcn `Field` parts are not added as files: their markup is
 *     inlined here, so there is no second checkbox in the repository.
 *   - The hard-coded `addons` array became props, controlled by the caller
 *     (`checked`, `onCheckedChange`); the demo's `$…/mo` prices and its
 *     "24/7 … 1h response SLA" copy dropped.
 *   - Price slot then unit: the extra prints its price and then "per guest" or
 *     "per booking" (`extraUnitLabel`), or "No extra charge" (`isFreeExtra`,
 *     `FREE_EXTRA_TEXT`) with no unit. The caller formats the amount; this
 *     card computes nothing.
 *   - The checkbox is named by the title and described by the price line and
 *     the description; the card shows the keyboard focus (the author ringed
 *     only the 16px box), 44px minimum height, OUTLYY's one selected style
 *     (ink-900 edge on shell), OUTLYY tokens, no `dark:`.
 *   - `ChoiceCardGroup` added: a `fieldset` named by its legend; with more
 *     than two choices it folds behind one 44px "Add extras (n)" button with
 *     `aria-expanded` (owner pick 17, preview C6), and opens by itself when a
 *     choice inside is already ticked (a restored cart line), so a ticked
 *     extra is never hidden on arrival. No motion.
 */

import { useId, useState, type ReactNode } from "react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { FREE_EXTRA_TEXT } from "@/lib/catalog/price-labels";
import { cn } from "@/lib/utils";

/** More than this many choices fold behind the "Add extras (n)" button (owner pick 17). */
export const CHOICES_SHOWN_OPEN = 2;

/** The toggle's words, or null when the choices are shown open (two or fewer). */
export function addExtrasLabel(count: number, shownOpen: number = CHOICES_SHOWN_OPEN): string | null {
  return count > shownOpen ? `Add extras (${count})` : null;
}

/** The card. Exported for the unit test. */
export const CHOICE_CARD_CLASS = cn(
  "flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border border-ink-200 bg-paper p-3",
  "transition-colors hover:border-ink-400",
  "has-[[data-state=checked]]:border-ink-900 has-[[data-state=checked]]:bg-shell",
  "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-800",
);

export const CHOICE_BOX_CLASS = cn(
  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-ink-400 bg-paper outline-none",
  "data-[state=checked]:border-ink-900 data-[state=checked]:bg-ink-900 data-[state=checked]:text-white",
  "disabled:cursor-not-allowed disabled:border-ink-300",
);

export function ChoiceCard({
  label,
  description,
  price,
  unit,
  free = false,
  checked,
  onCheckedChange,
  disabled = false,
  className,
}: {
  label: string;
  description?: ReactNode;
  /** The extra's price, already formatted (e.g. `<Amount money={...} />`). Ignored when `free`. */
  price?: ReactNode;
  /** Printed after the price: "per guest" or "per booking" (`extraUnitLabel`). */
  unit?: string;
  /** No charge: prints "No extra charge" and no unit (`isFreeExtra`). */
  free?: boolean;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  const showPrice = free || price != null;
  const describedBy = [showPrice ? `${id}-price` : null, description != null ? `${id}-desc` : null]
    .filter(Boolean)
    .join(" ");

  return (
    <label htmlFor={id} className={cn(CHOICE_CARD_CLASS, disabled && "cursor-not-allowed bg-shell", className)}>
      <span className="flex min-w-0 grow flex-col gap-0.5">
        <span id={`${id}-title`} className="text-sm font-bold text-ink-900">
          {label}
        </span>
        {description != null ? (
          <span id={`${id}-desc`} className="text-xs leading-snug text-ink-600">
            {description}
          </span>
        ) : null}
      </span>
      {showPrice ? (
        <span id={`${id}-price`} className="shrink-0 text-right text-sm tnum">
          {free ? (
            <span className="font-bold text-ink-900">{FREE_EXTRA_TEXT}</span>
          ) : (
            <>
              <span className="font-bold text-ink-900">{price}</span>
              {unit ? <span className="block text-xs text-ink-600 sm:inline sm:text-sm">{` ${unit}`}</span> : null}
            </>
          )}
        </span>
      ) : null}
      <CheckboxPrimitive.Root
        id={id}
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        disabled={disabled}
        aria-labelledby={`${id}-title`}
        aria-describedby={describedBy || undefined}
        className={CHOICE_BOX_CLASS}
      >
        <CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
          <Check aria-hidden="true" className="size-3.5" strokeWidth={3} />
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
    </label>
  );
}

export function ChoiceCardGroup({
  legend,
  count,
  selectedCount = 0,
  children,
  className,
}: {
  /** Names the group, e.g. "Optional extras". Visible when the choices are shown open. */
  legend: string;
  /** How many `ChoiceCard`s are inside; more than two fold behind "Add extras (n)". */
  count: number;
  /** How many are ticked now; a ticked choice opens the fold. */
  selectedCount?: number;
  children: ReactNode;
  className?: string;
}) {
  const panelId = useId();
  const toggle = addExtrasLabel(count);
  const [open, setOpen] = useState(selectedCount > 0);
  // A choice ticked from outside (a restored line) opens the fold, so it is never hidden on arrival.
  const [seenSelected, setSeenSelected] = useState(selectedCount);
  if (selectedCount !== seenSelected) {
    setSeenSelected(selectedCount);
    if (selectedCount > 0 && seenSelected === 0 && !open) setOpen(true);
  }
  const shown = toggle === null || open;

  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className={toggle === null ? "mb-2 text-sm font-bold text-ink-900" : "sr-only"}>{legend}</legend>
      {toggle !== null ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-control)] text-left text-sm font-bold text-ink-900 hover:text-ink-700 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800"
        >
          <span>
            {toggle}
            {/* Review N2: ticked extras stay counted when the group is folded. */}
            {selectedCount > 0 ? <span className="font-semibold text-ink-600">{` · ${selectedCount} added`}</span> : null}
          </span>
          {open ? (
            <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0" />
          ) : (
            <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" />
          )}
        </button>
      ) : null}
      <div id={panelId} hidden={!shown} className={cn("grid gap-2", toggle !== null && "mt-1")}>
        {children}
      </div>
    </fieldset>
  );
}
