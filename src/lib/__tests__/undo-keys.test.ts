import { describe, expect, it } from "vitest";
import {
  UNDO_ARIA_KEYSHORTCUTS,
  isApplePlatform,
  isEditableTarget,
  isUndoShortcut,
  undoAnnouncement,
  undoShortcutLabel,
} from "../undo-keys";

/**
 * Keyboard and screen-reader access to the undo offer (independent review of
 * Batch 2, S-3; WCAG 2.1.1, 2.2.1). Pure helpers; the toaster wiring is
 * pinned in src/components/ui/__tests__/toaster.test.ts.
 */
const key = (over: Partial<Parameters<typeof isUndoShortcut>[0]> = {}) => ({
  key: "z",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  ...over,
});

describe("isUndoShortcut", () => {
  it("is Control+Z or Command+Z", () => {
    expect(isUndoShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isUndoShortcut(key({ metaKey: true }))).toBe(true);
    expect(isUndoShortcut(key({ ctrlKey: true, key: "Z" }))).toBe(true);
  });

  it("is not Z alone, another letter, a held-down repeat, or Z with Shift or Alt (redo and others)", () => {
    expect(isUndoShortcut(key())).toBe(false);
    expect(isUndoShortcut(key({ ctrlKey: true, key: "y" }))).toBe(false);
    expect(isUndoShortcut(key({ ctrlKey: true, repeat: true }))).toBe(false);
    expect(isUndoShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
  });
});

describe("isEditableTarget", () => {
  it("leaves the key to text fields, selects and editable regions", () => {
    expect(isEditableTarget({ tagName: "INPUT" })).toBe(true);
    expect(isEditableTarget({ tagName: "textarea" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("takes it everywhere else", () => {
    expect(isEditableTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableTarget({ tagName: "BODY" })).toBe(false);
    expect(isEditableTarget({ tagName: "A", isContentEditable: false })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe("the key's name", () => {
  it("says Command on Apple platforms and Control elsewhere", () => {
    expect(isApplePlatform("MacIntel")).toBe(true);
    expect(isApplePlatform("iPhone")).toBe(true);
    expect(isApplePlatform("Win32")).toBe(false);
    expect(isApplePlatform("Linux x86_64")).toBe(false);
    expect(undoShortcutLabel(true)).toBe("Command+Z");
    expect(undoShortcutLabel(false)).toBe("Control+Z");
  });

  it("aria-keyshortcuts names both", () => {
    expect(UNDO_ARIA_KEYSHORTCUTS).toBe("Control+Z Meta+Z");
  });
});

describe("undoAnnouncement", () => {
  it("says what was removed, then names the Undo action, its key and where the button is", () => {
    expect(undoAnnouncement("Removed Synthetic desert safari", false)).toBe(
      "Removed Synthetic desert safari. To undo, press Control+Z or use the Undo button at the end of the page.",
    );
    expect(undoAnnouncement("Removed from saved", true)).toBe(
      "Removed from saved. To undo, press Command+Z or use the Undo button at the end of the page.",
    );
  });

  it("does not double the full stop of a message that already ends a sentence", () => {
    expect(undoAnnouncement("Removed from saved.", false)).toMatch(/^Removed from saved\. To undo/);
  });
});
