/**
 * What a booking file's stored facts mean, and the words for it (plan 1.4, 1.12, 2.14).
 *
 * Pure: no "server-only", env, db or logger imports. `desk-status.service.ts` reads the
 * facts; everything a person sees about a state is decided here and nowhere else.
 *
 * Rules that never bend:
 *  - A state is on because its own event is stored, never because an earlier one was or
 *    because time went by. A card that is only approved is not "paid".
 *  - "Booked" needs a booking TravelDesk confirmed, and a full charge.
 *  - Anything unclear or stopped is `attention`. It never reads as booked, and never as
 *    free to book again.
 */

import type { Currency } from "@/lib/types";
import { CLIENT_ASKED_TEXT, REFUND_STARTING_TEXT, type DeskLabel, type DeskPhase, type DeskRefusalCode, type DeskSellStop, type DeskTone, type PayLinkCloseReason } from "./contracts";

/* ------------------------------------------------------------------- facts */

/** The open cancellation request of an item. */
export interface DeskCancelFacts {
  /** `waiting`: TravelDesk has to answer. `asked`: the client asked our team, nothing is cancelled yet. */
  kind: "waiting" | "asked";
  /** Our team has TravelDesk cancel it by hand (doc 32). */
  manual: boolean;
  /** A cancel was sent before that, so TravelDesk may have made it already: the ticket is not offered. */
  checking: boolean;
  /** Without an answer for too long. */
  late: boolean;
  /** What a manual one pays back: what TravelDesk returns once that is recorded, and until then the most it can be (`upTo`). Null for the others, and when it cannot be told. */
  percent: number | null;
  refundMinor: number | null;
  upTo: boolean;
  /** `asked` only, and only when the client asked while cancelling was free: when that time ends, and when the activity starts. */
  free: { until: string; start: string } | null;
  at: string;
}

/** One order item: its newest supplier booking and whether its ticket passed our checks. */
export interface DeskItemFacts {
  /** `supplier_bookings.state`, null before the first attempt. */
  booking: string | null;
  /** The booking is flagged for a person. */
  flagged: boolean;
  confirmedAt: string | null;
  /** TravelDesk had confirmed it, whatever became of it. `confirmedAt` alone is no proof. */
  wasConfirmed: boolean;
  ticketIssued: boolean;
  ticketReadyAt: string | null;
  cancel: DeskCancelFacts | null;
}

export interface DeskOrderFacts {
  id: string;
  quoteId: string | null;
  placedAt: string;
  /** `orders.status`. */
  status: string;
  viaLink: boolean;
  /** Staff cancelled the payment: its authorisations were taken back. */
  cancelRequested: boolean;
  /** We hold the address of the provider's page. False when the provider has not answered yet. */
  pageReady: boolean;
  /** Until when the provider's page may take money. */
  payUntil: string | null;
  /** `payment_sagas.state`. */
  saga: string | null;
  sagaFlagged: boolean;
  /** The provider says the full amount is charged. A card approval alone is false. */
  captured: boolean;
  refundStarted: boolean;
  /** The newest refund arrived and none is on its way. A cancellation leaves the order's own status as it was sold. */
  refundDone: boolean;
  /** Cancelled, and TravelDesk returned nothing: there is no refund, and nobody has to act. */
  noRefund: boolean;
  /** Why the money went back (`customer_remedies.reason`). */
  remedy: string | null;
  items: DeskItemFacts[];
  /** The last stored event of this order, for the polling pace. */
  changedAt: string;
}

export interface DeskLinkFacts {
  id: string;
  issuedAt: string;
  expiresAt: string;
  pressedAt: string | null;
  closedAt: string | null;
  closeReason: PayLinkCloseReason | null;
  /** The link closed because it cannot be sold any more. */
  noSeats: boolean;
}

export interface DeskTicketFacts {
  openedAt: string | null;
  chatOpenedAt: string | null;
  emailedAt: string | null;
}

export interface DeskFacts {
  movedToManual: boolean;
  /** Why the last price check said no. */
  refusal: { code: DeskRefusalCode; at: string } | null;
  check: { quoteId: string; totalMinor: number; totalAedMinor: number; checkedAt: string; expiresAt: string } | null;
  /** Sent for approval and not answered yet (`deskApprovalState`). */
  requestedAt: string | null;
  /** The newest approval that can still be used, with its total. */
  approval: { approvedAt: string; expiresAt: string; totalMinor: number } | null;
  /** The newest payment link of the file. */
  link: DeskLinkFacts | null;
  /** The newest Desk order of the file. */
  order: DeskOrderFacts | null;
  ticket: DeskTicketFacts;
}

/* ------------------------------------------------------------------- stage */

