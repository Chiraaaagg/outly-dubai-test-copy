/**
 * Keyboard and screen-reader access to the undo offer (the undo pill after a
 * cart or saved removal; independent review of Batch 2, S-3, WCAG 2.1.1 and
 * 2.2.1).
 *
 * The pill sits at the end of the page, so a keyboard user cannot be expected
 * to Tab to it. While an offer is on screen, Control+Z (Command+Z on a Mac)
 * pressed anywhere outside a text field undoes the removal; inside a text
 * field the key keeps its own meaning. The polite announcement names the
 * action and the key. Pure helpers, so they can be tested without a DOM.
 */

/** The parts of a keyboard event the shortcut reads. */
export interface UndoKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
}

/** Control+Z or Command+Z, with no other modifier and not a held-down repeat. */
export function isUndoShortcut(event: UndoKeyEvent): boolean {
  if (event.repeat || event.altKey || event.shiftKey) return false;
  if (!(event.ctrlKey || event.metaKey)) return false;
  return event.key === "z" || event.key === "Z";
}

/** The parts of an event target the editable check reads. */
export interface UndoKeyTarget {
  tagName?: string;
  isContentEditable?: boolean;
}

/** A text field, select or editable region, where Control+Z already means "undo my typing". */
export function isEditableTarget(target: UndoKeyTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Whether the visitor's keyboard says Command rather than Control (Apple platforms). */
export function isApplePlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/** The key as the visitor's keyboard names it. */
export function undoShortcutLabel(apple: boolean): string {
  return apple ? "Command+Z" : "Control+Z";
}

/**
 * What the polite live region says when an offer appears: the removal, then
 * how to undo it (the key, or the Undo button at the end of the page).
 */
export function undoAnnouncement(message: string, apple: boolean): string {
  const said = message.trim().replace(/[.!?]+$/, "");
  return `${said}. To undo, press ${undoShortcutLabel(apple)} or use the Undo button at the end of the page.`;
}

/** For `aria-keyshortcuts` on the Undo button. */
export const UNDO_ARIA_KEYSHORTCUTS = "Control+Z Meta+Z";
