/**
 * After-sale contracts for the staff Desk (docs/backend/34-after-sale-screens-plan.md, section 9 last).
 *
 * Owned by the lead. A vocabulary, not a service: no "server-only", env, db or logger imports, so the admin screens
 * can import it. Money is a whole number of minor units. Moments are ISO 8601 strings in UTC, travel dates are Dubai
 * dates ("YYYY-MM-DD"), and times of day are "HH:mm" on the 24-hour clock.
 */

import type { Currency } from "@/lib/types";
import type { Actor } from "@/server/lib/actor";
import type { DeskActor, DeskSaleRow, DeskTone } from "./contracts";

/* -------------------------------------------------------------- team notes */

export const NOTE_MAX = 500;
/** Newest notes shown on the file. */
export const NOTES_SHOWN = 50;
export interface TeamNote {
  id: string;
  who: string;
  at: string;
  text: string;
}
export interface DeskNotesService {
  /** Newest first, at most `NOTES_SHOWN`. */
  list(actor: DeskActor, fileId: string): Promise<TeamNote[]>;
  add(actor: DeskActor, fileId: string, text: string): Promise<TeamNote>;
}

/* ---------------------------------------------------------- client history */

export interface ClientHistoryView {
  /** Exact up to 99; 100 means "99 or more". */
  count: number;
  /** `href` only for someone who may open that booking. */
  last: { title: string; date: string; href: string | null };
}
/** The client already holds this activity on this date. The reference only for someone who may open it. */
export interface SameActivityView {
  reference: string | null;
}

/* --------------------------------------------------------- change requests */

export type ChangeKind = "date" | "guests" | "name" | "hotel" | "other";
export type ChangeOutcome = "changed" | "rebooked" | "refused" | "withdrawn";
export const CHANGE_KINDS: Record<ChangeKind, string> = {
  date: "New date or time",
  guests: "More or fewer guests",
  name: "Name correction",
  hotel: "Pickup hotel",
  other: "Something else",
};
export const CHANGE_OUTCOMES: Record<ChangeOutcome, string> = {
  changed: "Changed by the operator",
  rebooked: "Cancelled and booked again",
  refused: "Refused",
  withdrawn: "Client withdrew",
};
/** "Changed by the operator" stays hidden, and is refused by the service, until TravelDesk confirms in writing that they do this. */
export const OPERATOR_CHANGES_OFFERED: boolean = false;
export const CHANGE_DETAILS_MIN = 5;
export const CHANGE_DETAILS_MAX = 500;
export const CHANGE_REASON_MAX = 300;
export const CHANGE_REFERENCE_MAX = 40;
export const CHANGE_EVIDENCE_MAX = 120;
/** Four hours counted between 9:00 and 21:00 in Dubai, or the start of the activity if that comes first. */
export const CHANGE_ANSWER_HOURS = 4;
export const CHANGE_DAY_OPENS = "09:00";
export const CHANGE_DAY_CLOSES = "21:00";

export interface ChangeRequestView {
  id: string;
  orderItemId: string;
  kind: ChangeKind;
  details: string;
  wantedDate: string | null;
  askedBy: string;
  /** The reader wrote it: the screen says "you". */
  mine: boolean;
  askedAt: string;
  answerBy: string;
  closed: { outcome: ChangeOutcome; by: string; mine: boolean; at: string; reason: string | null; newReference: string | null } | null;
}
/** What one booked activity shows about changes. */
export interface ChangeSlot {
  orderItemId: string;
  /** "Desert Safari, Fri 25 Dec": names the booking in the form. */
  what: string;
  /** The open request, or null. */
  open: ChangeRequestView | null;
  /** The newest closed one, or null. */
  last: ChangeRequestView | null;
  /** True when a request can be recorded now: the activity is booked, not over, and nothing is open. */
  canAsk: boolean;
  /** This person may close it (`desk.approve`, or `orders.cancel` with `refunds.initiate`). */
  canAnswer: boolean;
  /** The booking was cancelled while the request was open. */
  cancelledSince: boolean;
  /** The page where it is answered, for someone who may answer it there; else null. */
  answerHref: string | null;
}
export interface OpenChangeInput {
  orderItemId: string;
  kind: ChangeKind;
  wantedDate?: string;
  details: string;
}
export interface CloseChangeInput {
  id: string;
  outcome: ChangeOutcome;
  /** Refused: the reason to tell the client. Changed: what was agreed. */
  reason?: string;
  newReference?: string;
  evidenceRef?: string;
}
export interface ChangeQueueRow {
  request: ChangeRequestView;
  reference: string;
  href: string | null;
  clientName: string;
  phoneMasked: string;
  title: string;
  travelDate: string;
  cancelledSince: boolean;
}
export const CHANGE_PAGE_SIZE = 25;
export interface ChangeRequestService {
  /** A second press answers the request that is already open. */
  open(actor: Actor, input: OpenChangeInput): Promise<ChangeRequestView>;
  close(actor: Actor, input: CloseChangeInput): Promise<ChangeRequestView>;
  /** Open requests, oldest deadline first. Only for people who see all bookings. */
  listOpen(actor: Actor, page: number): Promise<{ rows: ChangeQueueRow[]; total: number; page: number; pageSize: number }>;
  countOpen(actor: Actor): Promise<number>;
  /** One slot per item of the order, in item order. The caller must be able to open the booking; checked again here. */
  forOrder(actor: Actor, orderId: string): Promise<ChangeSlot[]>;
  /** Of these orders, those with requests: a mark that changes with every request and answer, and until when the open one is answered. No access check: only for orders the reader may see. */
  ofOrders(orderIds: readonly string[]): Promise<Map<string, { mark: string; answerBy: string | null }>>;
}