/** What makes the same phase read differently. */
export type DeskTwist =
  | "check_ended"
  | "no_seats"
  | "page_opened"
  | "no_page"
  | "closing"
  | "late"
  | "held_back"
  | "paid_before_cancel"
  | "refund_due"
  | "cancelling"
  | "cancelled"
  /** Cancelled through the API a moment ago: our refund opens by itself. */
  | "refund_starting"
  /** No refund, and nothing that starts one. */
  | "cancelled_no_refund"
  /** Cancelled by hand: nobody recorded what TravelDesk returns, or it is recorded and the refund follows. */
  | "record_return"
  | "return_recorded"
  /** No refund at all: TravelDesk returned nothing. */
  | "nothing_returned"
  | "cancel_refused"
  | "client_asked"
  | "by_hand"
  | "checking"
  | "stopped"
  | "overdue"
  | "partial";

export interface DeskStage {
  phase: DeskPhase;
  twist: DeskTwist | null;
  /** The time the label names: a link's end, an approval's end, when a payment page was opened. */
  at: string | null;
  /** Items confirmed, for an order where only some were. */
  booked: { done: number; of: number } | null;
  /** With `client_asked`: when the free cancellation the client asked in ends, or ended. Null when that does not matter, or no longer does. */
  freeUntil?: string | null;
}

/** Orders in these states block the file (index `orders_one_open_desk_payment`). */
export const UNSETTLED_ORDER_STATUSES = ["pending_payment", "paid", "supplier_pending"] as const;
export const isUnsettled = (order: Pick<DeskOrderFacts, "status"> | null): boolean => order !== null && (UNSETTLED_ORDER_STATUSES as readonly string[]).includes(order.status);

/** The supplier's answer is not known, or only a person can say what it is. */
const UNCLEAR = new Set(["outcome_unknown", "not_found_unresolved", "manual_review", "cancel_unverified", "cancel_refused"]);
/** Booked, and nothing changed that: confirmed, or TravelDesk refused to cancel what it had confirmed (`bookingStands`). A hold it would not take back is neither. */
const stands = (i: DeskItemFacts) => i.booking === "confirmed" || (i.booking === "cancel_refused" && i.wasConfirmed);
const NOT_BOOKED = new Set(["rejected", "not_created", "expired", "cancelled"]);
/** What a booking can read as while TravelDesk has not answered its cancellation. */
const CANCEL_UNANSWERED = new Set(["confirmed", "cancelling", "cancel_unverified", "outcome_unknown", "not_found_unresolved"]);
/** A ready ticket nobody opened for this long is shown to every manager. */
export const TICKET_UNOPENED_MS = 15 * 60_000;
/** A confirmed booking without a ticket after this long needs a call to operations. */
export const TICKET_SLOW_MS = 5 * 60_000;

const ms = (iso: string) => Date.parse(iso);
const stage = (phase: DeskPhase, twist: DeskTwist | null = null, at: string | null = null, booked: DeskStage["booked"] = null): DeskStage => ({ phase, twist, at, booked });

/** A link that can still be pressed. */
export function linkOpen(link: DeskLinkFacts | null, now: number): boolean {
  return link !== null && link.closedAt === null && ms(link.expiresAt) > now;
}

/** True when the last payment of the file was, or is, a link: the screen then offers a new link first. */
export function lastWasLink(f: Pick<DeskFacts, "link" | "order">): boolean {
  if (!f.link) return false;
  return !f.order || f.order.viaLink || ms(f.link.issuedAt) > ms(f.order.placedAt);
}

/** True when staff checked the price again after `since`: the file has moved on from what ended then. */
function movedOn(f: DeskFacts, since: string): boolean {
  const latest = Math.max(f.check ? ms(f.check.checkedAt) : 0, f.refusal ? ms(f.refusal.at) : 0);
  return latest > ms(since);
}

export function stageOf(f: DeskFacts, now: number): DeskStage {
  if (f.movedToManual) return stage("manual");
  const fromOrder = f.order ? orderStage(f, f.order, now) : null;
  if (fromOrder) return fromOrder;

  const link = f.link;
  if (link) {
    if (linkOpen(link, now)) return stage("awaiting", link.pressedAt ? "page_opened" : null, link.pressedAt ?? link.expiresAt);
    if (link.closeReason === "changed" && !movedOn(f, link.closedAt ?? link.issuedAt)) return stage("link_changed", link.noSeats ? "no_seats" : null);
    // A row past its time may not be closed yet; both read the same.
    if ((link.closeReason === null || link.closeReason === "expired") && !movedOn(f, link.expiresAt)) return stage("link_ended", null, link.expiresAt);
  }

  if (f.refusal) return stage("refused");
  if (f.requestedAt) return stage("approval_requested");
  // An approval covers one total only.
  if (f.approval && ms(f.approval.expiresAt) > now && (!f.check || f.check.totalMinor === f.approval.totalMinor)) return stage("approved", null, f.approval.expiresAt);
  // A quote that became an order cannot be sold again.
  if (f.check && ms(f.check.expiresAt) > now && f.check.quoteId !== f.order?.quoteId) return stage("priced", null, f.check.expiresAt);
  return stage("draft", f.check ? "check_ended" : null);
}

