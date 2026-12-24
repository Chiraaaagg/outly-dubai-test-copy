const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * How long an open page of a finished booking waits before it asks again. Nothing is expected, but the client or our
 * team may still cancel. Slower the longer the page stays as it is, and null (stop) once the day after the activity is over.
 *
 * `lastDay` is the last activity day ("2026-12-30", Dubai). Without one the page does not ask.
 */
export function quietPollMs(unchangedMs: number, lastDay: string | null, now: number): number | null {
  const until = lastDay ? Date.parse(`${lastDay}T00:00:00+04:00`) + 2 * DAY : NaN;
  if (!(now < until)) return null;
  if (unchangedMs < 10 * MINUTE) return MINUTE;
  return unchangedMs < 60 * MINUTE ? 2 * MINUTE : 5 * MINUTE;
}
