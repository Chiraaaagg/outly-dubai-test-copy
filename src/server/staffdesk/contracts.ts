/**
 * Staff Desk contracts (docs/backend/31-staff-booking-workspace-plan.md).
 *
 * Owned by the lead. A vocabulary, not a service: no "server-only", env, db or
 * logger imports, so the admin screens can import its types.
 *
 * One Desk, one flow. A client at the desk and a client in a chat use the same
 * booking file, the same screen and the same steps. Nothing here records or
 * asks which kind of client it is. The only choice is how the client pays, and
 * it is made at the end: `takePayment` (QR) or `sendPaymentLink`.
 *
 * Money in these shapes is a whole number of minor units (fils), VAT included.
 * Times are ISO 8601 strings in UTC. Service dates are Dubai dates, YYYY-MM-DD.
 */

import type { RefundSteps } from "@/lib/refund-steps";
import type { Currency } from "@/lib/types";
import type { Actor } from "@/server/lib/actor";
import type { ChangeSlot, ClientHistoryView, DeskSalesFilter, DeskSalesPage, SameActivityView, TeamNote } from "./after-sale-contracts";

/* ------------------------------------------------------------------ limits */

/** The owner's rule: a manager approves from AED 2,500.00. The stored setting may be lower, never higher. */
export const APPROVAL_FROM_MAX_AED_MINOR = 250_000;
/** An approval must be used within this time (to open a payment or to create a link). */
export const DESK_APPROVAL_TTL_MS = 30 * 60_000;
/** A payment link lives at most this long. */
export const PAY_LINK_MAX_HOURS = 24;
/** A link never outlives the supplier cut-off less this. */
export const PAY_LINK_CUTOFF_MARGIN_MS = 15 * 60_000;
/** Below this remaining life no link is offered. */
export const PAY_LINK_MIN_LIFE_MS = 30 * 60_000;

/** Settings row `staff_desk.limits`. Missing or invalid: every sale is refused. */
export const STAFF_DESK_LIMITS_KEY = "staff_desk.limits";
export interface DeskLimits {
  maxOrderSellAedMinor: number;
  approvalFromTotalAedMinor: number;
  maxNetPerBookingMinor: number;
  maxNetPerStaffPerDayMinor: number;
  /** No default. While it is missing, `readDeskLimits` answers null and nothing can be sold. */
  minWalletAfterMinor: number;
  maxItemsPerOrder: number;
  maxDeskUncapturedHolds: number;
  maxDeskRiskyPaymentsPer15Min: number;
  staffReadsPerMinute: number;
  /** Empty means nobody may take a payment. */
  pilotStaffIds: string[];
  linkCurrencies: Currency[];
  linkMaxHours: number;
}

/* ------------------------------------------------------------------- draft */

export interface DeskLineDraft {
  productId: string;
  variantId: string;
  mappingId: string;
  serviceDate: string | null;
  slotRef: string | null;
  units: Record<string, number>;
  ages?: Record<string, number[]>;
  pickup: { hotelRef: string; hotelName: string } | null;
}
/** Release 1 sells one line per order; the shape allows more. */
export interface DeskDraft {
  lines: DeskLineDraft[];
}

export interface DeskChangedField {
  field: "total" | "seats" | "slot" | "terms" | "cancellation" | "pickup";
  from: string;
  to: string;
}

/** What a price check found. Never holds the supplier cost. */
export interface DeskCheck {
  quoteId: string;
  draftHash: string;
  currency: Currency;
  totalMinor: number;
  /** The value limits and the approval rule use. Equal to `totalMinor` for AED. */
  totalAedMinor: number;
  seatsLeft: number | null;
  slotLabel: string | null;
  termsHash: string;
  freeCancellationUntil: string | null;
  nonRefundableAfterConfirm: boolean;
  /** Doc 32: the partial refund steps after the free window; absent when none are offered. */
  refundSteps?: RefundSteps;
  withinPolicy: boolean;
  checkedAt: string;
  expiresAt: string;
}

/** Only for holders of `desk.costs.view`; the services never select it for anyone else. */
export interface DeskCost {
  netAedMinor: number;
  /** After card fees. */
  marginBps: number;
  floorBps: number;
}

