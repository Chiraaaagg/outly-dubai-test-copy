import { quietPollMs } from "@/lib/quiet-poll";

/** The rules of `KeepFresh`, without React. */

const MINUTE = 60_000;

/** An open cancellation can move at any moment, so it is asked for more often. Otherwise as every quiet page, and null once the activity is over. */
export function freshDelayMs(waiting: boolean, unchangedMs: number, lastDay: string | null, now: number): number | null {
  if (waiting) return unchangedMs < 10 * MINUTE ? 15_000 : MINUTE;
  return quietPollMs(unchangedMs, lastDay, now);
}

type Field = { type: string; value: string; checked?: boolean; defaultChecked?: boolean; options?: ArrayLike<{ defaultSelected: boolean }>; selectedIndex?: number };

/** Whether a person typed or chose something here. Every text field of the page starts empty. */
export function changedByHand(f: Field): boolean {
  if (f.type === "hidden") return false;
  if (f.options) {
    // Without a marked option a list starts at its first one.
    const first = Array.from(f.options).findIndex((o) => o.defaultSelected);
    return f.selectedIndex !== Math.max(first, 0);
  }
  if (f.type === "checkbox" || f.type === "radio") return f.checked !== f.defaultChecked;
  return f.value !== "";
}

/** A field of the page someone is in or has typed in, or an open dialog (which is drawn outside the page). */
export function fieldsInUse(page: HTMLElement): boolean {
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return true;
  return Array.from(page.querySelectorAll<HTMLInputElement>("input, select, textarea")).some((f) => f === document.activeElement || changedByHand(f));
}
