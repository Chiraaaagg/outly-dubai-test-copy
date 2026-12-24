"use client";

/*
 * Copy Button, imported from 21st.dev.
 * Author: cubby-ui. Source: https://21st.dev/@cubby-ui/components/copy-button
 * (demo id 27896, component id 14370), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP (get_component 27896).
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the listing.
 * Unedited reference copy: docs/21st-dev/vendor/copy-button-cubby-ui.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 7, package B7-3; plan 11,
 * owner pick 31, the saved list's "Share this list"):
 *   - kept from the source: a fixed accessible name while the state changes
 *     underneath (here the visible label), the outcome reported by a sibling
 *     `role="status"` region that is mounted for the whole life of the button
 *     (never inside it), success and failure as separate states, the three
 *     icons stacked in one grid cell and crossfaded, the pointer guard and
 *     `aria-disabled` (not `disabled`) while copied so keyboard focus stays on
 *     the button, the reset after `timeout`, and the success text left to the
 *     caller's toast when it shows one (`announce={false}`);
 *   - `@hugeicons/react` and `@hugeicons/core-free-icons` (not installed)
 *     swapped for lucide `Share2`, `Check` and `X`;
 *   - the three helper files that did not arrive with the retrieval are
 *     rebuilt at their minimum: `copy-button-utils/button` is the repository's
 *     `Button` (outline, md: 44px tall, a visible text label instead of the
 *     28px icon-only target); `use-copy-to-clipboard` is `shareOrCopy` below
 *     (pure, tested): the browser's share sheet where it has one, then the
 *     Clipboard API, then a hidden-textarea copy; `toast.anchored` is not
 *     rebuilt: the caller shows the site toast on success through `onCopied`;
 *   - a failure is never silent: a plain line with the link in a read-only
 *     field the visitor can copy by hand (the source only swapped the icon);
 *     a cancelled share sheet is not a failure and shows nothing;
 *   - motion: opacity only, with the 50% scale under `motion-safe:` and no
 *     blur; 160ms on the site's soft ease (the source: 300ms scale, opacity
 *     and blur with no reduced-motion guard);
 *   - the `title` tooltip removed (the label is visible); OUTLYY tokens
 *     (success and danger colours), no `dark:` classes.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, Share2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

/** What the browser offers, passed in so the order of attempts is testable without a browser. */
export interface ShareDeps {
  share?: (data: { title?: string; url: string }) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
  legacyCopy?: (text: string) => boolean;
}

/**
 * Shares `url` through the share sheet when `preferShare` and the browser has
 * one; otherwise, or when the sheet fails for any reason other than the
 * visitor closing it, copies it: Clipboard API first, then the legacy copy.
 */
export async function shareOrCopy(
  url: string,
  opts: { title?: string; preferShare?: boolean },
  deps: ShareDeps,
): Promise<ShareOutcome> {
  if (opts.preferShare && deps.share) {
    try {
      await deps.share({ title: opts.title, url });
      return "shared";
    } catch (err) {
      // The visitor closed the sheet: nothing happened and nothing needs saying.
      if ((err as { name?: unknown } | null)?.name === "AbortError") return "cancelled";
    }
  }
  if (deps.writeText) {
    try {
      await deps.writeText(url);
      return "copied";
    } catch {
      /* permission refused or no focus: try the legacy copy */
    }
  }
  if (deps.legacyCopy) {
    try {
      if (deps.legacyCopy(url)) return "copied";
    } catch {
      /* fall through */
    }
  }
  return "failed";
}

/** Copies through a hidden, read-only textarea; focus goes back where it was. */
function legacyCopy(text: string): boolean {
  const previous = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } finally {
    area.remove();
    previous?.focus?.();
  }
  return ok;
}

function browserDeps(): ShareDeps {
  if (typeof navigator === "undefined") return {};
  const nav = navigator;
  return {
    share: typeof nav.share === "function" ? (data) => nav.share(data) : undefined,
    writeText: nav.clipboard && typeof nav.clipboard.writeText === "function" ? (t) => nav.clipboard.writeText(t) : undefined,
    legacyCopy: typeof document === "undefined" ? undefined : legacyCopy,
  };
}