/* ---------------------------------------------------------------- refusals */

/**
 * Why the Desk said no. Services throw `deskRefusal(code)` (desk-refusal.ts), an AppError
 * whose `code` is the string below and whose message is the text for staff.
 * No code here ever asks for an authenticator: the Desk has no staff code.
 */
export const DESK_REFUSALS = {
  desk_off: "The Desk is switched off.",
  links_off: "Payment links are switched off.",
  limits_missing: "The Desk limits are not set. Tell an admin.",
  not_pilot_user: "You are not on the list of people who may take payments yet.",
  file_not_found: "Booking not found.",
  not_your_file: "This booking is with a colleague. Ask them or a manager to hand it over.",
  draft_incomplete: "Finish the booking first.",
  draft_locked: "Cancel the open payment before you change the booking.",
  not_bookable: "The Desk cannot book this activity.",
  no_seats: "Not enough seats left. Choose fewer guests, or another date or time.",
  read_budget: "TravelDesk checks are busy. Try again in a minute.",
  supplier_unavailable: "TravelDesk is not responding. Nothing was booked.",
  supplier_paused: "TravelDesk bookings are paused.",
  queue_busy: "Too many payments in progress. Try again in a minute.",
  quote_expired: "Price expired. Check again to continue.",
  quote_mismatch: "The booking changed after the price check. Check the price again.",
  price_changed: "The price just changed. Tell the client the new total first.",
  over_desk_limit: "Over the Desk limit. Use the manual form.",
  over_cost_limit: "Over the pilot limit. Use the manual form.",
  over_daily_limit: "Over today's limit for one person. A colleague or a manager can take the payment.",
  below_floor: "Not within policy. The Desk cannot sell this.",
  wallet_low: "Cannot book right now. Ask operations.",
  needs_approval: "This sale needs a manager's approval first.",
  approval_ended: "The approval has ended. Send it again.",
  approval_changed: "The price changed after approval. It needs approval again.",
  approval_request_open: "This booking is waiting for approval. Approve it first.",
  change_not_reviewed: "Review the change before you approve.",
  email_not_checked: "Type the client's email code, or choose to give the ticket yourself.",
  code_wrong: "That code is not right. Ask the client to read it again.",
  code_expired: "That code has ended. Send a new one.",
  payment_open: "A payment is already open for this booking. Cancel it first.",
  payment_unsettled: "We are still closing the last payment page. Do not take other money yet.",
  link_open: "A payment link is open. Cancel it first.",
  link_too_late: "Starts too soon for a link. Take payment by QR, or use the manual form.",
  cancel_too_late: "Too late. The client has paid and the booking is in progress.",
  already_sold: "This booking is sold. Start a new booking for another activity.",
  payment_page_unavailable: "Could not open the payment page. Try again.",
  currency_off: "This currency is not available.",
  fx_missing: "No current exchange rate. Offer AED.",
  resend_limit: "Three sends in 24 hours is the limit. Print it or use the chat.",
  ticket_not_ready: "The ticket is not ready yet.",
} as const;
export type DeskRefusalCode = keyof typeof DESK_REFUSALS;

/** Why this person can take no payment and send no link at all, whatever the booking is. */
export type DeskSellStop = Extract<DeskRefusalCode, "limits_missing" | "not_pilot_user">;

/* ------------------------------------------------------------------ status */

/**
 * The one state of a booking file, worked out on the server from stored facts
 * (never from a timer or an earlier screen). `awaiting` covers both ways to pay.
 */
export type DeskPhase =
  | "draft"
  | "refused"
  | "priced"
  | "approval_requested"
  | "approved"
  | "awaiting"
  | "link_ended"
  | "link_changed"
  | "payment_ended"
  | "authorized"
  | "captured"
  | "external_wait"
  | "confirmed"
  | "ticket_ready"
  | "cancel_waiting"
  | "not_booked_released"
  | "not_booked_refunding"
  | "not_booked_refunded"
  | "attention"
  | "manual";

