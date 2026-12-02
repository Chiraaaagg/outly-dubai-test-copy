"use client";

/*
 * Radio card, imported from 21st.dev.
 * Author: originui. Source: https://21st.dev/@originui/components/radio-group
 * (demo id 748 "Card with icon", component id 1375), retrieved 2 Dec 2026
 * through the connected 21st.dev MCP (get_component 748).
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the
 * listing (the get_component result carries no licence field; lead gate 2.0).
 * Unedited reference copy: docs/21st-dev/vendor/radio-group-originui.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md
 * section 8.2. Frontend review 140, Batch 3, package B3-2, owner pick 16.
 *
 * Kept from the author: Radix RadioGroup as the foundation (one tab stop,
 * arrow keys between options, disabled options skipped); each option a card
 * with the radio at the trailing edge (`order-1`) whose `after:absolute
 * after:inset-0` makes the whole card the target; a label tied to the radio
 * by `htmlFor` and the card's text tied by `aria-describedby`; the 6px dot
 * indicator; the checked card's edge drawn through `has-[[data-state=checked]]`.
 *
 * Adaptations for OUTLYY (build plan 11, B3-2; preview C6, P11):
 *   - `@radix-ui/react-radio-group` mapped to `RadioGroup` from the installed
 *     `radix-ui` package (lead gate import map). No new package.
 *   - Content as props: `label`, `description`, `note`, and a price slot
 *     (`price` node, then `unit` text) so an option prints its own price,
 *     "AED 139 per adult", or a private option's party price, "AED 620 for
 *     your 4 guests". The caller fills it from `optionPriceLabel`
 *     (`lib/catalog/price-labels.ts`); this card computes nothing.
 *   - `soldOut`: the words "Sold out" in place of the price, the radio
 *     disabled, the card on the shell ground; never shown by opacity alone.
 *   - The price, unit or "Sold out" line, the description and the note are
 *     read with the option (`aria-describedby`), not only seen.
 *   - The card shows the keyboard focus (the author ringed only the 16px dot),
 *     44px minimum height, OUTLYY's one selected style (ink-900 edge on
 *     shell), OUTLYY tokens for the author's shadcn tokens; no `dark:`.
 *   - The demo's card-brand SVGs (Mastercard, Visa, a fixed `clipPath` id)
 *     and its placeholder copy dropped. The group is named by a visible label
 *     on an id from `useId`. No motion (the author had none).
 */

import { useId, type ReactNode } from "react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/** Printed in place of the price on an option that cannot be chosen (preview C6, P12). */
export const SOLD_OUT_TEXT = "Sold out";

/** The card. Exported for the unit test. */
export const RADIO_CARD_CLASS = cn(
  "relative flex min-h-11 w-full items-start gap-3 rounded-[var(--radius-control)] border border-ink-200 bg-paper p-3",
  "transition-colors hover:border-ink-400",
  "has-[[data-state=checked]]:border-ink-900 has-[[data-state=checked]]:bg-shell",
  "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-800",
);

/** The radio: the author's dot, and its `after` layer spans the card so the whole card is the target. */
export const RADIO_DOT_CLASS = cn(
  "order-1 mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-ink-400 bg-paper outline-none",
  "after:absolute after:inset-0 after:rounded-[var(--radius-control)]",
  "data-[state=checked]:border-ink-900 data-[state=checked]:bg-ink-900 data-[state=checked]:text-white",
  "disabled:cursor-not-allowed disabled:border-ink-300",
);

/** The ids that describe a card's radio, in reading order (exported for the unit test). */
export function radioCardDescribedBy(
  id: string,
  parts: { price: boolean; description: boolean; note: boolean },
): string | undefined {
  const ids = [
    parts.price ? `${id}-price` : null,
    parts.description ? `${id}-desc` : null,
    parts.note ? `${id}-note` : null,
  ].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

export function RadioCardGroup({
  label,
  value,
  onValueChange,
  name,
  children,
  className,
}: {
  /** Visible name of the group, e.g. "Choose your option". */
  label: string;
  value: string | undefined;
  onValueChange: (value: string) => void;
  /** Form field name, when the group sits in a native form. */
  name?: string;
  children: ReactNode;
  className?: string;
}) {
  const labelId = useId();
  return (
    <div className={className}>
      <p id={labelId} className="mb-2 text-sm font-bold text-ink-900">
        {label}
      </p>
      <RadioGroupPrimitive.Root
        aria-labelledby={labelId}
        value={value ?? ""}
        onValueChange={onValueChange}
        name={name}
        className="grid gap-2"
      >
        {children}
      </RadioGroupPrimitive.Root>
    </div>
  );
}

export function RadioCard({
  value,
  label,
  description,
  note,
  price,
  unit,
  soldOut = false,
  disabled = false,
  className,
}: {
  value: string;
  label: string;
  /** One line under the name (the option's blurb). */
  description?: ReactNode;
  /** A second, highlighted line (e.g. an accessibility note). */
  note?: ReactNode;
  /** The option's own price, already formatted (e.g. `<Amount money={...} />`). Omit when there is none to show. */
  price?: ReactNode;
  /** Printed after the price: "per adult", "for your 4 guests". */
  unit?: string;
  /** Prints "Sold out" in words in place of the price and disables the option. */
  soldOut?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  const showPrice = soldOut || price != null;
  const describedBy = radioCardDescribedBy(id, {
    price: showPrice,
    description: description != null,
    note: note != null,
  });

  return (
    <div
      data-sold-out={soldOut ? "" : undefined}
      className={cn(RADIO_CARD_CLASS, (soldOut || disabled) && "cursor-not-allowed bg-shell hover:border-ink-200", className)}
    >
      <RadioGroupPrimitive.Item
        id={id}
        value={value}
        disabled={soldOut || disabled}
        aria-describedby={describedBy}
        className={RADIO_DOT_CLASS}
      >
        <RadioGroupPrimitive.Indicator className="flex items-center justify-center text-current">
          <svg width="6" height="6" viewBox="0 0 6 6" fill="currentColor" aria-hidden="true">
            <circle cx="3" cy="3" r="3" />
          </svg>
        </RadioGroupPrimitive.Indicator>
      </RadioGroupPrimitive.Item>

      <div className="flex min-w-0 grow flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <label htmlFor={id} className="text-sm font-bold text-ink-900">
            {label}
          </label>
          {soldOut ? (
            <span id={`${id}-price`} className="text-sm font-bold text-ink-700">
              {SOLD_OUT_TEXT}
            </span>
          ) : price != null ? (
            <span id={`${id}-price`} className="text-sm tnum">
              <span className="font-bold text-ink-900">{price}</span>
              {unit ? <span className="text-ink-600">{` ${unit}`}</span> : null}
            </span>
          ) : null}
        </div>
        {description != null ? (
          <p id={`${id}-desc`} className="text-xs leading-snug text-ink-600">
            {description}
          </p>
        ) : null}
        {note != null ? (
          <p id={`${id}-note`} className="text-xs font-semibold text-[var(--color-success)]">
            {note}
          </p>
        ) : null}
      </div>
    </div>
  );
}
