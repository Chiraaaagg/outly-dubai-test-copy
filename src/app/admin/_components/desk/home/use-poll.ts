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

export function usePoll(run: () => void, everyMs: number | null) {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => startPoll(document, () => latest.current(), everyMs), [everyMs]);
}
