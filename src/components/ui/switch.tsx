"use client";

/**
 * Switch — an on/off control for settings rows (cookie choices, communication
 * preferences).
 *
 * Adapted from "Switch" by halaska-studio (21st.dev demo id 34782, component id
 * 19367, registry https://21st.dev/r/halaska-studio/switch), retrieved 2 Dec 2026
 * through the connected 21st.dev MCP. Licence: 21st.dev, owner's Pro licence; no
 * separate licence line on the listing. Verbatim copy:
 * docs/21st-dev/vendor/switch-halaska-studio.jsx.txt. Frontend review 140,
 * package B6-3, owner pick 28:
 *
 *  - Kept from the author: a native `<button role="switch">` with
 *    `aria-checked`, a 44 × 24 track with a 20px round thumb that slides from
 *    the left edge to the right, a white thumb when on, a soft thumb shadow,
 *    `onChange(next)` style callback (named `onCheckedChange` here).
 *  - Replaced: the inline styles and the missing `switch-utils/shared` module
 *    (palette, motion tokens, `interactiveBase`, `Text`, theme context) with
 *    OUTLYY tokens in Tailwind; the wrapping `<label>` and `label` prop with
 *    `aria-labelledby` / `aria-describedby` from the caller's row, so the row
 *    keeps its own text and the switch gets a short name.
 *  - Added: a 44 × 44 hit area around the 24px track; OUTLYY's focus outline
 *    on the track while the button has keyboard focus; an off track of
 *    `ink-500` (about 5.6:1 on white; the old profile switch was 1.5:1) and an
 *    on track of `--color-success` (about 5.5:1), so both states pass the 3:1
 *    rule for controls and the thumb position also tells them apart; the thumb
 *    slides over 160ms on `--ease-out-soft`, instantly under reduced motion;
 *    `disabled` dims and blocks the control; the button's own outline is
 *    `outline-hidden` (transparent), so Windows high-contrast still draws one.
 */

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export interface SwitchProps extends Omit<ComponentProps<"button">, "onChange" | "role" | "type" | "children"> {
  checked: boolean;
  onCheckedChange?: (next: boolean) => void;
}

/** Track classes for a state (exported for the unit test). */
export function switchTrackClasses(checked: boolean): string {
  return cn(
    "relative block h-6 w-11 rounded-full transition-colors duration-[160ms]",
    "group-focus-visible:outline-3 group-focus-visible:outline-offset-2 group-focus-visible:outline-ink-800",
    checked ? "bg-[var(--color-success)]" : "bg-ink-500",
  );
}

/** Thumb classes for a state (exported for the unit test). */
export function switchThumbClasses(checked: boolean): string {
  return cn(
    "absolute left-0.5 top-0.5 block h-5 w-5 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.15)]",
    "transition-transform duration-[160ms] ease-[var(--ease-out-soft)] motion-reduce:transition-none",
    checked ? "translate-x-5" : "translate-x-0",
  );
}

export function Switch({ checked, onCheckedChange, disabled, className, onClick, ...rest }: SwitchProps) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onCheckedChange?.(!checked);
      }}
      className={cn(
        "group inline-flex h-11 w-14 shrink-0 cursor-pointer items-center justify-center rounded-full outline-hidden",
        "disabled:cursor-not-allowed disabled:opacity-55",
        className,
      )}
    >
      <span aria-hidden="true" className={switchTrackClasses(checked)}>
        <span className={switchThumbClasses(checked)} />
      </span>
    </button>
  );
}
