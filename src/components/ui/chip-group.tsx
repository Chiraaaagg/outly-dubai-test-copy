/*
 * Chip Group, imported from 21st.dev.
 * Author: kuratlielia. Source: https://21st.dev/@kuratlielia/components/chip-group
 * (demo id 35042, component id 19565, demo "Default"), retrieved 2 Dec 2026
 * through the connected 21st.dev MCP (get_component 35042).
 * Licence: 21st.dev, owner's Pro licence; no licence field in the
 * get_component result (the listing page itself was not read; lead gate 2.0,
 * 2 Dec 2026).
 * Unedited reference copy: docs/21st-dev/vendor/chip-group-kuratlielia.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md
 * section 7.
 *
 * Kept from the author: a group of toggle chips, each a `<button>` with
 * `aria-pressed`, inside a `role="group"` named by `label`; one tab stop for
 * the whole group (the last chip focused, else the first selected, else the
 * first); Arrow keys (wrapping), Home and End move between chips; Space and
 * Enter toggle (native button); single mode where a second tap clears the
 * chip; the check mark drawn in as a chip is selected; the "+N more" chip
 * (`collapseAfter`, the author's `maxVisible`) as a real button with
 * `aria-expanded`, "Show less" when open, and chips selected when the group
 * folds stay in view.
 *
 * Adaptations for OUTLYY (build plan 10, B2-3, pick 10; lead gate 2.0):
 *   - API to the shared contract (plan 10 section 3.3): `onChange` for the
 *     author's `onValueChange`, `type: "multiple" | "single"` for `multiple`,
 *     `collapseAfter` for `maxVisible`; options take an optional `count`,
 *     drawn after the label only when a number is passed, and an optional
 *     `display` node for labels that render the three currency amounts
 *     (the plain `label` stays the option's text); `withinFieldset` drops the
 *     group role and name when a `fieldset` and `legend` already name it.
 *   - Styling: the CSS module and motion tokens did not arrive with the
 *     retrieval, so the chips are styled with OUTLYY tokens in Tailwind:
 *     44px high (`min-h-11`), full radius, 1.5px `ink-300` edge on paper;
 *     selected is the site's one selected style, `ink-900` fill with white
 *     text; visible focus ring (3px `ink-800`, offset 2px); `dark:` none.
 *   - Motion: only the check animates. It scales, fades and draws its stroke
 *     in through `motion/react` over 200ms; under reduced motion
 *     (`useReducedMotion`) the transition is instant, so the check is simply
 *     there or not. The author's width-lag spring on the label, the spring
 *     height frame, the layout glide of neighbouring chips, the staggered
 *     reveal and the blur are dropped: their tokens were not delivered, and a
 *     filter panel that re-renders on every URL change should not run layout
 *     animations. The only CSS transition (colour on hover) is `motion-safe:`.
 *   - Variants added (plan 10 section 3.3): `ChipLink` (same look, an `<a>`
 *     through `SiteLink`, no check and no pressed state) and `RemovableChip`
 *     (selected look, close icon, accessible name given by the caller,
 *     "Remove filter: <label>"). They and the shared chip classes live in
 *     `./chip.tsx`, which does not import `motion/react`, so the pages that
 *     only draw chip links do not ship `motion` (review I-batch2 S-6); this
 *     file re-exports them.
 *   - `toggleChipValue` is the author's `toggle` lifted out as a pure helper
 *     so it can be tested without a DOM.
 */
"use client";

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { motion, useReducedMotion, type Transition } from "motion/react";
import { CHIP, CHIP_OFF, CHIP_ON } from "@/components/ui/chip";
import { cn } from "@/lib/utils";

// The two chips with no animation live in ./chip (no `motion` import), so a page that only
// draws chip links does not ship `motion`. Re-exported here for existing imports.
export { ChipLink, RemovableChip } from "@/components/ui/chip";

export interface ChipOption<T extends string = string> {
  value: T;
  /** The option's text. Also its accessible name unless `display` replaces what is drawn. */
  label: string;
  /** Shown after the label only when a real number is passed. */
  count?: number;
  /** Drawn in place of `label`, for a label that ships all three currency amounts. */
  display?: ReactNode;
}

export type ChipGroupType = "multiple" | "single";

export interface ChipGroupProps<T extends string> {
  /** Names the group (aria-label) when no legend wraps it. */
  label: string;
  options: ChipOption<T>[];
  /** Selected values. */
  value: T[];
  onChange: (next: T[]) => void;
  /** "single": at most one, a second tap clears it. */
  type?: ChipGroupType;
  /** Chips shown before the rest fold behind a "+N more" chip. */
  collapseAfter?: number;
  /** A `fieldset` with a `legend` already names the group: no second group role or name. */
  withinFieldset?: boolean;
  className?: string;
}

/** Roving-focus key of the overflow chip; the NUL keeps it from colliding with any option value. */
const MORE = "\u0000more";

/** The check's entrance: --ease-out-soft, 200ms. Instant under reduced motion. */
const CHECK: Transition = { duration: 0.2, ease: [0.22, 1, 0.36, 1] };
const INSTANT: Transition = { duration: 0 };

