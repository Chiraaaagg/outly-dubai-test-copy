"use client";

import { useEffect, useRef } from "react";

/**
 * The booking sheet's footer: the running total and the primary button
 * (preview P11), shared by the product widget and the combo panel (frontend
 * review 140, Batch 3 review S2).
 *
 *  - Only the total and the button stay at the bottom of the sheet's scroll
 *    area; the next-step line and the payment marks scroll with the fields.
 *  - Sticky only when the screen has the height for it (560px and up). On a
 *    short or landscape screen (640 x 360, the 200% zoom case) the block is
 *    in the flow, so it never covers the fields.
 *  - While it is sticky, `useSheetFooterGuard` gives the sheet's scroll area
 *    a bottom scroll padding equal to the footer's height and scrolls a
 *    focused field out from under it (WCAG 2.2 "Focus not obscured").
 *
 * The sheet body has 1.25rem side and 1rem bottom padding; the footer reaches
 * over both.
 */
export const SHEET_FOOTER_CLASS =
  "-mx-5 border-t border-ink-200 bg-paper px-5 pb-4 pt-3 [@media(min-height:560px)]:sticky [@media(min-height:560px)]:bottom-[-1rem] [@media(min-height:560px)]:z-10";

/** The nearest ancestor that scrolls vertically: the sheet's body. */
function scrollArea(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

/** How far a field's bottom edge sits under the footer's top edge (0 when clear). Pure, for the unit test. */
export function coveredBy(field: Pick<DOMRect, "bottom">, footer: Pick<DOMRect, "top">): number {
  return Math.max(0, field.bottom - footer.top);
}

/**
 * Keeps focused fields clear of the sticky footer. Put the returned ref on the
 * footer block; `enabled` only in the booking sheet. Display only: it reads
 * sizes and scrolls, nothing else.
 */
export function useSheetFooterGuard(enabled: boolean) {
  const footerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const footer = footerRef.current;
    const root = footer?.parentElement;
    if (!enabled || !footer || !root) return;
    let area: HTMLElement | null = null;
    const sticky = () => getComputedStyle(footer).position === "sticky";

    const sync = () => {
      area ??= scrollArea(footer);
      if (area) area.style.scrollPaddingBottom = sticky() ? `${footer.offsetHeight}px` : "";
    };
    sync();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(footer);
    // The height breakpoint can switch the footer between sticky and in-flow without its size changing.
    window.addEventListener("resize", sync);

    let frame = 0;
    const onFocusIn = (e: FocusEvent) => {
      const field = e.target;
      if (!(field instanceof HTMLElement) || footer.contains(field)) return;
      cancelAnimationFrame(frame);
      // After the browser's own focus scroll, which may already have honoured the scroll padding.
      frame = requestAnimationFrame(() => {
        if (!sticky()) return;
        if (coveredBy(field.getBoundingClientRect(), footer.getBoundingClientRect()) > 0) field.scrollIntoView({ block: "center" });
      });
    };
    root.addEventListener("focusin", onFocusIn);

    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      window.removeEventListener("resize", sync);
      root.removeEventListener("focusin", onFocusIn);
      if (area) area.style.scrollPaddingBottom = "";
    };
  }, [enabled]);

  return footerRef;
}
