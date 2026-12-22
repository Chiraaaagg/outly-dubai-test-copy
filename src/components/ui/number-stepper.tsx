"use client";

import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * NumberStepper — minus, count, plus.
 *
 * Owner pick 15: keep as built (frontend review 140, package B3-1). The
 * stepper that lived inside the guest picker (pickers.tsx), moved here so
 * every counter shares it: native buttons with 44px targets, named
 * "Decrease {label}" and "Increase {label}", the count in a polite live
 * region. A limit disables the button natively; a row that cannot be booked
 * at all keeps its Increase focusable and announced as unavailable
 * (`aria-disabled`), so its description says why.
 */

/** Which of the two buttons can act. `max` undefined = no upper limit. */
export function stepperState({
  value,
  min = 0,
  max,
  unavailable = false,
}: {
  value: number;
  min?: number;
  max?: number;
  unavailable?: boolean;
}): { canDecrease: boolean; canIncrease: boolean } {
  return {
    canDecrease: value > min,
    canIncrease: !unavailable && (max === undefined || value < max),
  };
}

/** 44px round button; the disabled and unavailable states are muted the same way. */
export const STEPPER_BUTTON_CLASS =
  "flex size-11 items-center justify-center rounded-full border border-ink-300 bg-paper text-ink-800 transition-colors hover:border-ink-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-ink-300 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:border-ink-300";

export function NumberStepper({
  label,
  value,
  onChange,
  min = 0,
  max,
  unavailable = false,
  describedBy,
  increaseDescribedBy,
  className,
}: {
  /** The row's name: the buttons are "Decrease {label}" and "Increase {label}". */
  label: string;
  value: number;
  onChange: (next: number) => void;
  min?: number;
  /** The most this row can take now; at it, Increase is disabled. */
  max?: number;
  /** The row cannot be booked: Increase stays focusable, is announced unavailable and does nothing. */
  unavailable?: boolean;
  /** Read after each button's name (the row's age hint). */
  describedBy?: string;
  /** Read after Increase's name instead of `describedBy` (the hint and, at a limit, the limit in words). */
  increaseDescribedBy?: string;
  className?: string;
}) {
  const { canDecrease, canIncrease } = stepperState({ value, min, max, unavailable });
  return (
    <div className={cn("flex shrink-0 items-center gap-1", className)}>
      <button
        type="button"
        onClick={() => onChange(value - 1)}
        disabled={!canDecrease}
        aria-label={`Decrease ${label}`}
        aria-describedby={describedBy}
        className={STEPPER_BUTTON_CLASS}
      >
        <Minus aria-hidden="true" className="h-4 w-4" />
      </button>
      <span className="w-8 text-center font-display text-lg font-bold tnum" aria-live="polite">
        {value}
      </span>
      <button
        type="button"
        onClick={unavailable ? undefined : () => onChange(value + 1)}
        disabled={!unavailable && !canIncrease}
        aria-disabled={unavailable || undefined}
        aria-label={`Increase ${label}`}
        aria-describedby={increaseDescribedBy ?? describedBy}
        className={STEPPER_BUTTON_CLASS}
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
