import type { Currency } from "@/lib/types";

/**
 * Shared formatting for the staff Desk (docs/backend/31-staff-booking-workspace-plan.md).
 *
 * The Desk always shows Dubai time (UTC+4, no daylight saving), whatever the
 * browser or the console's SLA zone is set to: activities start on Dubai time.
 * Every formatter names its zone and locale, so the server and the browser
 * print the same text. Pure: no React, no I/O.
 */

const TZ = "Asia/Dubai";

/** Epoch milliseconds, an ISO string (as the contracts carry times) or a Date. */
export type Instant = number | string | Date;

export const toMs = (at: Instant): number => (typeof at === "number" ? at : typeof at === "string" ? Date.parse(at) : at.getTime());

const part = (at: Instant, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...o }).format(toMs(at));

/* ------------------------------------------------------------------- dates */

/** The Dubai calendar date of a moment, "YYYY-MM-DD". */
export function dateKey(at: Instant = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(toMs(at));
}

export function addDays(key: string, n: number): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The moment a Dubai date and "HH:mm" stand for. */
export const startMs = (key: string, time: string): number => Date.parse(`${key}T${time}:00+04:00`);

/** "15:00" */
export const fmtTime = (at: Instant): string => part(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Fri 25 Dec" */
export const fmtDay = (at: Instant): string => `${part(at, { weekday: "short" })} ${part(at, { day: "numeric" })} ${part(at, { month: "short" })}`;
/** "Fri 25 Dec" from a "YYYY-MM-DD" service date. */
export const fmtKey = (key: string): string => fmtDay(startMs(key, "12:00"));
/** "Fri 25 Dec, 15:00" */
export const fmtDayTime = (at: Instant): string => `${fmtDay(at)}, ${fmtTime(at)}`;

/** "3:00 pm" from "15:00", for messages to clients. */
export function fmt12(time: string): string {
  const [h = NaN, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/* ------------------------------------------------------------------- money */

/** "AED 1,234.50" from fils. Show it through `PriceText`, which draws the dirham sign. */
export function fmtAed(minor: number): string {
  return fmtMinor(minor, "AED");
}

/** Whole minor units in their own currency: "AED 1,234.50", "INR 56,000.00". */
export function fmtMinor(minor: number, currency: Currency): string {
  const amount = (Math.abs(minor) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${minor < 0 ? "-" : ""}${currency} ${amount}`;
}

/** "15.4%" from basis points. */
export const fmtBps = (bps: number): string => `${(bps / 100).toFixed(1)}%`;

/* --------------------------------------------------------------- countdown */

/** Time left: "9:05" under an hour, "3 h 20 min" above it, "0:00" once it is over. */
export function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  if (h > 0) return `${h} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ people */

export function fmtGuests(adults: number, children: number): string {
  const a = `${adults} adult${adults === 1 ? "" : "s"}`;
  return children ? `${a}, ${children} child${children === 1 ? "" : "ren"}` : a;
}

export const digitsOf = (phone: string): string => phone.replace(/\D/g, "");
