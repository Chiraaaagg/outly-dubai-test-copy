import { customerTimeslot } from "@/lib/timeslot";
import { CHANGE_ANSWER_HOURS, CHANGE_DAY_CLOSES, CHANGE_DAY_OPENS } from "./after-sale-contracts";

/**
 * Until when a manager answers a change request (doc 34 section 3.3): four hours counted between 9:00 and 21:00 in
 * Dubai, or the start of the activity if that comes first. Pure. Dubai is UTC+4 all year.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DUBAI_OFFSET = 4 * HOUR;

/** "09:00" as milliseconds after midnight. */
const clockMs = (time: string): number => Number(time.slice(0, 2)) * HOUR + Number(time.slice(3, 5)) * 60_000;
const OPENS = clockMs(CHANGE_DAY_OPENS);
const CLOSES = clockMs(CHANGE_DAY_CLOSES);

/** The moment `askedAt` plus the answer hours, counting only the working hours of each Dubai day. */
export function workingHoursAfter(askedAt: number): number {
  let left = CHANGE_ANSWER_HOURS * HOUR;
  let midnight = Math.floor((askedAt + DUBAI_OFFSET) / DAY) * DAY - DUBAI_OFFSET;
  for (;;) {
    const from = Math.max(askedAt, midnight + OPENS);
    const open = Math.max(0, midnight + CLOSES - from);
    if (left <= open) return from + left;
    left -= open;
    midnight += DAY;
  }
}

/** The start of a booked activity, or null when no time is known: a day alone gives none. */
export function activityStart(serviceDate: string, startMinutes: number | null | undefined, timeslot: string | null): number | null {
  const midnight = Date.parse(`${serviceDate}T00:00:00Z`) - DUBAI_OFFSET;
  if (typeof startMinutes === "number") return midnight + startMinutes * 60_000;
  const time = customerTimeslot(timeslot);
  return time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? midnight + clockMs(time) : null;
}

/** An activity that has already started sets no limit: the request would be late when it is saved. */
export function changeAnswerBy(askedAt: Date, start: number | null): Date {
  const asked = askedAt.getTime();
  const normal = workingHoursAfter(asked);
  return new Date(start !== null && start > asked ? Math.min(normal, start) : normal);
}
