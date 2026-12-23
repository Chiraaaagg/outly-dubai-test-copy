"use client";

import { useEffect, useRef, type RefObject } from "react";

/** Layers that belong to the panel that opened them although they are drawn elsewhere in the page. */
const LAYER = '[role="dialog"], [data-slot="autocomplete-popup"]';

/**
 * When the control in use removes itself, focus goes to its panel instead of the top of the page.
 * Like the new-booking form's version, but this screen also opens dialogs: a closing dialog first gives
 * focus back to its own opener, so the test runs one frame later and ignores what happens inside a layer.
 * `bar`: the panel's button on small screens, outside the panel.
 */
export function useKeepFocus(panel: RefObject<HTMLElement | null>, bar?: RefObject<HTMLElement | null>) {
  const inside = useRef(false);
  useEffect(() => {
    const track = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target || target.closest(LAYER)) return;
      inside.current = Boolean(panel.current?.contains(target) || bar?.current?.contains(target));
    };
    document.addEventListener("focusin", track);
    document.addEventListener("pointerdown", track, true);
    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("pointerdown", track, true);
    };
  }, [panel, bar]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (inside.current && document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });
}
