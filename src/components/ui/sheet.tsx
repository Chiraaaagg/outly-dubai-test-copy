"use client";

/**
 * Sheet — one component behind every overlay in the product.
 *
 * Adapted from "Drawer" by wensity (21st.dev demo id 31360, component id 17461,
 * https://21st.dev/@wensity/components/drawer), retrieved 2 Dec 2026 through the
 * connected 21st.dev MCP. Licence: 21st.dev, owner's Pro licence; no separate
 * licence line on the listing. Verbatim copy:
 * docs/21st-dev/vendor/drawer-wensity.tsx.txt. Frontend review 140, package F-1,
 * owner pick 18. Adaptations are listed in THIRD-PARTY-NOTICES.md and
 * docs/21st-dev-implementation.md section 8; in short:
 *
 *  - Kept from the author: Base UI Drawer as the foundation (portal, focus trap,
 *    scroll lock, Escape, focus return, swipe to dismiss), the backdrop /
 *    viewport / popup / content layering, motion keyed to
 *    `data-starting-style` / `data-ending-style` plus the swipe CSS variables,
 *    the grab handle, the header-body-footer column with a scrolling body.
 *  - Changed: `@tabler/icons-react` (not installed) swapped for lucide `X`;
 *    the close button is 44px and named "Close"; the title is a visible `h2`
 *    (never the fallback word "Drawer") and the description a visible line,
 *    both on ids from `useId`; the floating 26rem card became today's
 *    full-width bottom sheet (centred dialog from `sm`) and right drawer;
 *    motion is 240ms in / 160ms out on cubic-bezier(0.32,0.72,0,1), movement
 *    only under `motion-safe:`, opacity only under reduced motion; swipe to
 *    dismiss is off under reduced motion and on the centred dialog, and is
 *    never the only way to close; the page behind is `inert` while open, not
 *    only hidden from the pointer; the author's `--primitive-*` variables and
 *    `data-wensity-primitive` attribute replaced by OUTLYY tokens.
 *
 * Today's API is kept so callers do not change: `open`, `onClose`, `title`,
 * `description`, `children`, `footer`, `variant`, `className`, `labelledBy`.
 * Added, optional: `keepMounted` (content stays in the DOM while closed) and
 * `initialFocus`. Without `initialFocus`, focus goes to the first element
 * marked `data-autofocus`, otherwise to the panel itself, as before.
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { Drawer } from "@base-ui/react/drawer";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export type SheetVariant = "sheet" | "drawer" | "dialog";

/** Motion budget (preview spec): enter 240ms, leave 160ms, iOS drawer curve. */
export const SHEET_EASE = "cubic-bezier(0.32,0.72,0,1)";
export const SHEET_ENTER_MS = 240;
export const SHEET_EXIT_MS = 160;

// Opacity and the transition timing are safe under reduced motion; anything that
// moves the panel is written with `motion-safe:` (pinned by the unit test). Movement
// is on `transform`, the property Base UI writes inline while a swipe is held, so the
// panel follows the finger once, not twice.
const TRANSITION =
  "transition-[transform,opacity] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:duration-[160ms] data-[swiping]:duration-0";

const REDUCED_FADE = "motion-reduce:data-[starting-style]:opacity-0 motion-reduce:data-[ending-style]:opacity-0";

const LAYOUT: Record<SheetVariant, string> = {
  // Bottom sheet on phones (thumb reach, PRD §6); centred dialog from `sm`.
  sheet:
    "mt-auto max-h-[92dvh] w-full rounded-t-[var(--radius-tile)] sm:m-auto sm:max-h-[92vh] sm:max-w-lg sm:rounded-[var(--radius-tile)]",
  // Right side panel at every width.
  drawer: "ml-auto h-full max-h-dvh w-full max-w-md rounded-l-[var(--radius-tile)]",
  // Centred at every width.
  dialog: "m-auto max-h-[92vh] w-full max-w-lg rounded-[var(--radius-tile)]",
};

const MOTION: Record<SheetVariant, string> = {
  sheet: cn(
    // Phones: follows the finger after a swipe is let go, slides up from below.
    "motion-safe:[transform:translateY(var(--drawer-swipe-movement-y,0px))]",
    "motion-safe:data-[starting-style]:[transform:translateY(100%)] motion-safe:data-[ending-style]:[transform:translateY(100%)]",
    // From `sm` it is a centred dialog: a short rise with a fade.
    "sm:data-[starting-style]:opacity-0 sm:data-[ending-style]:opacity-0",
    "sm:motion-safe:data-[starting-style]:[transform:translateY(0.75rem)] sm:motion-safe:data-[ending-style]:[transform:translateY(0.75rem)]",
  ),
  drawer: cn(
    "motion-safe:[transform:translateX(var(--drawer-swipe-movement-x,0px))]",
    "motion-safe:data-[starting-style]:[transform:translateX(100%)] motion-safe:data-[ending-style]:[transform:translateX(100%)]",
  ),
  dialog: cn(
    "data-[starting-style]:opacity-0 data-[ending-style]:opacity-0",
    "motion-safe:data-[starting-style]:[transform:scale(0.97)] motion-safe:data-[ending-style]:[transform:scale(0.97)]",
  ),
};

/** Classes of the panel for a variant (exported for the unit test). */
export function sheetPanelClasses(variant: SheetVariant): string {
  return cn(
    "pointer-events-auto relative flex flex-col bg-paper shadow-[var(--shadow-pop)] outline-none",
    LAYOUT[variant],
    TRANSITION,
    MOTION[variant],
    REDUCED_FADE,
  );
}

export const SHEET_BACKDROP_CLASS =
  "fixed inset-0 z-[70] bg-ink-900/45 transition-opacity duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:duration-[160ms] data-[starting-style]:opacity-0 data-[ending-style]:opacity-0";

