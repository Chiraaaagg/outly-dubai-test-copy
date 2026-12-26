import { quietPollMs } from "@/lib/quiet-poll";

/** The rules of `KeepFresh`, without React. */

const MINUTE = 60_000;

/**
 * An open cancellation can move at any moment, so it is asked for more often. Once the activity is over nothing hurries:
 * such a request can stay open for days, and is looked at now and then. Otherwise as every quiet page, and null once over.
 */
export function freshDelayMs(waiting: boolean, unchangedMs: number, lastDay: string | null, now: number): number | null {
  const quiet = quietPollMs(unchangedMs, lastDay, now);
  if (!waiting) return quiet;
  if (quiet === null) return 5 * MINUTE;
  return unchangedMs < 10 * MINUTE ? 15_000 : MINUTE;
}

type Field = { type: string; value: string; dataset?: { prefilled?: string }; checked?: boolean; defaultChecked?: boolean; options?: ArrayLike<{ defaultSelected: boolean }>; selectedIndex?: number };

/**
 * Whether a person typed or chose something here. A text field starts empty, or with the value it names in
 * `data-prefilled`. Not `defaultValue`: React keeps that equal to what is typed in a controlled field.
 */
export function changedByHand(f: Field): boolean {
  if (f.type === "hidden") return false;
  if (f.options) {
    // Without a marked option a list starts at its first one.
    const first = Array.from(f.options).findIndex((o) => o.defaultSelected);
    return f.selectedIndex !== Math.max(first, 0);
  }
  if (f.type === "checkbox" || f.type === "radio") return f.checked !== f.defaultChecked;
  return f.value !== (f.dataset?.prefilled ?? "");
}

/** A field of the page someone is in or has typed in, or an open dialog (which is drawn outside the page). */
export function fieldsInUse(page: HTMLElement): boolean {
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return true;
  return Array.from(page.querySelectorAll<HTMLInputElement>("input, select, textarea")).some((f) => f === document.activeElement || changedByHand(f));
}