export type DeskTone = "neutral" | "info" | "accent" | "success" | "warning" | "danger";
export interface DeskLabel {
  text: string;
  tone: DeskTone;
  /** What a person does next. */
  next: string;
  /** List order, lowest first. */
  rank: number;
}

/** The label of a booking whose client asked our team to cancel. Shared, so the screen knows not to offer words that ignore it. */
export const CLIENT_ASKED_TEXT = "Client asked to cancel";
/** TravelDesk cancelled it a moment ago and our refund has not opened yet. Shared, because the screen has words for the client then. */
export const REFUND_STARTING_TEXT = "Cancelled, refund starting";

/** The light poll. No personal data. `token` changes whenever the screen must reload the file. */
export interface DeskStatus {
  fileId: string;
  phase: DeskPhase;
  label: DeskLabel;
  token: string;
  /** False: stop polling. */
  waiting: boolean;
}

export type DeskPayment =
  | {
      kind: "qr";
      orderId: string;
      reference: string;
      totalMinor: number;
      currency: Currency;
      /** What goes back, or went back, to the client. Null while it is not known, and without a refund. */
      refundMinor: number | null;
      /** The provider's page, shown as a QR only. Null once it cannot take money. */
      url: string | null;
      openedAt: string;
      expiresAt: string;
    }
  | {
      kind: "link";
      linkId: string;
      reference: string | null;
      totalMinor: number;
      currency: Currency;
      /** As above. */
      refundMinor: number | null;
      /** Our own /pay address; null once closed. */
      url: string | null;
      openedAt: string;
      expiresAt: string;
      firstPressedAt: string | null;
      closeReason: PayLinkCloseReason | null;
    };

export type PayLinkCloseReason = "cancelled" | "replaced" | "changed" | "expired" | "spent";

export interface DeskApprovalView {
  state: "requested" | "approved";
  requestedBy: string;
  requestedAt: string;
  openedBy: string | null;
  changes: DeskChangedField[];
  changeReviewed: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  expiresAt: string | null;
  self: boolean;
}

export type CrmChip = "waiting" | "saved" | "not_sent";

export interface DeskTicketView {
  documents: { id: string; kind: "ticket" | "voucher" | "entry" | "invoice"; label: string; href: string }[];
  /** wa.me address with the ready text. Holds no link, code or price. */
  chatHref: string | null;
  openedAt: string | null;
  chatOpenedAt: string | null;
  emailedAt: string | null;
}

/** Everything the booking screen needs. Built by `deskStatusService.view`. */
export interface DeskFileView {
  id: string;
  client: { name: string; phoneMasked: string; phoneFull: string | null; email: string | null };
  /** The person the booking is with now. */
  owner: { id: string; name: string };
  preparedBy: { id: string; name: string };
  handover: { from: string; to: string; at: string } | null;
  createdAt: string;
  draft: DeskDraft;
  /** Titles for the draft lines, in the same order. */
  lines: { title: string; option: string; when: string; guests: string; pickupRequired: boolean }[];
  /** What is still missing, in words, in form order. */
  missing: string[];
  check: DeskCheck | null;
  previousTotalMinor: number | null;
  refusal: { code: DeskRefusalCode; text: string } | null;
  cost: DeskCost | null;
  needsApproval: boolean;
  approval: DeskApprovalView | null;
  delivery: DeskDelivery;
  payment: DeskPayment | null;
  /** What a cancellation our team makes by hand pays back once TravelDesk confirms it: what TravelDesk returns, or the most it can be (`upTo`). Null otherwise. */
  promisedRefund: { percent: number; refundMinor: number | null; currency: Currency; upTo: boolean } | null;
  /** Our team has TravelDesk cancel it by hand, also when `promisedRefund` cannot be told: no refund starts without a record. In `attention`: TravelDesk has cancelled it already. */
  cancelByHand: boolean;
  /** True when the last payment of the file was a link: the screen then offers a new link first. */
  linkFirst: boolean;
  linkChange: { fromMinor: number; toMinor: number | null } | null;
  /** Ready-made chat message for the open link, in the owner's wording. */
  linkMessage: string | null;
  ticket: DeskTicketView | null;
  crm: CrmChip;
  status: DeskStatus;
  /** Reference and stored times of each step that is on. */
  steps: { paidAt: string | null; confirmedAt: string | null; ticketReadyAt: string | null };
  /** Notes for the team, newest first. Never sent to the client. */
  notes: TeamNote[];
  /** Earlier bookings of this phone number; null when there are none, or when they could not be read. */
  history: ClientHistoryView | null;
  /** The client already holds the drafted activity on that date. Only before payment. */
  sameActivity: SameActivityView | null;
  /** The change request of the booked activity. Null until it is booked; after a cancellation only while a request is still open. */
  change: ChangeSlot | null;
  /** Net-free history for the screen, newest last. */
  log: { at: string; who: string; text: string }[];
  /** Null when this person may sell. Otherwise the screen says why, once, and offers no way to pay. */
  sellStop: DeskSellStop | null;
  /** The operations page of a stopped booking, or of one with an open cancellation, for a manager who can open it. Null otherwise. */
  bookingHref: string | null;
  /** What this person may do now. The services check again. */
  can: {
    edit: boolean;
    takePayment: boolean;
    sendLink: boolean;
    approve: boolean;
    cancelPayment: boolean;
    handOver: boolean;
    moveToManual: boolean;
    /** Add or correct the client's address once the money is in. Before that it is part of the client's details. */
    changeEmail: boolean;
    seeCosts: boolean;
  };
  /** The hotel the client typed on the website, as text only: a hint beside the pickup search. */
  websiteHotel: string | null;
  pollAfterMs: number;
}

