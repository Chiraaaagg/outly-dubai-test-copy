"use client";

import { useEffect, useRef } from "react";

type Page = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/**
 * Calls `run` every `everyMs` while the tab is in front, and once when the tab
 * comes back. A hidden tab asks for nothing. With `everyMs` null only the
 * return to the tab counts. Returns the stop function.
 */
export function startPoll(page: Page, run: () => void, everyMs: number | null): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => clearInterval(timer);
  const start = () => {
    stop();
    if (everyMs !== null && page.visibilityState !== "hidden") timer = setInterval(run, everyMs);
  };
  const onChange = () => {
    if (page.visibilityState !== "hidden") run();
    start();
  };
  start();
  page.addEventListener("visibilitychange", onChange);
  return () => {
    stop();
    page.removeEventListener("visibilitychange", onChange);
  };
}

/**
 * Calls `back` when the tab becomes visible or its window gets the focus, and `away` when the tab is hidden. A window
 * beside another one stays visible, so only the focus tells that the person is back. Returns the stop function.
 */
export function onTabReturn(page: Page, win: Pick<Window, "addEventListener" | "removeEventListener">, back: () => void, away: () => void): () => void {
  const onFocus = () => {
    if (page.visibilityState !== "hidden") back();
  };
  const onChange = () => (page.visibilityState === "hidden" ? away() : back());
  page.addEventListener("visibilitychange", onChange);
  win.addEventListener("focus", onFocus);
  return () => {
    page.removeEventListener("visibilitychange", onChange);
    win.removeEventListener("focus", onFocus);
  };
}

export function usePoll(run: () => void, everyMs: number | null) {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => startPoll(document, () => latest.current(), everyMs), [everyMs]);
}
