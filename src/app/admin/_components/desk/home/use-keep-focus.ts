"use client";

import { useEffect, useRef, type RefObject } from "react";

/** When the control in use removes itself, focus goes to its panel instead of the top of the page. */
export function useKeepFocus(panel: RefObject<HTMLElement | null>) {
  const inside = useRef(false);
  useEffect(() => {
    const track = (e: Event) => void (inside.current = Boolean(panel.current?.contains(e.target as Node)));
    document.addEventListener("focusin", track);
    document.addEventListener("pointerdown", track, true);
    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("pointerdown", track, true);
    };
  }, [panel]);
  useEffect(() => {
    if (inside.current && document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
  });
}