export interface DeskListRow {
  id: string;
  clientName: string;
  ownerId: string;
  ownerName: string;
  handedOverBy: string | null;
  activity: string;
  when: string;
  label: DeskLabel;
  /** Same as `DeskStatus.waiting`: the list refreshes by itself while a row waits. */
  waiting: boolean;
  createdAt: string;
}

/* ---------------------------------------------------------------- delivery */

/**
 * How the ticket reaches the client. `email`: the address was checked by a code, so it is
 * sent automatically. `by_staff`: the agent gives it, on paper or in the chat. With no
 * email typed it is `by_staff` without a question. Only a typed, unchecked address before
 * a QR payment needs the code or one press on "Give the ticket myself".
 */
export type DeskDeliveryChoice = "email" | "by_staff";
export interface DeskDelivery {
  choice: DeskDeliveryChoice | null;
  emailChecked: boolean;
  codeSentAt: string | null;
}

/* ------------------------------------------------------------------ search */

export interface DeskOffer {
  productId: string;
  variantId: string;
  mappingId: string;
  supplierCode: string;
  title: string;
  option: string;
  kind: "live" | "ticket";
  bookable: boolean;
  /** Plain words when `bookable` is false. */
  reason: string | null;
  fromMinor: number | null;
}
export interface DeskUnit {
  unitId: string;
  label: string;
  min: number;
  max: number;
  agesNeeded: boolean;
}
/** What the date, time and guests step needs for one offer. */
export interface DeskOfferDetail extends DeskOffer {
  units: DeskUnit[];
  openDated: boolean;
  pickupRequired: boolean;
  /** First Dubai date that can be sold. */
  firstDate: string;
  lastDate: string;
}
export interface DeskLead {
  id: string;
  reference: string;
  name: string;
  phoneMasked: string;
  note: string;
  /** Already a Desk file: open it instead of starting one. */
  deskFile: boolean;
  /** Set for the phone match only. The sale of that file is finished: another activity is a new booking. */
  sold?: boolean;
}

/* ------------------------------------------------------------------- sales */

export interface DeskSaleRow {
  orderId: string;
  fileId: string;
  reference: string;
  paidAt: string;
  soldBy: string;
  approvedBy: string | null;
  kind: "direct" | "approved" | "self_approved";
  clientName: string;
  activity: string;
  totalMinor: number;
  currency: Currency;
  state: DeskLabel;
  ticketGiven: string;
  /** Sales to this phone today reach the approval limit together. */
  split: boolean;
  cost: DeskCost | null;
  reviewed: { by: string; at: string; note: string | null } | null;
}

