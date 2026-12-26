/**
 * What the client's payment page (/pay) and its routes exchange
 * (docs/backend/31-staff-booking-workspace-plan.md §2.26). Types and texts only,
 * safe in a browser bundle: nothing here names the staff Desk.
 *
 * Never part of these shapes: phone, full email, pickup hotel, supplier, cost,
 * ticket, staff name.
 */
import type { Currency } from "./types";

export type PayLinkState =
  /** The client can press pay. */
  | "open"
  /** A payment page is open in this or another tab. */
  | "paying"
  /** Approved or charged; not booked yet. */
  | "paid"
  | "booked"
  | "ticket_ready"
  /** Booked, and the operator is asked to cancel it. It is not cancelled yet. */
  | "cancelling"
  /** The cancellation was sent and may have been made already, but the operator does not show it yet. The ticket must not be used. */
  | "cancel_checking"
  | "not_booked_released"
  | "not_booked_refunded"
  /** It was booked, then cancelled, and the refund is on its way. It may be a part of the payment. */
  | "cancelled_refunding"
  /** It was booked, then cancelled, and no refund has started: our team decides what goes back. */
  | "cancelled"
  /** The same, and our team knows that the operator returns a share of it: the client gets that back. */
  | "cancelled_returning"
  /** It was booked, then cancelled, and the operator returned nothing: there is no refund. */
  | "cancelled_no_refund"
  | "ended"
  | "replaced"
  | "changed"
  /** Unknown, malformed or cancelled: one neutral answer. */
  | "unavailable";

export interface PayLinkSummary {
  activity: string;
  option: string;
  when: string;
  guests: string;
  /** Add up to `totalMinor`; when they do not, the page shows the total only. */
  lines: { label: string; amountMinor: number }[];
  totalMinor: number;
  currency: Currency;
  cancellation: string;
  /** True when it cannot be cancelled after payment: shown with the warning tone. */
  strict: boolean;
  /** ISO 8601, UTC; the page shows it in Dubai time. */
  payBefore: string;
  /** The last activity day ("2026-12-30") of a paid booking: the open page stops asking after it. Null before payment. */
  lastDay: string | null;
  seller: string;
}

export interface PayLinkView {
  state: PayLinkState;
  /** Null for `unavailable`, `ended`, `replaced` and `changed`. */
  summary: PayLinkSummary | null;
  reference: string | null;
  /** With `booked` and `ticket_ready`: the client asked to cancel, and the operator refused. */
  cancelRefused?: boolean;
  /** Masked address when one was typed, and whether it is checked. */
  email: { masked: string; checked: boolean } | null;
}

export type PayLinkStart =
  | { ok: true; redirectUrl: string }
  | { ok: false; reason: PayLinkRefusal; view: PayLinkView };
export type PayLinkRefusal = "state" | "try_again" | "cannot_pay_now" | "closing_earlier";

export const PAY_LINK_REFUSAL_TEXT: Record<Exclude<PayLinkRefusal, "state">, string> = {
  try_again: "Please try again in a minute.",
  cannot_pay_now: "We can't take payment right now. Message us on WhatsApp.",
  closing_earlier: "We're closing the earlier payment page. Try again in a minute.",
};

export const PAY_PATH = "/pay";
/** Version of the terms line above the pay button; stored with the press. */
export const PAY_TERMS_VERSION = "2026-12-23";
/** POST bodies. The token travels in the body, never in an address. */
export interface PayLinkTokenBody {
  token: string;
}
export interface PayLinkCodeBody extends PayLinkTokenBody {
  code: string;
}
/** Answer of both `sendCode` and `checkCode`. */
export type PayLinkCodeResult = { ok: true } | { ok: false; reason: "wrong" | "expired" | "limit" | "unavailable" };
export const PAY_API = {
  view: "/api/pay/view",
  start: "/api/pay/start",
  sendCode: "/api/pay/email-code",
  checkCode: "/api/pay/email-check",
} as const;