/** What the newest order says, or null when it no longer says anything about the file. */
function orderStage(f: DeskFacts, o: DeskOrderFacts, now: number): DeskStage | null {
  const saga = o.saga ?? "session_created";
  const newerLink = f.link !== null && ms(f.link.issuedAt) > ms(o.placedAt);

  // An admin closed the order after its payment was stopped and cleared.
  if (saga === "attention" && o.status === "cancelled") return null;
  if (saga === "attention" && o.status === "refunded") return newerLink || movedOn(f, o.placedAt) ? null : stage("not_booked_refunded");
  if (saga === "attention") return stage("attention", "stopped");
  if (saga === "capture_unknown") return stage("attention");

  if (saga === "session_created") {
    if (o.cancelRequested) return stage("payment_ended", "closing");
    if (o.payUntil !== null && ms(o.payUntil) > now) {
      if (o.viaLink) return stage("awaiting", "page_opened", f.link?.pressedAt ?? o.placedAt);
      return stage("awaiting", o.pageReady ? null : "no_page", o.payUntil);
    }
    // The page's time is over; the link itself may still be good for another try.
    if (o.viaLink && linkOpen(f.link, now)) return null;
    return stage("payment_ended", o.viaLink ? "closing" : null, o.payUntil);
  }
  if (saga === "failed") {
    if (o.viaLink || o.cancelRequested || newerLink || movedOn(f, o.placedAt)) return null;
    return stage("payment_ended", null, o.payUntil);
  }

  // The unknown here is the answer to our own cancellation, so it is told as one. Nothing can be booked or paid meanwhile.
  const cancelling = saga === "fulfilled" || saga === "confirm_pending" ? cancelWaiting(o) : null;
  if (cancelling && o.captured) return stage("cancel_waiting", cancelling.manual ? (cancelling.checking ? "checking" : "by_hand") : cancelling.late ? "overdue" : null, cancelling.at);

  // TravelDesk refused to cancel a booking it had confirmed: the booking and its ticket stand, and the file says why.
  // A read that shows it cancelled wins over the refusal. Any other refusal is about a hold, and that stays unclear.
  const refused = saga === "fulfilled" && o.captured && o.items.some((i) => i.booking === "cancel_refused") && o.items.every(stands);

  // An unclear answer from TravelDesk wins over everything below, even over money that already went back:
  // the file must not read as free to book again while a booking may exist.
  if (!refused && o.items.some((i) => i.booking !== null && UNCLEAR.has(i.booking))) return stage("attention");
  const why = backBecause(o);
  if (saga === "released" || saga === "refunded") {
    if (newerLink || movedOn(f, o.placedAt)) return null;
    return stage(saga === "released" ? "not_booked_released" : "not_booked_refunded", why);
  }

  if (saga === "release_pending") return o.captured ? stage("not_booked_refunding", why) : stage("not_booked_released", why);
  if (saga === "refund_pending") return stage("not_booked_refunding", why);

  const booked = o.items.filter(stands);
  const failed = o.items.filter((i) => i.booking !== null && NOT_BOOKED.has(i.booking));
  const count = { done: booked.length, of: o.items.length };

  if (booked.length > 0 && booked.length + failed.length === o.items.length) {
    // The engine confirms only against a full charge. Anything else is for a person, not for a green tick.
    if (!o.captured) return stage("attention", "stopped");
    // Only a request to our team: the booking and its ticket stand.
    const twist = booked.some((i) => i.cancel?.kind === "asked") ? ("client_asked" as const) : refused ? ("cancel_refused" as const) : failed.length > 0 ? ("partial" as const) : null;
    const freeUntil = askedFreeUntil(booked, now);
    if (booked.every((i) => i.ticketIssued)) return { ...stage("ticket_ready", twist, latest(booked.map((i) => i.ticketReadyAt)), count), freeUntil };
    const confirmedAt = latest(booked.map((i) => i.confirmedAt));
    const slow = confirmedAt !== null && now - ms(confirmedAt) > TICKET_SLOW_MS;
    return { ...stage("confirmed", twist ?? (slow ? "overdue" : null), confirmedAt, count), freeUntil };
  }

  // A booking that was confirmed and then cancelled: the saga stays `fulfilled`.
  if (saga === "fulfilled") {
    if (o.items.some((i) => i.booking === "cancelling")) return stage("not_booked_refunding", "cancelling");
    if (o.items.length > 0 && failed.length === o.items.length) {
      if (o.status === "refunded" || o.refundDone) return stage("not_booked_refunded", "cancelled");
      if (o.noRefund) return stage("not_booked_refunded", "nothing_returned");
      if (o.refundStarted) return stage("not_booked_refunding", "cancelled");
      return refundOpensNext(o) ? stage("not_booked_refunding", "refund_starting") : stage("attention", returnTwist(cancelledByHand(o)));
    }
    return stage("attention");
  }

  const external = o.items.find((i) => i.booking === "awaiting_external");
  // The flag on an external wait is the 30 minute hand-off to our team, not an unknown outcome.
  if (o.sagaFlagged || o.items.some((i) => i.flagged && i.booking !== "awaiting_external" && i.booking !== "confirmed")) return stage("attention");
  // The booking ended a moment before the money follows it.
  if (failed.length > 0 && failed.length + booked.length === o.items.length) return o.captured ? stage("not_booked_refunding", o.refundStarted ? why : "refund_due") : stage("not_booked_released", why);
  if (!o.captured) return stage("authorized");
  if (external) return stage("external_wait", external.flagged ? "overdue" : null);
  return stage("captured");
}