/* ---------------------------------------------------------------- services */

/** A signed-in person and their session. Desk services refuse an actor without an id. */
export interface DeskActor extends Actor {
  id: string;
  sessionId: string;
}

export interface NewBookingInput {
  name: string;
  phoneE164: string;
  email?: string;
  /** Made in the browser: a double press gives one file. */
  idempotencyKey: string;
}

export interface DeskFileService {
  create(actor: DeskActor, input: NewBookingInput): Promise<{ fileId: string }>;
  /** Opens an existing OUTLYY lead as a Desk file, copying its dates, guests and hotel. */
  openLead(actor: DeskActor, inquiryId: string): Promise<{ fileId: string }>;
  leadForPhone(actor: DeskActor, phoneE164: string): Promise<DeskLead | null>;
  searchLeads(actor: DeskActor, query: string): Promise<DeskLead[]>;
  updateClient(actor: DeskActor, fileId: string, input: { name: string; phoneE164: string; email?: string }): Promise<void>;
  /** Ends any approval request and unused approval. Refused (`draft_locked`) while a payment or link is open. */
  updateDraft(actor: DeskActor, fileId: string, draft: DeskDraft): Promise<void>;
  /** To the manual process: writes one inquiry item from the draft. Refused while a payment or link is open. */
  moveToManual(actor: DeskActor, fileId: string, reason: string): Promise<void>;
}

export interface DeskHandoverService {
  colleagues(actor: DeskActor, fileId: string): Promise<{ id: string; name: string; manager: boolean }[]>;
  handOver(actor: DeskActor, fileId: string, toStaffId: string): Promise<void>;
}

export interface DeskSearchService {
  offers(actor: DeskActor, query: string): Promise<DeskOffer[]>;
  offer(actor: DeskActor, ref: { productId: string; variantId: string }): Promise<DeskOfferDetail>;
  startTimes(actor: DeskActor, ref: { productId: string; variantId: string; serviceDate: string }): Promise<{ slotRef: string; label: string; seatsLeft: number | null }[]>;
  pickupHotels(actor: DeskActor, ref: { productId: string; variantId: string }, query: string): Promise<{ hotelRef: string; name: string }[]>;
}

export interface DeskQuoteService {
  /** One live price check. Writes one staff quote per switched-on currency and `desk_files.last_check`. */
  price(actor: DeskActor, fileId: string): Promise<DeskCheck>;
  /** The same check for a manager who opens a request; compares with the frozen baseline. */
  refreshForApproval(actor: DeskActor, fileId: string): Promise<{ check: DeskCheck; changes: DeskChangedField[] }>;
  /** Used by the client's press on a link: the issuer is the quote owner. */
  priceForLink(issuer: DeskActor, fileId: string, currency: Currency): Promise<DeskCheck>;
}

export interface DeskApprovalService {
  request(actor: DeskActor, fileId: string, quoteId: string): Promise<void>;
  reviewChange(actor: DeskActor, fileId: string, quoteId: string): Promise<void>;
  approve(actor: DeskActor, fileId: string, quoteId: string): Promise<{ approvalId: string; expiresAt: string }>;
  withdraw(actor: DeskActor, fileId: string): Promise<void>;
}

export interface DeskContactService {
  sendCode(actor: DeskActor, fileId: string): Promise<void>;
  checkCode(actor: DeskActor, fileId: string, code: string): Promise<void>;
  giveMyself(actor: DeskActor, fileId: string): Promise<void>;
  useEmail(actor: DeskActor, fileId: string): Promise<void>;
  /** From /pay: the token stands in for the signed-in person; the address cannot be changed there. */
  sendCodeForLink(linkId: string): Promise<void>;
  checkCodeForLink(linkId: string, code: string): Promise<void>;
}

/** Shared by Take payment and by the client's press on a link. Implemented in desk-commit.ts. */
export interface DeskCommitInput {
  actor: DeskActor;
  fileId: string;
  quoteId: string;
  /** Manager's own sale from the limit up. */
  approveOwn: boolean;
  payLinkId: string | null;
}
export interface DeskCommitResult {
  orderId: string;
  reference: string;
  /** The provider's page. */
  url: string;
  expiresAt: string;
}