/** 44px target, named by the visually hidden "Close" inside it. */
export const SHEET_CLOSE_CLASS =
  "-mr-2 -mt-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800";

const SWIPE_DIRECTION: Record<SheetVariant, "down" | "right"> = { sheet: "down", drawer: "right", dialog: "down" };

/**
 * Drag to dismiss: on for the bottom sheet and the side drawer, off on the centred
 * dialog (the photo viewer has its own gestures) and off under reduced motion.
 * The close button, Escape and a tap outside always close as well.
 */
export function sheetSwipeEnabled(variant: SheetVariant, reducedMotion: boolean): boolean {
  return variant !== "dialog" && !reducedMotion;
}

/** Title and description ids. `uid` comes from `useId`, so two sheets never share one. */
export function sheetIds(uid: string, labelledBy?: string): { titleId: string; descriptionId: string } {
  return { titleId: labelledBy ?? `${uid}-title`, descriptionId: `${uid}-desc` };
}

// --- background `inert` -------------------------------------------------------

/** The parts of an Element the helper touches (kept structural so it is testable without a DOM). */
export interface InertTarget {
  contains(other: unknown): boolean;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

// How many open sheets have marked each element; a nested or second sheet adds to the count,
// and the attribute is removed only when the last one closes.
const inertCount = new WeakMap<InertTarget, number>();

/**
 * Makes every child of `root` (normally `document.body`) that does not hold `keep`
 * (the sheet's portal) `inert`, so the page behind can be neither clicked, focused
 * nor read. An element that was already `inert` before is left as it is. Returns
 * the undo function.
 */
export function markBackgroundInert(keep: unknown, root: { children: ArrayLike<InertTarget> }): () => void {
  const marked: InertTarget[] = [];
  for (const el of Array.from(root.children)) {
    if (el === keep || el.contains(keep)) continue;
    const count = inertCount.get(el) ?? 0;
    if (count === 0 && el.hasAttribute("inert")) continue;
    if (count === 0) el.setAttribute("inert", "");
    inertCount.set(el, count + 1);
    marked.push(el);
  }
  return () => {
    for (const el of marked) {
      const left = (inertCount.get(el) ?? 1) - 1;
      if (left > 0) {
        inertCount.set(el, left);
      } else {
        inertCount.delete(el);
        el.removeAttribute("inert");
      }
    }
  };
}

// --- reduced motion -------------------------------------------------------------

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCE_QUERY).matches,
    () => true, // server: assume reduced, so no gesture is promised before the client knows
  );
}

// --- component ------------------------------------------------------------------

export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  variant = "sheet",
  className,
  labelledBy,
  keepMounted = false,
  initialFocus,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  /** sheet = bottom on mobile / centred from `sm`. drawer = right side. dialog = centred. */
  variant?: SheetVariant;
  className?: string;
  /** Id for the title element; the dialog is labelled by it. Defaults to a unique id. */
  labelledBy?: string;
  /** Keep the content in the DOM (hidden) while closed, so its state survives. */
  keepMounted?: boolean;
  /** Element to focus on open. Default: `[data-autofocus]` inside, otherwise the panel. */
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const uid = useId();
  const { titleId, descriptionId } = sheetIds(uid, labelledBy);
  const reducedMotion = usePrefersReducedMotion();
  const swipe = sheetSwipeEnabled(variant, reducedMotion);
  const popupRef = useRef<HTMLDivElement>(null);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);

  // The page behind is `inert` while open (Base UI itself only hides it from assistive tech).
  // Removed as soon as the sheet starts to close, so focus can return to the trigger.
  useEffect(() => {
    if (!open || !portal) return;
    return markBackgroundInert(portal, document.body);
  }, [open, portal]);

  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      modal
      swipeDirection={SWIPE_DIRECTION[variant]}
    >
      <Drawer.Portal ref={setPortal} keepMounted={keepMounted}>
        <Drawer.Backdrop className={SHEET_BACKDROP_CLASS} />
        {/* The viewport never takes the pointer itself: a tap beside the panel reaches the backdrop
            (and closes), and a kept-mounted closed sheet never blocks the page. */}
        <Drawer.Viewport className="pointer-events-none fixed inset-0 z-[70] flex outline-none">
          <Drawer.Popup
            ref={popupRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descriptionId : undefined}
            initialFocus={
              initialFocus ??
              (() => popupRef.current?.querySelector<HTMLElement>("[data-autofocus]") ?? popupRef.current ?? true)
            }
            data-base-ui-swipe-ignore={swipe ? undefined : ""}
            className={cn(sheetPanelClasses(variant), className)}
          >
            <Drawer.Content className="flex min-h-0 flex-1 flex-col">
              {swipe && variant === "sheet" ? (
                // A cue for the gesture on phones; never the only way to close.
                <span aria-hidden="true" className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-ink-300 sm:hidden" />
              ) : null}

              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-ink-200 px-5 py-4">
                <div className="min-w-0">
                  <Drawer.Title id={titleId} className="text-lg">
                    {title}
                  </Drawer.Title>
                  {description ? (
                    <Drawer.Description id={descriptionId} className="mt-0.5 text-sm text-ink-600">
                      {description}
                    </Drawer.Description>
                  ) : null}
                </div>
                <Drawer.Close type="button" className={SHEET_CLOSE_CLASS}>
                  <X aria-hidden="true" className="h-5 w-5" />
                  <span className="sr-only">Close</span>
                </Drawer.Close>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>

              {footer ? (
                <div className="shrink-0 border-t border-ink-200 bg-paper px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
                  {footer}
                </div>
              ) : null}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