/** The open cancellation TravelDesk has not answered. Release 1 sells one line per order, so there is at most one. */
export function cancelWaiting(o: Pick<DeskOrderFacts, "items">): DeskCancelFacts | null {
  return o.items.find((i) => i.cancel?.kind === "waiting" && i.booking !== null && CANCEL_UNANSWERED.has(i.booking))?.cancel ?? null;
}

/** The open request of a booking TravelDesk has already cancelled by hand: only what it returns, or the refund, is left. */
export function cancelledByHand(o: Pick<DeskOrderFacts, "items">): DeskCancelFacts | null {
  return o.items.find((i) => i.booking === "cancelled" && i.cancel?.kind === "waiting" && i.cancel.manual)?.cancel ?? null;
}

/** TravelDesk made our API cancel, and the open request has not opened its refund yet. A flagged one is for a person. */
const refundOpensNext = (o: Pick<DeskOrderFacts, "items">): boolean => o.items.some((i) => i.booking === "cancelled" && i.cancel?.kind === "waiting" && !i.cancel.manual && !i.cancel.late);

/** What a cancelled booking without a refund waits for. A share that cannot be read is for operations, as without a request. */
function returnTwist(cancel: DeskCancelFacts | null): DeskTwist {
  if (!cancel || cancel.percent === null) return "cancelled_no_refund";
  if (cancel.upTo) return "record_return";
  return cancel.percent === 0 ? "nothing_returned" : "return_recorded";
}

/** The free time a waiting client asked in, while acting on it still helps: TravelDesk has not refused, and the activity has not started. */
function askedFreeUntil(booked: DeskItemFacts[], now: number): string | null {
  const free = booked.find((i) => i.cancel?.kind === "asked" && i.booking === "confirmed")?.cancel?.free;
  return free && ms(free.start) > now ? free.until : null;
}

function latest(times: (string | null)[]): string | null {
  const known = times.filter((t): t is string => t !== null).sort((a, b) => ms(a) - ms(b));
  return known.at(-1) ?? null;
}

function backBecause(o: DeskOrderFacts): DeskTwist | null {
  if (o.cancelRequested) return "paid_before_cancel";
  if (o.remedy === "late_payment") return "late";
  if (o.remedy === "desk_reserve_attention") return "held_back"; // The attempt waited for a human: a changed price or time, or another unclear answer.
  return null;
}

/* ------------------------------------------------------------------ labels */

export interface DeskLabelContext {
  /** Holds `desk.approve`. */
  manager: boolean;
  /** The total is at or above the approval limit. */
  needsApproval: boolean;
  /** `lastWasLink`. */
  byLink: boolean;
  /** Payment links are switched on. */
  links: boolean;
  /** This person can take no payment and send no link. */
  stop: DeskSellStop | null;
  refusal: DeskRefusalCode | null;
  ticket: DeskTicketFacts;
  now: number;
}

/** No other date, time or party changes these: the manual form is the way on. */
const MANUAL_REFUSALS: ReadonlySet<DeskRefusalCode> = new Set(["over_desk_limit", "over_cost_limit", "below_floor", "not_bookable"]);
/** The booking may be fine; the check could not be made. */
const RETRY_REFUSALS: ReadonlySet<DeskRefusalCode> = new Set(["read_budget", "supplier_unavailable", "supplier_paused", "queue_busy"]);

const say = (text: string, tone: DeskTone, next: string, rank: number): DeskLabel => ({ text, tone, next, rank });

