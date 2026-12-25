import { dubaiToday } from "@/lib/utils";
import { BOOKINGS_MAX_DAYS, type BookingFilters, type BookingSource, type BookingStateFilter } from "./after-sale-contracts";

/**
 * The address of "All bookings" (doc 34 §3.1): what it asks for, and the way back to an address.
 * The page, its filters and the CSV route read it here, so all three answer the same question.
 *
 * Pure: no "server-only", env, db or logger imports; the filters run in the browser.
 */

export const BOOKINGS_PATH = "/admin/bookings/all";
export const BOOKINGS_EXPORT_PATH = "/admin/bookings/export";
export const SEARCH_MIN = 2;
const SEARCH_MAX = 120;

export const STATE_WORDS: Record<BookingStateFilter, string> = {
  all: "All",
  booked: "Booked",
  waiting: "Waiting for payment or confirmation",
  failed: "Payment failed",
  done: "Done",
  cancelled: "Cancelled or refunded",
  person: "Needs a person",
};

/** The address as typed. Empty strings where nothing was chosen. */
export interface BookingQuery {
  q: string;
  day: "today" | "tomorrow" | "any" | null;
  from: string;
  to: string;
  state: BookingStateFilter;
  source: BookingSource | "all";
  /** admin_users.id, or "all". */
  by: string;
  noPickup: boolean;
  page: number;
}

/** The travel dates a query stands for. */
export interface BookingSpan {
  from: string | null;
  to: string | null;
  /** The preset that is on; null for a typed range. */
  preset: "today" | "tomorrow" | "any" | null;
  /** A search without a date chosen by hand looks at every date. */
  ignored: boolean;
  /** Why nothing is asked, in words. */
  problem: string | null;
}

type RawParams = URLSearchParams | Record<string, string | string[] | undefined>;

function one(params: RawParams, key: string): string {
  if (params instanceof URLSearchParams) return params.get(key) ?? "";
  const v = params[key];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}
const pick = <T extends string>(v: string, all: readonly T[], other: T): T => ((all as readonly string[]).includes(v) ? (v as T) : other);

const dayMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
const addDays = (key: string, n: number) => new Date(dayMs(key) + n * 86_400_000).toISOString().slice(0, 10);
const daysIn = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / 86_400_000) + 1;
/** A real calendar day of this century: "2026-02-31" is none. */
const dateOr = (v: string) => (/^20\d{2}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayMs(v)) && addDays(v, 0) === v ? v : "");

function queryOf(params: RawParams): BookingQuery {
  const page = Number(one(params, "page"));
  return {
    // Control characters have no place in a search, and the database refuses a NUL.
    q: one(params, "q").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, SEARCH_MAX),
    day: pick(one(params, "day"), ["today", "tomorrow", "any", ""] as const, "") || null,
    from: dateOr(one(params, "from")),
    to: dateOr(one(params, "to")),
    state: pick(one(params, "state"), Object.keys(STATE_WORDS) as BookingStateFilter[], "all"),
    source: pick(one(params, "source"), ["all", "desk", "website", "manual"] as const, "all"),
    by: one(params, "by") || "all",
    noPickup: one(params, "nopickup") === "on",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

/** A typed range replaces the preset. One date alone opens the longest window on its other side. */
function spanOf(q: BookingQuery, today: string): BookingSpan {
  if (q.from || q.to) {
    const from = q.from || addDays(q.to, 1 - BOOKINGS_MAX_DAYS);
    const to = q.to || addDays(q.from, BOOKINGS_MAX_DAYS - 1);
    const problem = from > to ? "The To date is before the From date." : daysIn(from, to) > BOOKINGS_MAX_DAYS ? `Pick ${BOOKINGS_MAX_DAYS} days or fewer.` : null;
    return { from, to, preset: null, ignored: false, problem };
  }
  if (q.day === "any" || (q.q && !q.day)) return { from: null, to: null, preset: "any", ignored: !q.day, problem: null };
  const preset = q.day === "tomorrow" ? "tomorrow" : "today";
  const day = preset === "tomorrow" ? addDays(today, 1) : today;
  return { from: day, to: day, preset, ignored: false, problem: null };
}

/** One travel day: the list reads as a day sheet, with notes and "Print this list". */
export const isDayView = (s: Pick<BookingSpan, "from" | "to">): boolean => s.from !== null && s.from === s.to;

/** `filters` is null when the address asks nothing that can be answered: dates that cannot be, or a search that is too short. */
export function readBookingQuery(params: RawParams, today: string = dubaiToday()): { query: BookingQuery; span: BookingSpan; tooShort: boolean; filters: BookingFilters | null } {
  const query = queryOf(params);
  const span = spanOf(query, today);
  const tooShort = query.q.length > 0 && query.q.length < SEARCH_MIN;
  const filters: BookingFilters | null =
    span.problem || tooShort
      ? null
      : { q: query.q, from: span.from, to: span.to, state: query.state, source: query.source, soldBy: query.by === "all" ? null : query.by, noPickupTime: query.noPickup, page: query.page };
  return { query, span, tooShort, filters };
}

/** The address of a query; what is not chosen is left out. */
export function bookingsHref(q: Partial<BookingQuery>, path: string = BOOKINGS_PATH): string {
  const s = new URLSearchParams();
  if (q.q) s.set("q", q.q);
  if (q.day) s.set("day", q.day);
  if (q.from) s.set("from", q.from);
  if (q.to) s.set("to", q.to);
  if (q.state && q.state !== "all") s.set("state", q.state);
  if (q.source && q.source !== "all") s.set("source", q.source);
  if (q.by && q.by !== "all") s.set("by", q.by);
  if (q.noPickup) s.set("nopickup", "on");
  if (q.page && q.page > 1) s.set("page", String(q.page));
  const text = s.toString();
  return text ? `${path}?${text}` : path;
}