type State = "idle" | "copied" | "shared" | "failed";

const ICON = "flex items-center justify-center transition-opacity duration-[160ms] ease-[var(--ease-out-soft)] motion-safe:transition-[opacity,scale] [grid-area:stack]";

export function CopyLinkButton({
  content,
  label,
  shareTitle,
  preferShare = true,
  announce = true,
  onCopied,
  onShared,
  timeout = 2000,
  block,
  className,
}: {
  /** The link, or a function that builds it at the moment of the click. */
  content: string | (() => string);
  /** The visible label; it is also the button's name and never changes. */
  label: string;
  /** Title handed to the share sheet. */
  shareTitle?: string;
  /** Use the browser's share sheet when it has one (default). False copies straight away. */
  preferShare?: boolean;
  /** Say "Link copied" in the status region. Set false when `onCopied` shows a toast, which says it out loud. */
  announce?: boolean;
  onCopied?: (url: string) => void;
  onShared?: (url: string) => void;
  timeout?: number;
  block?: boolean;
  className?: string;
}) {
  const [state, setState] = useState<State>("idle");
  const [lastUrl, setLastUrl] = useState("");
  const timer = useRef<number | null>(null);
  const fieldId = useId();

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const settle = useCallback(
    (next: State) => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      setState(next);
      if (next === "copied" || next === "shared") {
        timer.current = window.setTimeout(() => {
          timer.current = null;
          setState("idle");
        }, timeout);
      }
    },
    [timeout],
  );

  const onClick = async () => {
    if (state === "copied" || state === "shared") return;
    const url = typeof content === "function" ? content() : content;
    setLastUrl(url);
    const outcome = await shareOrCopy(url, { title: shareTitle, preferShare }, browserDeps());
    if (outcome === "copied") {
      settle("copied");
      onCopied?.(url);
    } else if (outcome === "shared") {
      settle("shared");
      onShared?.(url);
    } else if (outcome === "failed") {
      settle("failed");
    } else {
      settle("idle");
    }
  };

  const done = state === "copied" || state === "shared";
  const status = state === "copied" && announce ? "Link copied" : state === "failed" ? "The link couldn't be copied." : "";

  return (
    <>
      <Button
        type="button"
        variant="outline"
        block={block}
        className={className}
        data-copied={state === "copied" || undefined}
        data-error={state === "failed" || undefined}
        aria-disabled={done || undefined}
        onClick={() => void onClick()}
      >
        {/* `Button` puts its children in one inline span, so the icon and the label need their own row. */}
        <span className="inline-flex items-center justify-center gap-2">
          <span data-slot="copy-button-stack" className="grid place-items-center [grid-template-areas:'stack']" aria-hidden="true">
            <span className={cn(ICON, done || state === "failed" ? "opacity-0 motion-safe:scale-50" : "opacity-100")}>
              <Share2 className="h-4 w-4" />
            </span>
            <span className={cn(ICON, done ? "opacity-100" : "opacity-0 motion-safe:scale-50")}>
              <Check className="h-4 w-4 text-[var(--color-success)]" />
            </span>
            <span className={cn(ICON, state === "failed" ? "opacity-100" : "opacity-0 motion-safe:scale-50")}>
              <X className="h-4 w-4 text-[var(--color-danger)]" />
            </span>
          </span>
          {label}
        </span>
      </Button>
      {/* Mounted for the button's whole life and a sibling of it, so it is a live region that announces changes. */}
      <span role="status" className="sr-only">
        {status}
      </span>
      {state === "failed" && lastUrl ? (
        <div className="w-full basis-full" data-slot="copy-link-fallback">
          <label htmlFor={fieldId} className="block text-sm text-ink-700">
            The link couldn&apos;t be copied. Copy it from here:
          </label>
          <input
            id={fieldId}
            type="text"
            readOnly
            value={lastUrl}
            onFocus={(e) => e.currentTarget.select()}
            className="mt-1.5 min-h-11 w-full rounded-[var(--radius-control)] border border-ink-300 bg-paper px-3 text-base text-ink-900"
          />
        </div>
      ) : null}
    </>
  );
}