/**
 * Operations cancel for the client, who can also do it online while it is free. Past the free time the client gets
 * only what TravelDesk returns (doc 32, rule 4), so the Desk names that time, and says when it is over. It promises
 * no refund.
 */
function clientAsked(s: DeskStage, c: DeskLabelContext): DeskLabel {
  const next = !s.freeUntil
    ? "Operations answers the client. The booking stands until then"
    : c.now < ms(s.freeUntil)
      ? `Free cancellation ends ${dubaiDayTime(s.freeUntil)}. Ask operations to cancel it before then. The booking stands until it is cancelled`
      : "Free cancellation has ended, but the client asked in time. Call operations now. The booking stands until they cancel it";
  return say(CLIENT_ASKED_TEXT, "warning", next, 1);
}

const cancelRefused = (next: string) => say("Cancellation refused, booking stands", "warning", next, 1);

/** The way on from a checked price for someone who cannot sell it. */
const STOPPED: Record<DeskSellStop, string> = {
  limits_missing: "Tell an admin: the Desk limits are not set",
  not_pilot_user: "Hand it over to a colleague who may take payments",
};

/** The next step once the price is checked. An approval is given by the payment or by the link, so both are named. */
function sellNext(s: DeskStage, c: DeskLabelContext): string {
  if (c.stop) return STOPPED[c.stop];
  if (s.phase === "approved") {
    const how = c.links ? "Take payment or send the link" : "Take payment";
    return s.at ? `${how} before ${dubaiTime(s.at)}` : how;
  }
  if (c.needsApproval) return !c.manager ? "Send for approval" : c.links ? "Approve and take payment, or send a link" : "Approve and take payment";
  if (!c.links) return "Take payment";
  return c.byLink ? "Send a new link" : "Take payment or send a link";
}

