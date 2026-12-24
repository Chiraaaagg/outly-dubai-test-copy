"use client";

import { useEffect, useRef, useState } from "react";

/**
 * How far the server's clock is ahead of this computer's. Each answer can only arrive late, never early, so the
 * largest difference seen is the best one. Kept across pages: the browser's Back shows an old page with an old time.
 */
let ahead = -Infinity;

/** The page's clock in server time, once a second. Starts at the time the page was drawn, so both sides draw the same text. */
export function useClock(serverNow: number): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    ahead = Math.max(ahead, serverNow - Date.now());
    const tick = () => setNow(Date.now() + ahead);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [serverNow]);
  return now;
}

/** Which of the spoken moments of a countdown has passed: 2 minutes, 1 minute, the end. 3 is none of them. */
export function countdownMark(leftMs: number): 0 | 1 | 2 | 3 {
  return leftMs <= 0 ? 0 : leftMs <= 60_000 ? 1 : leftMs <= 120_000 ? 2 : 3;
}

/** Says a countdown at 2 minutes, at 1 minute and at the end, through the page's one live region. */
export function useCountdownNotice(name: string, endsAt: string | null, now: number, say: (text: string) => void) {
  const last = useRef<{ endsAt: string | null; mark: number }>({ endsAt: null, mark: 3 });
  const mark = endsAt ? countdownMark(Date.parse(endsAt) - now) : 3;
  useEffect(() => {
    const before = last.current;
    last.current = { endsAt, mark };
    // A new countdown starts silent, wherever it starts.
    if (!endsAt || before.endsAt !== endsAt || mark >= before.mark) return;
    say(mark === 0 ? `${name} ended` : `${name}: ${mark} ${mark === 1 ? "minute" : "minutes"} left`);
  }, [name, endsAt, mark, say]);
}
