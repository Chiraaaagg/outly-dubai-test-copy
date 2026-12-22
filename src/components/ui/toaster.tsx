"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { CheckCircle2, Info, X, XCircle } from "lucide-react";
import { UNDO_TIMEOUT_MS, useApp, type UndoOffer } from "@/components/providers/app-provider";
import { UndoPill } from "@/components/ui/undo-pill";
import { focusMain } from "@/lib/focus-main";
import { isApplePlatform, isEditableTarget, isUndoShortcut, undoAnnouncement } from "@/lib/undo-keys";
import { cn } from "@/lib/utils";

/**
 * Toaster. Positioned above the mobile sticky bar so it never covers the
 * primary booking CTA.
 *
 * The polite live region is always mounted, empty when there is nothing to
 * say, so a toast that appears is announced (a region added together with its
 * text often is not). Toasts render inside it, without stealing focus
 * mid-form. The undo pill (after a cart or saved removal) shows in the same
 * place, under the toasts; its message is announced through the same region,
 * and the pill itself sits outside it so its buttons are not read twice.
 *
 * Reaching Undo (independent review of Batch 2, S-3): the announcement names
 * the action and its key; while an offer is on screen Control+Z (Command+Z
 * on Apple keyboards) outside a text field undoes it; the pill holds its
 * countdown until the visitor moves on (undo-pill.tsx). The offer ends when
 * the page changes (N-7), so Undo never edits the cart under another page.
 * After Undo, the caller moves focus to the restored item; if focus was in
 * the pill and nothing took it, it goes to the main content (S-1, S-2).
 */
export function Toaster() {
  const { toasts, dismissToast, undo, dismissUndo, pauseUndo } = useApp();
  // Only used inside the offer, which exists in the browser only (no server render to mismatch).
  const apple = typeof navigator !== "undefined" && isApplePlatform(navigator.platform || navigator.userAgent);

  const runUndo = useCallback(
    (offer: UndoOffer) => {
      const inPill = Boolean(document.activeElement?.closest?.("[data-undo-pill]"));
      offer.onUndo();
      dismissUndo();
      if (!inPill) return;
      // After the caller's own focus move (a re-render effect, or a 0 ms timer queued before this one).
      window.setTimeout(() => {
        const now = document.activeElement;
        if (!now || now === document.body) focusMain();
      }, 0);
    },
    [dismissUndo],
  );

  // Control+Z / Command+Z undoes the offer on screen, except where the key already undoes typing.
  useEffect(() => {
    if (!undo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isUndoShortcut(event)) return;
      if (isEditableTarget(event.target as HTMLElement | null)) return;
      event.preventDefault();
      runUndo(undo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, runUndo]);

  // A new page ends the offer: its removal stands.
  const pathname = usePathname();
  const shownOn = useRef(pathname);
  useEffect(() => {
    if (shownOn.current === pathname) return;
    shownOn.current = pathname;
    dismissUndo();
  }, [pathname, dismissUndo]);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] z-[80] flex flex-col items-center gap-2 px-4 sm:bottom-6 sm:right-6 sm:left-auto sm:items-end sm:px-0">
      <div aria-live="polite" aria-atomic="false" className="flex w-full flex-col items-center gap-2 sm:items-end">
        {toasts.map((t) => {
          const Icon = t.tone === "success" ? CheckCircle2 : t.tone === "error" ? XCircle : Info;
          return (
            <div
              key={t.id}
              className={cn(
                "pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-[var(--radius-control)] border bg-paper p-3.5 shadow-[var(--shadow-pop)] animate-[rise_0.28s_var(--ease-out-soft)]",
                t.tone === "success" && "border-[color-mix(in_oklab,var(--color-success)_35%,white)]",
                t.tone === "error" && "border-[color-mix(in_oklab,var(--color-danger)_35%,white)]",
                t.tone === "info" && "border-ink-200",
              )}
            >
              <Icon
                className={cn(
                  "mt-0.5 h-5 w-5 shrink-0",
                  t.tone === "success" && "text-[var(--color-success)]",
                  t.tone === "error" && "text-[var(--color-danger)]",
                  t.tone === "info" && "text-lagoon-500",
                )}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-ink-900">{t.title}</p>
                {t.body && <p className="mt-0.5 text-sm leading-snug text-ink-600">{t.body}</p>}
                {t.action && (
                  <Link
                    href={t.action.href}
                    className="relative mt-1.5 inline-block text-sm font-bold text-sun-700 underline underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-['']"
                  >
                    {t.action.label}
                  </Link>
                )}
              </div>
              {/* 44px hit area; the negative margins keep the toast's look and height as before. */}
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="-my-2.5 -mr-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">Dismiss</span>
              </button>
            </div>
          );
        })}
        {/* Keyed by the offer, so the same message offered twice is announced twice. */}
        {undo && (
          <span key={undo.id} className="sr-only">
            {undoAnnouncement(undo.message, apple)}
          </span>
        )}
      </div>
      {undo && (
        <UndoPill
          key={undo.id}
          message={undo.message}
          undoLabel={undo.undoLabel}
          durationMs={UNDO_TIMEOUT_MS}
          onUndo={() => runUndo(undo)}
          onDismiss={dismissUndo}
          onPauseChange={pauseUndo}
        />
      )}
    </div>
  );
}