/** The label, its tone, what a person does next, and its place in the list (lowest first). */
export function labelOf(s: DeskStage, c: DeskLabelContext): DeskLabel {
  const newLink = c.links && !c.stop;
  switch (s.phase) {
    case "draft":
      return say("Not checked", "neutral", s.twist === "check_ended" ? "Check the price again" : "Finish the booking", 6);
    case "refused":
      if (c.refusal && RETRY_REFUSALS.has(c.refusal)) return say("Price not checked", "warning", "Check the price again in a minute", 5);
      if (c.refusal === "wallet_low") return say("Cannot be booked right now", "warning", "Ask operations", 5);
      return say("Cannot be booked here", "warning", c.refusal && MANUAL_REFUSALS.has(c.refusal) ? "Use the manual form" : "Change guests, date or time", 5);
    case "priced":
      return say("Price checked", "neutral", sellNext(s, c), 5);
    case "approval_requested":
      return c.manager ? say("Needs your approval", "accent", "Review and approve", 0) : say("Waiting for approval", "info", "Wait for the manager", 3);
    case "approved":
      return say("Approved", "success", sellNext(s, c), 1);
    case "awaiting":
      if (s.twist === "no_page") return say("Payment page not open", "warning", "Could not open the payment page. Try again.", 1);
      if (s.twist === "page_opened") return say("Awaiting payment", "info", s.at ? `Payment page opened ${dubaiTime(s.at)}` : "Payment page opened", 4);
      return say("Awaiting payment", "info", c.byLink && s.at ? `Link open until ${dubaiDayTime(s.at)}` : "Client pays by QR", 4);
    case "link_ended":
      return say("Link ended", "warning", newLink ? "Replace the link, or check the price again" : "Check the price again", 2);
    case "link_changed":
      return s.twist === "no_seats" ? say("No seats left", "warning", "Tell the client, choose another time", 1) : say("Price changed", "warning", newLink ? "Tell the client, send a new link" : "Tell the client, check the price again", 1);
    case "payment_ended":
      return s.twist === "closing" ? say("Closing the payment page", "info", "Wait. Do not take other money yet", 3) : say("Payment time ended", "warning", "Open a new payment page", 2);
    case "authorized":
      return say("Card approved, not charged yet", "info", "Wait. Do not book again", 4);
    case "captured":
      return say("Payment received", "info", "Wait. TravelDesk is confirming", 4);
    case "external_wait":
      return s.twist === "overdue"
        ? say("Waiting for the operator", "warning", "Over 30 minutes. Call operations, do not book again", 1)
        : say("Waiting for the operator", "info", "Wait up to 30 minutes. Do not book again", 4);
    case "confirmed":
      if (s.twist === "client_asked") return clientAsked(s, c);
      if (s.twist === "cancel_refused") return cancelRefused("Tell the client. The ticket is not here yet");
      if (s.twist === "partial") return say(`${partly(s)} booked, ticket pending`, "warning", "The rest is being refunded. Tell the client", 1);
      return s.twist === "overdue" ? say("Booked, ticket pending", "warning", "Over 5 minutes. Call operations", 1) : say("Booked, ticket pending", "info", "Wait for the ticket", 3);
    case "ticket_ready":
      if (s.twist === "cancel_refused") return cancelRefused("Tell the client they can still use the ticket. Print it or send it in the chat");
      return s.twist === "client_asked" ? clientAsked(s, c) : ticketLabel(s, c);
    case "cancel_waiting":
      // A full cancellation that was sent and did not show: TravelDesk may have made it, so the ticket is not offered.
      if (s.twist === "checking") return say("Cancellation being checked", "info", "Do not use the ticket. Operations checks with TravelDesk if it is cancelled", 3);
      if (s.twist === "by_hand") return say("Cancellation waiting", "info", "Operations asks TravelDesk to cancel it. Wait for the answer", 3);
      return s.twist === "overdue" ? say("Cancellation waiting", "warning", "TravelDesk has not answered. Call operations", 1) : say("Cancellation waiting", "info", "TravelDesk answers next. Wait", 3);
    case "not_booked_released":
      if (s.twist === "late") return say("Paid too late", "warning", "Nothing booked, card not charged. Ask the client", 1);
      if (s.twist === "held_back") return say("Not booked, card not charged", "warning", "Price or time may have changed. Check the price again", 1);
      if (s.twist === "paid_before_cancel") return say("Not booked, card not charged", "warning", "The client paid just before the cancel. The hold drops off", 1);
      return say("Not booked, card not charged", "warning", "Offer another time or activity", 1);
    case "not_booked_refunding":
      if (s.twist === "cancelling") return say("Cancelling with TravelDesk", "info", "Wait. Do not book again", 3);
      if (s.twist === "refund_starting") return say(REFUND_STARTING_TEXT, "info", "The refund starts by itself. Wait", 3);
      if (s.twist === "cancelled") return say("Cancelled, refund started", "warning", "Give the client the amount", 1);
      if (s.twist === "late") return say("Paid too late, refund started", "warning", "Nothing booked. Give the client the amount", 1);
      if (s.twist === "refund_due") return say("Not booked, refund starting", "warning", "Tell the client the money comes back in full", 1);
      return say("Not booked, refund started", "warning", "Give the client the amount, offer another time", 1);
    case "not_booked_refunded":
      if (s.twist === "nothing_returned") return say("Cancelled, no refund", "neutral", "TravelDesk returned nothing. Done", 9);
      return s.twist === "cancelled" ? say("Cancelled, refunded", "neutral", "Done", 9) : say("Not booked, refunded", "neutral", "Offer another time or activity", 5);
    case "attention":
      if (s.twist === "record_return") return say("Cancelled, no refund yet", "warning", "Ask operations to record what TravelDesk returns", 1);
      if (s.twist === "return_recorded") return say("Cancelled, no refund yet", "warning", "The refund starts by itself. Wait", 1);
      if (s.twist === "nothing_returned") return say("Cancelled, no refund yet", "warning", "No refund is due. The request closes by itself", 1);
      if (s.twist === "cancelled_no_refund") return say("Cancelled, no refund yet", "warning", "Ask operations about the refund", 1);
      if (s.twist === "stopped") return say("Payment stopped", "danger", c.manager ? "Open the booking and check it. Do not book again" : "Call a manager. Do not book again", c.manager ? 0 : 1);
      return say("Outcome unknown", "danger", c.manager ? "Check with operations. Do not book again" : "Call a manager. Do not book again", c.manager ? 0 : 1);
    case "manual":
      return say("Moved to manual form", "neutral", "A team lead, operations or an admin finishes it", 8);
  }
}

const partly = (s: DeskStage) => (s.booked ? `${s.booked.done} of ${s.booked.of}` : "Partly");

/**
 * Opening the ticket or the chat is all the Desk can know, so nothing here says "sent" or
 * "given" for them. How the client paid says nothing about how they get the ticket, so the
 * next step is the same for everyone.
 */
function ticketLabel(s: DeskStage, c: DeskLabelContext): DeskLabel {
  const { openedAt, chatOpenedAt, emailedAt } = c.ticket;
  const ready = s.twist === "partial" ? `${partly(s)} booked, ticket ready` : "Ticket ready";
  if (emailedAt) return say("Ticket emailed", "success", "Done", 9);
  // The chat was perhaps opened earlier, for the payment message: that does not count.
  if (chatOpenedAt && (!s.at || ms(chatOpenedAt) >= ms(s.at))) return say(`${ready}, chat opened`, "success", "Done", 9);
  if (openedAt) return say("Ticket opened", "success", "Check that the client has it", 9);
  const forgotten = s.at !== null && c.now - ms(s.at) > TICKET_UNOPENED_MS;
  return say(ready, "success", "Give the ticket: print it or send it in the chat", c.manager && forgotten ? 0 : 1);
}