/**
 * The next selection after a tap on `next` (the author's `toggle`).
 * Multiple: flips `next`, keeping option order and dropping values that are
 * not options. Single: selects `next` alone, or clears it on a second tap.
 */
export function toggleChipValue<T extends string>(
  options: readonly { value: T }[],
  value: readonly T[],
  next: T,
  type: ChipGroupType = "multiple",
): T[] {
  const on = value.includes(next);
  if (type === "single") return on ? [] : [next];
  return options
    .filter((option) => (option.value === next ? !on : value.includes(option.value)))
    .map((option) => option.value);
}

function Check({ selected, reduce }: { selected: boolean; reduce: boolean }) {
  const transition = reduce ? INSTANT : CHECK;
  return (
    // The slot opens at once so the row re-flows a single time; only the glyph animates.
    <span
      className={cn("inline-flex shrink-0 items-center overflow-hidden", selected ? "w-[18px]" : "w-0")}
      aria-hidden="true"
    >
      <motion.svg
        width={14}
        height={14}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
        initial={false}
        animate={{ opacity: selected ? 1 : 0, scale: selected ? 1 : 0.5 }}
        transition={transition}
      >
        <motion.path
          d="M4 12.5 9.5 18 20 6.5"
          initial={false}
          animate={{ pathLength: selected ? 1 : 0.001 }}
          transition={transition}
        />
      </motion.svg>
    </span>
  );
}

function Chip<T extends string>({
  option,
  selected,
  tabbable,
  reduce,
  onToggle,
  onFocusChip,
}: {
  option: ChipOption<T>;
  selected: boolean;
  tabbable: boolean;
  reduce: boolean;
  onToggle: (value: T) => void;
  onFocusChip: (value: string) => void;
}) {
  return (
    <button
      type="button"
      data-chip={option.value}
      aria-pressed={selected}
      tabIndex={tabbable ? 0 : -1}
      onClick={() => onToggle(option.value)}
      onFocus={() => onFocusChip(option.value)}
      className={cn(CHIP, selected ? CHIP_ON : CHIP_OFF)}
    >
      <Check selected={selected} reduce={reduce} />
      <span>{option.display ?? option.label}</span>
      {typeof option.count === "number" && (
        <span className={cn("ml-1.5 font-medium tnum", selected ? "text-ink-300" : "text-ink-600")}>
          {option.count}
        </span>
      )}
    </button>
  );
}

function MoreChip({
  hidden,
  expanded,
  tabbable,
  onToggle,
  onFocusChip,
}: {
  hidden: number;
  expanded: boolean;
  tabbable: boolean;
  onToggle: () => void;
  onFocusChip: (value: string) => void;
}) {
  return (
    <button
      type="button"
      data-more=""
      aria-expanded={expanded}
      tabIndex={tabbable ? 0 : -1}
      onClick={onToggle}
      onFocus={() => onFocusChip(MORE)}
      className={cn(CHIP, CHIP_OFF)}
    >
      {expanded ? "Show less" : `+${hidden} more`}
    </button>
  );
}

export function ChipGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  type = "multiple",
  collapseAfter,
  withinFieldset = false,
  className,
}: ChipGroupProps<T>) {
  const reduce = !!useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  // Chips selected when the overflow folds stay in view, so a selection is never hidden.
  const [pinned, setPinned] = useState<T[]>(value);
  const [active, setActive] = useState<string | null>(null);
  const max = collapseAfter ?? Infinity;
  const foldable = options.length > max;
  const visible =
    !foldable || expanded
      ? options
      : options.filter(
          (option, index) => index < max || pinned.includes(option.value) || value.includes(option.value),
        );
  const hidden = options.length - visible.length;
  const showMore = foldable && (expanded || hidden > 0);
  const keys: string[] = [...visible.map((option) => option.value as string), ...(showMore ? [MORE] : [])];
  // One chip holds the tab stop: the last one focused, else the first selected, else the first.
  const tabStop =
    active !== null && keys.includes(active)
      ? active
      : (visible.find((option) => value.includes(option.value))?.value ?? keys[0]);

  function toggle(next: T) {
    onChange(toggleChipValue(options, value, next, type));
  }

  function toggleMore() {
    if (expanded) setPinned(value);
    setExpanded(!expanded);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-chip], button[data-more]"),
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const last = buttons.length - 1;
    const moves: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    buttons[target]?.focus();
  }

  return (
    <div
      role={withinFieldset ? undefined : "group"}
      aria-label={withinFieldset ? undefined : label}
      onKeyDown={onKeyDown}
      className={cn("flex flex-wrap gap-2", className)}
    >
      {visible.map((option) => (
        <Chip
          key={option.value}
          option={option}
          selected={value.includes(option.value)}
          tabbable={tabStop === option.value}
          reduce={reduce}
          onToggle={toggle}
          onFocusChip={setActive}
        />
      ))}
      {showMore ? (
        <MoreChip
          hidden={hidden}
          expanded={expanded}
          tabbable={tabStop === MORE}
          onToggle={toggleMore}
          onFocusChip={setActive}
        />
      ) : null}
    </div>
  );
}

export default ChipGroup;