/* ------------------------------------------------------------ all bookings */

export type BookingStateFilter = "all" | "booked" | "waiting" | "failed" | "done" | "cancelled" | "person";
export type BookingSource = "desk" | "website" | "manual";
export const BOOKING_SOURCES: Record<BookingSource, string> = { desk: "Desk", website: "Website", manual: "Manual" };
export const BOOKINGS_PAGE_SIZE = 25;
export const BOOKINGS_MAX_PAGES = 40;
export const BOOKINGS_MAX_DAYS = 92;
export const BOOKINGS_EXPORT_MAX = 5_000;

/** Filters after the address was read (`readBookingQuery`, booking-list-query.ts). */
export interface BookingFilters {
  /** Trimmed. Empty: no search. */
  q: string;
  /** Dubai dates, both set or both null. */
  from: string | null;
  to: string | null;
  state: BookingStateFilter;
  source: BookingSource | "all";
  /** admin_users.id of the seller, or null for all. */
  soldBy: string | null;
  noPickupTime: boolean;
  /** From 1. */
  page: number;
}
/** One booked activity. Never holds cost, margin, email or a full phone. */
export interface BookingRow {
  orderId: string;
  orderItemId: string;
  reference: string;
  /** The Desk file or the booking page this person may open; null shows the reference as text. */
  href: string | null;
  source: BookingSource;
  soldBy: string | null;
  travelDate: string;
  startTime: string | null;
  /** Tickets without a start time. */
  openDated: boolean;
  /** Null: no pickup. `time` null: not known yet. */
  pickup: { hotel: string; time: string | null } | null;
  /** The pill "No pickup time yet". */
  pickupTimeMissing: boolean;
  clientName: string;
  phoneMasked: string;
  title: string;
  option: string | null;
  guests: string;
  state: { text: string; tone: DeskTone };
  needsPerson: boolean;
  /** Day view only: the client's own request, then the newest team note. */
  specialRequest: string | null;
  teamNote: string | null;
}
export interface BookingExportRow extends Omit<BookingRow, "href" | "phoneMasked" | "specialRequest" | "teamNote" | "needsPerson" | "pickupTimeMissing"> {
  /** Last four digits. */
  phoneLast4: string;
  saleMinor: number;
  currency: Currency;
  paidAt: string | null;
  operatorReference: string | null;
}
export interface BookingListService {
  /** Whether this person sees every booking (`all`) or their own Desk bookings (`own`). Forbidden for anyone else. */
  scope(actor: Actor): "all" | "own";
  list(actor: Actor, filters: BookingFilters): Promise<{ rows: BookingRow[]; total: number; page: number; pageSize: number }>;
  /** For people who see all; null for the rest. */
  counts(actor: Actor): Promise<{ refundsWaiting: number; changeRequests: number; tomorrowWithoutPickupTime: number } | null>;
  /** Everyone who sold on the Desk, by name, for the "Sold by" filter. Only for people who see all. */
  sellers(actor: Actor): Promise<{ id: string; name: string }[]>;
  /** Needs `desk.approve`. At most `BOOKINGS_EXPORT_MAX` rows; `total` says how many there are. Writes no audit row: the route does. */
  exportRows(actor: Actor, filters: BookingFilters): Promise<{ rows: BookingExportRow[]; total: number }>;
}

/* ---------------------------------------------------------- sales by agent */

/** Dubai days, by the time the client paid. */
export interface SalesRange {
  from: string;
  to: string;
}
export const SALES_MAX_DAYS = 92;
export const SALES_PAGE_SIZE = 25;
export interface AgentSalesRow {
  staffId: string;
  name: string;
  sales: number;
  /** Before cancellations: the stored AED value the limits use. */
  valueAedMinor: number;
  byQr: number;
  byLink: number;
  cancelled: number;
  cancelledAedMinor: number;
  notReviewed: number;
}
export interface AgentSales {
  rows: AgentSalesRow[];
  all: Omit<AgentSalesRow, "staffId" | "name">;
}
export interface DeskSalesSummaryService {
  byAgent(actor: DeskActor, range: SalesRange): Promise<AgentSales>;
  /** Everyone who has a Desk sale, by name: the "Sold by" filter of the review tabs. */
  sellers(actor: DeskActor): Promise<{ id: string; name: string }[]>;
}
export interface DeskSalesFilter {
  reviewed: boolean;
  range?: SalesRange | null;
  soldBy?: string | null;
  page?: number;
}
export interface DeskSalesPage {
  rows: DeskSaleRow[];
  total: number;
  page: number;
  pageSize: number;
}