/** True when a ready ticket still waits for a person. */
export function ticketWaits(s: DeskStage, c: DeskLabelContext): boolean {
  return s.phase === "ticket_ready" && ticketLabel(s, c).rank < 9;
}

/* ------------------------------------------------------------ one sale alone */

/**
 * The state of one sale in "Sales to review", whatever happened to its file afterwards.
 * Every sale listed had its card approved, so none can read "Not checked".
 */
export function saleLabel(order: DeskOrderFacts, ticket: DeskTicketFacts, now: number): DeskLabel {
  const alone: DeskFacts = { movedToManual: false, refusal: null, check: null, requestedAt: null, approval: null, link: null, order, ticket };
  const s = orderStage(alone, order, now);
  // The payment is over and nothing was booked: there is no page to open again from here.
  if (!s || (s.phase === "payment_ended" && order.saga === "failed")) return say("Closed, not booked", "neutral", "Done", 9);
  return labelOf(s, { manager: true, needsApproval: false, byLink: order.viaLink, links: true, stop: null, refusal: null, ticket, now });
}

/** How the client got the ticket, as far as the Desk can know. */
export function ticketGiven(ticket: DeskTicketFacts): string {
  if (ticket.emailedAt) return "Email";
  if (ticket.chatOpenedAt) return "WhatsApp chat";
  return ticket.openedAt ? "Opened by staff" : "Not yet";
}

/* ----------------------------------------------------------------- polling */

const WAITING: ReadonlySet<DeskPhase> = new Set(["approval_requested", "awaiting", "authorized", "captured", "external_wait", "confirmed", "cancel_waiting", "not_booked_refunding", "attention"]);

/** Can the state change without anybody touching this screen? Then it keeps polling. */
export function isWaiting(s: DeskStage, order: DeskOrderFacts | null): boolean {
  return s.phase !== "manual" && (WAITING.has(s.phase) || s.twist === "client_asked" || isUnsettled(order));
}

/** 5 s while things move, 15 s after 2 minutes without a change, 30 s after 10 (plan 2.14). */
export function pollAfterMs(lastChangeAt: number, now: number): number {
  const quiet = now - lastChangeAt;
  return quiet >= 10 * 60_000 ? 30_000 : quiet >= 2 * 60_000 ? 15_000 : 5_000;
}

/* ----------------------------------------------------------------- history */

/** Audit actions of the Desk in the words staff read. Anything not listed is spelled out from its own name. */
const HISTORY: Record<string, string> = {
  "desk.file_created": "New booking",
  "desk.lead_opened": "Opened from a lead",
  "desk.client_updated": "Changed the client's details",
  "desk.draft_changed": "Changed the booking",
  "desk.price_checked": "Checked price and seats",
  "desk.price_refused": "Checked price and seats: cannot be booked here",
  "desk.approval_requested": "Sent for approval",
  "desk.approval_withdrawn": "Withdrew the approval",
  "desk.change_reviewed": "Reviewed the change",
  "desk.sale_approved": "Approved the sale",
  "desk.sale_self_approved": "Approved their own sale",
  "desk.handed_over": "Handed over the booking",
  "desk.moved_to_manual": "Moved to the manual form",
  "desk.payment_opened": "Opened the payment page",
  "desk.payment_refused": "Payment page not opened",
  "desk.payment_cancel_requested": "Asked to cancel the payment",
  "desk.payment_cancelled": "Payment cancelled",
  "desk.order_closed": "Closed the stopped payment",
  "desk.link_created": "Created the payment link",
  "desk.link_copied": "Copied the payment message",
  "desk.link_pressed": "Client opened the payment page",
  "desk.link_changed": "Price or seats changed, link closed",
  "desk.link_cancelled": "Cancelled the payment link",
  "desk.link_replaced": "Replaced the payment link",
  "desk.link_ended": "Payment link ended",
  "desk.email_code_sent": "Sent the client an email code",
  "desk.email_checked": "Client's email checked",
  "desk.whatsapp_opened": "Opened the client's WhatsApp chat",
  "desk.email_changed": "Changed the email address",
  "desk.email_applied": "Checked email address put on the booking",
  "desk.authorisation_consumed": "Booking sent to TravelDesk",
  "desk.authorisation_revoked": "Permission to book taken back",
  "desk.authorisation_revoke_refused": "Too late to stop the booking",
  "desk.cancel_requested": "Cancellation requested",
  "desk.cancel_exception_requested": "Asked our team to cancel",
  // The money is on its way, not back yet.
  "desk.supplier_cancelled": "TravelDesk cancelled the booking",
  "desk.supplier_refused_cancel": "TravelDesk refused the cancellation",
  "desk.cancel_handed_to_staff": "TravelDesk did not cancel it online. Our team asks them to cancel it by hand",
  "desk.cancelled_after_end": "TravelDesk cancelled it after the request was ended. Our team has to record what TravelDesk returns",
  "desk.supplier_return_recorded": "Recorded what TravelDesk returns",
  "desk.cancel_closed_no_refund": "TravelDesk returned nothing, so there is no refund",
  "desk.refund_opened": "Refund started",
  "desk.lead_won": "Lead marked as won",
  "desk.delivery_chosen": "Changed how the ticket is given",
  "desk.ticket_resent": "Sent the ticket again by email",
  "desk.sale_reviewed": "Marked the sale as reviewed",
  "desk.note_added": "Added a note for the team",
  "desk.change_requested": "Recorded a change the client asked for",
  "desk.change_closed": "Closed the change request",
  "tickets.view_document": "Opened the ticket",
  "tickets.view_generated_document": "Opened the ticket",
};
/** Only these name an amount, and it is the selling price. Nothing else of the audit data is shown. */
const WITH_TOTAL: ReadonlySet<string> = new Set(["desk.price_checked", "desk.payment_opened", "desk.link_created", "desk.sale_approved"]);

