import { parseDateKey } from "./utils";

/**
 * Cart clash check (frontend review 140, package B4-2, preview P14).
 *
 * Two lines on the same day clash when they start less than four hours apart,
 * or when the earlier one is still running (start plus its duration) when the
 * later one starts. Times are compared in minutes, not by the hour digits, so
 * 09:59 and 13:00 (3 h 01 min apart) clash and 09:00 and 13:00 do not. A line
 * whose time is not a clock time ("Flexible", a combo's "We'll sequence your
 * slots") is never part of a clash.
 *
 * Display only: nothing here changes the cart or what is sent anywhere.
 */

/** Starts closer together than this, on one day, are a clash. */
export const CLASH_WINDOW_MINUTES = 240;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "2026-12-05" → "Sat 5 Dec". Fixed words, so the server and the browser agree. */
export function shortDay(dateKey: string): string {
  const d = parseDateKey(dateKey);
  if (Number.isNaN(d.getTime())) return dateKey;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/**
 * Minutes after midnight for "09:00", "9:30", "17:00" or "5:30 pm"; null for
 * anything that is not a clock time.
 */
export function startMinutes(time: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(?:([ap])\.?\s*m\.?)?\s*$/i.exec(time);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (min > 59) return null;
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === "p" ? 12 : 0);
  } else if (h > 23) {
    return null;
  }
  return h * 60 + min;
}

export interface ClashLine {
  id: string;
  title: string;
  date: string;
  time: string;
  durationMinutes: number;
}

export interface Clash<T extends ClashLine = ClashLine> {
  date: string;
  /** The line that starts first. */
  first: T;
  second: T;
}

/** Every pair of lines that clash, by day, in start order. */
export function findClashes<T extends ClashLine>(lines: readonly T[]): Clash<T>[] {
  const byDate = new Map<string, { line: T; start: number }[]>();
  for (const line of lines) {
    const start = startMinutes(line.time);
    if (start === null) continue;
    byDate.set(line.date, [...(byDate.get(line.date) ?? []), { line, start }]);
  }
  const out: Clash<T>[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const timed = byDate.get(date)!.sort((a, b) => a.start - b.start);
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length; j++) {
        const a = timed[i];
        const b = timed[j];
        const gap = b.start - a.start;
        const stillRunning = a.line.durationMinutes > 0 && a.start + a.line.durationMinutes > b.start;
        if (gap < CLASH_WINDOW_MINUTES || stillRunning) out.push({ date, first: a.line, second: b.line });
      }
    }
  }
  return out;
}

/** "Dubai Frame at 09:00 and Marina cruise at 12:30 are close together on Sat 5 Dec." */
export function clashSentence(c: Clash): string {
  return `${c.first.title} at ${c.first.time.trim()} and ${c.second.title} at ${c.second.time.trim()} are close together on ${shortDay(c.date)}.`;
}