export interface DeskCheckoutService {
  /** "Take payment". A double press, or a second tab, returns the same payment. */
  start(actor: DeskActor, input: { fileId: string; quoteId: string; approveOwn?: boolean }): Promise<DeskCommitResult>;
  commit(input: DeskCommitInput): Promise<DeskCommitResult>;
  /** Refused with `link_open` while the file has a link that is not closed: cancel the link instead. */
  cancelPayment(actor: DeskActor, fileId: string): Promise<{ result: "cancelled" | "closing" }>;
  /** Admin only, after a stopped payment was cleared. Keeps the fresh admin code: it is not a booking step. */
  closeOrder(actor: DeskActor, orderId: string, totpCode: string): Promise<void>;
}

export interface DeskPayLinkService {
  issue(actor: DeskActor, input: { fileId: string; quoteId: string; approveOwn?: boolean; idempotencyKey: string }): Promise<{ linkId: string; url: string; expiresAt: string }>;
  cancel(actor: DeskActor, fileId: string): Promise<{ result: "cancelled" | "closing" }>;
  /**
   * Closes the old link first, then checks the price. Returns no link when the total or terms changed, or when the
   * total needs an approval and `approveOwn` was not sent by a manager; the screen then shows the fresh total.
   */
  replace(actor: DeskActor, input: { fileId: string; approveOwn?: boolean; idempotencyKey: string }): Promise<{ linkId: string | null }>;
  /** Audits "message copied". */
  copied(actor: DeskActor, fileId: string): Promise<void>;
  urlFor(actor: DeskActor, fileId: string): Promise<string | null>;
  /** Public side. `token` comes from the page's fragment. See src/lib/pay-link.ts for the shapes. */
  view(token: string): Promise<import("@/lib/pay-link").PayLinkView>;
  openPayment(token: string, ctx: { ipHash?: string; userAgent?: string }): Promise<import("@/lib/pay-link").PayLinkStart>;
  linkIdFor(token: string): Promise<string | null>;
  /** Called by the booking tick: closes expired and spent rows. */
  closeEnded(limit: number): Promise<number>;
}

export interface DeskStatusService {
  list(actor: DeskActor): Promise<DeskListRow[]>;
  view(actor: DeskActor, fileId: string): Promise<DeskFileView>;
  status(actor: DeskActor, fileId: string): Promise<DeskStatus>;
  /** Why this person can sell nothing, or null. The Desk home says it before they start a booking. */
  sellStop(actor: DeskActor): Promise<DeskSellStop | null>;
  /** True when the newest sale of the file is booked. Only that: the file may be a colleague's. */
  sold(actor: DeskActor, fileId: string): Promise<boolean>;
  /** Files that wait for this person: requests for a manager, approvals and ready tickets for an agent. */
  unread(actor: DeskActor): Promise<number>;
  /** Called by the booking tick: payment unsettled for over an hour, ticket ready and unopened for 15 minutes. Answers how many alerts it raised. */
  sweepAlerts(limit: number): Promise<number>;
}

export interface DeskReviewService {
  sales(actor: DeskActor, filter: { reviewed: boolean }): Promise<DeskSaleRow[]>;
  /** The same rows with a date range, a seller and pages (doc 34 section 3.4). */
  salesPage(actor: DeskActor, filter: DeskSalesFilter): Promise<DeskSalesPage>;
  markReviewed(actor: DeskActor, orderId: string, note?: string): Promise<void>;
}

export interface DeskDeliveryService {
  ticket(actor: DeskActor, fileId: string): Promise<DeskTicketView | null>;
  chatOpened(actor: DeskActor, fileId: string): Promise<void>;
  resend(actor: DeskActor, fileId: string): Promise<void>;
  /** After payment: a new or corrected address. The code goes through `DeskContactService`. */
  changeEmail(actor: DeskActor, fileId: string, email: string): Promise<void>;
  /** Called when an address is checked after payment. */
  onEmailChecked(fileId: string): Promise<void>;
}