export function historyText(action: string, after: unknown): string {
  const spelled = action.replace(/^[a-z]+\./, "").replace(/_/g, " ");
  const text = HISTORY[action] ?? spelled.charAt(0).toUpperCase() + spelled.slice(1);
  // The client pressed it on the booking page. TravelDesk has not answered yet.
  if (action === "desk.cancel_requested" && ["customer", "guest"].includes((after as { via?: string } | null)?.via ?? "")) return "Client asked to cancel online";
  if (action === "desk.sale_approved" && (after as { selfApproved?: unknown } | null)?.selfApproved === true) return withTotal(HISTORY["desk.sale_self_approved"] ?? text, after);
  return WITH_TOTAL.has(action) ? withTotal(text, after) : text;
}

function withTotal(text: string, after: unknown): string {
  if (after === null || typeof after !== "object") return text;
  // A price check names one total per currency; the first is the one the Desk sells in.
  const quotes = (after as { quotes?: unknown }).quotes;
  const { totalMinor, currency } = ((Array.isArray(quotes) ? quotes[0] : after) ?? {}) as { totalMinor?: unknown; currency?: unknown };
  const total = typeof totalMinor === "string" ? Number(totalMinor) : totalMinor;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || (currency !== "AED" && currency !== "INR")) return text;
  return `${text}: ${plainMoney(total, currency)}`;
}

/* ------------------------------------------------------------ words, times */

const TZ = "Asia/Dubai";
const part = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...o }).format(Date.parse(iso));
/** "14:42" */
export const dubaiTime = (iso: string): string => part(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Fri 25 Dec" */
export const dubaiDay = (iso: string): string => `${part(iso, { weekday: "short" })} ${part(iso, { day: "numeric" })} ${part(iso, { month: "short" })}`;
export const dubaiDayTime = (iso: string): string => `${dubaiDay(iso)}, ${dubaiTime(iso)}`;
/** "Fri 25 Dec" from a service date. */
export const serviceDay = (date: string): string => dubaiDay(`${date}T12:00:00+04:00`);
/** "3:00 pm" from "15:00"; any other text as it is. */
export function clock12(time: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m) return time;
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "am" : "pm"}`;
}
/** "AED 625", "AED 625.50": no empty decimals in a message to a client. */
export function plainMoney(minor: number, currency: Currency): string {
  return `${currency} ${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

export interface LinkMessageInput {
  clientName: string;
  activity: string;
  /** YYYY-MM-DD, and the start as "HH:mm" when there is one. */
  serviceDate: string | null;
  start: string | null;
  guests: string;
  totalMinor: number;
  currency: Currency;
  expiresAt: string;
}

/** The message staff paste into the client's chat. The link follows on its own line. */
export function linkMessage(i: LinkMessageInput): string {
  const first = i.clientName.trim().split(/\s+/)[0] ?? "";
  const when = i.serviceDate ? ` on ${serviceDay(i.serviceDate)}${i.start ? ` at ${clock12(i.start)}` : ""}` : "";
  const until = `${part(i.expiresAt, { weekday: "short" })} ${clock12(dubaiTime(i.expiresAt))}`;
  return `Hi ${first}, here's the payment link for ${i.activity}${when}, ${i.guests}. The total is ${plainMoney(i.totalMinor, i.currency)}. You can pay until ${until} Dubai time. Seats aren't held until you pay.`;
}
