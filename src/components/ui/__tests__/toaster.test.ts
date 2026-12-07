import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The toaster (plan doc 10, B2-0): the polite live region is always mounted, even
 * with no toast and no undo offer, so the first message is announced; the dismiss
 * button is a 44px target; the undo pill shows from the provider's offer, outside
 * the region, with its message announced inside it.
 */

// A plain anchor in place of the router-aware link: no app router is mounted in a static render.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {} }) }));

const { AppProvider } = await import("@/components/providers/app-provider");
const { Toaster } = await import("@/components/ui/toaster");

const src = () => readFileSync(join(process.cwd(), "src/components/ui/toaster.tsx"), "utf8");

describe("Toaster with nothing to say", () => {
  const html = renderToStaticMarkup(h(AppProvider, null, h(Toaster)));

  it("still renders the polite live region, empty", () => {
    expect(html).toMatch(/<div aria-live="polite" aria-atomic="false" class="[^"]*"><\/div>/);
  });

  it("renders no toast and no undo pill", () => {
    expect(html).not.toContain("<button");
    expect(html).not.toContain("data-undo-pill");
  });

  it("does not catch pointer events while empty", () => {
    expect(html).toMatch(/^<div class="pointer-events-none fixed /);
  });
});

describe("Toaster source", () => {
  it("no longer returns early when there are no toasts", () => {
    expect(src()).not.toMatch(/if \(!toasts\.length\) return null/);
  });

  it("gives the toast's dismiss button a 44px target with a name", () => {
    const s = src();
    expect(s).toContain("flex h-11 w-11 shrink-0 items-center justify-center rounded-full");
    expect(s).not.toMatch(/\bh-8 w-8\b/);
    expect(s).toContain('<span className="sr-only">Dismiss</span>');
  });

  it("shows the undo pill from the provider's offer, outside the live region, keyed by the offer", () => {
    const s = src();
    const regionEnd = s.indexOf("</div>\n      {undo && (\n        <UndoPill");
    expect(regionEnd).toBeGreaterThan(s.indexOf('aria-live="polite"'));
    expect(s).toContain("key={undo.id}");
    expect(s).toContain("durationMs={UNDO_TIMEOUT_MS}");
    expect(s).toContain("onPauseChange={pauseUndo}");
    expect(s).toContain("onDismiss={dismissUndo}");
    // The button and the shortcut share one path: restore first, then clear the offer.
    expect(s).toContain("onUndo={() => runUndo(undo)}");
    const run = s.slice(s.indexOf("const runUndo = useCallback("), s.indexOf("// Control+Z"));
    expect(run).toMatch(/offer\.onUndo\(\);\s*dismissUndo\(\);/);
  });

  it("after Undo from inside the pill, focus falls back to the main content, never <body> (review S-1, S-2)", () => {
    const s = src();
    const run = s.slice(s.indexOf("const runUndo = useCallback("), s.indexOf("// Control+Z"));
    expect(run).toContain('const inPill = Boolean(document.activeElement?.closest?.("[data-undo-pill]"));');
    expect(run).toContain("if (!inPill) return;");
    // Queued after the caller's own move, and only when nothing took focus.
    expect(run).toMatch(/window\.setTimeout\(\(\) => \{\s*const now = document\.activeElement;\s*if \(!now \|\| now === document\.body\) focusMain\(\);\s*\}, 0\);/);
  });

  it("Control+Z / Command+Z outside a text field undoes the offer on screen (review S-3)", () => {
    const s = src();
    const effect = s.slice(s.indexOf("// Control+Z"), s.indexOf("// A new page ends the offer"));
    expect(effect).toContain("if (!undo) return;");
    expect(effect).toContain("if (event.defaultPrevented || !isUndoShortcut(event)) return;");
    expect(effect).toContain("if (isEditableTarget(event.target as HTMLElement | null)) return;");
    expect(effect).toContain("runUndo(undo);");
    expect(effect).toContain('window.removeEventListener("keydown", onKey);');
  });

  it("a new page ends the offer (review N-7)", () => {
    const s = src();
    const effect = s.slice(s.indexOf("// A new page ends the offer"), s.indexOf("return (\n"));
    expect(effect).toContain("const pathname = usePathname();");
    expect(effect).toContain("if (shownOn.current === pathname) return;");
    expect(effect).toContain("dismissUndo();");
  });

  it("announces the undo message inside the live region", () => {
    const s = src();
    const region = s.slice(s.indexOf('aria-live="polite"'), s.indexOf("<UndoPill"));
    // The announcement names the Undo action and its key, not only the removal (review S-3).
    expect(region).toMatch(/<span key=\{undo\.id\} className="sr-only">\s*\{undoAnnouncement\(undo\.message, apple\)\}\s*<\/span>/);
  });
});
