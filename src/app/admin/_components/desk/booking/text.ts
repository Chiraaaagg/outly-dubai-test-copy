import type { ActionResult } from "@/app/admin/_actions/result";
import type { DeskCheck, DeskChangedField, DeskDraft, DeskFileView, DeskLineDraft, DeskOfferDetail, DeskPhase } from "@/server/staffdesk/contracts";
import { refundStepsPhrase } from "@/lib/refund-steps";
import { fmtDayTime } from "../format";

/** Words and small lookups of the booking screen. Pure. Money, limits and states come from the server as they are. */

/** Cancellation terms under the total, with the partial refund steps after the free window (doc 32). `strict` gets the warning tone. */
export function termsOf(check: Pick<DeskCheck, "freeCancellationUntil" | "nonRefundableAfterConfirm" | "refundSteps">): { text: string; strict: boolean } {
  const free = check.freeCancellationUntil;
  const steps = check.refundSteps?.steps ?? [];
  if (!check.nonRefundableAfterConfirm && steps.length) {
    // The same words as the payment page: a percent without "back" could read as a charge.
    const back = `${refundStepsPhrase(steps, fmtDayTime)}. No refund after.`;
    return { text: free ? `Free until ${fmtDayTime(free)}. Then ${back}` : back.charAt(0).toUpperCase() + back.slice(1), strict: false };
  }
  if (check.nonRefundableAfterConfirm || !free) return { text: "Cannot be cancelled after issue", strict: true };
  return { text: `Free cancellation until ${fmtDayTime(free)}`, strict: false };
}

export const CHANGED_FIELD: Record<DeskChangedField["field"], string> = {
  total: "Total",
  seats: "Seats",
  slot: "Start time",
  terms: "Terms",
  cancellation: "Cancellation",
  pickup: "Pickup",
};

/** The chat message with the link under it, unless the message already carries it. */
export function messageWithLink(message: string, url: string): string {
  return message.includes(url) ? message : `${message}\n${url}`;
}

/** The message as shown: the address itself is long and says nothing to the agent. */
export const messageWithoutLink = (message: string, url: string | null): string => (url ? message.replace(url, "").trim() : message);

/** A refused approval in words for the manager: these two limits are the seller's, not theirs. */
export function approvalRefused<T>(r: ActionResult<T>): ActionResult<T> {
  if (r.ok) return r;
  if (r.code === "over_daily_limit") return { ...r, message: "This agent is over today's limit.", recovery: "Hand the booking over to a colleague, who sends it for approval again." };
  if (r.code === "not_pilot_user") return { ...r, message: "This agent is not on the list of people who may take payments yet.", recovery: "Hand the booking over to a colleague who is." };
  return r;
}

export const waChat = (phoneE164: string): string => `https://wa.me/${phoneE164.replace(/\D/g, "")}`;

export const isBooked = (phase: DeskPhase): boolean => phase === "confirmed" || phase === "ticket_ready";

/** Before the operator's answer. A booking that ended, was cancelled or is being cancelled is not on its way to a confirmation. */
export const isUnconfirmed = (phase: DeskPhase): boolean => phase === "awaiting" || phase === "authorized" || phase === "captured" || phase === "external_wait";

/** What the client holds in their hand first: the ticket, else a voucher, else an entry document. Never the invoice. */
export function ticketToPrint(view: Pick<DeskFileView, "ticket">) {
  const docs = view.ticket?.documents ?? [];
  return docs.find((d) => d.kind === "ticket") ?? docs.find((d) => d.kind === "voucher") ?? docs.find((d) => d.kind === "entry") ?? null;
}

/* -------------------------------------------------------------- draft edits */

/** The one line release 1 sells, or null before an activity is chosen. */
export const lineOf = (draft: DeskDraft): DeskLineDraft | null => {
  const line = draft.lines[0];
  return line?.variantId && line.mappingId ? line : null;
};

/** Variant ids are short texts that repeat between activities, so an option is named by both ids. */
export const optionKey = (o: { productId: string; variantId: string }): string => `${o.productId}|${o.variantId}`;

/** Guests for a newly chosen option: kept from before when the same kinds exist, else two of the first kind. */
export function startUnits(units: DeskOfferDetail["units"], before: Record<string, number> = {}): Record<string, number> {
  const keep = units.some((u) => (before[u.unitId] ?? 0) > 0);
  return Object.fromEntries(
    units.map((u, i) => {
      const wanted = keep ? (before[u.unitId] ?? u.min) : i === 0 ? 2 : u.min;
      return [u.unitId, Math.min(u.max, Math.max(u.min, wanted))];
    }),
  );
}

/** A new option on the same booking keeps the date when it can still be sold; time and hotel belong to the old option. */
export function lineFor(offer: DeskOfferDetail, before: Pick<DeskLineDraft, "serviceDate" | "units"> | null): DeskLineDraft {
  const date = before?.serviceDate ?? null;
  return {
    productId: offer.productId,
    variantId: offer.variantId,
    mappingId: offer.mappingId,
    serviceDate: date && date >= offer.firstDate && date <= offer.lastDate ? date : null,
    slotRef: null,
    units: startUnits(offer.units, before?.units),
    pickup: null,
  };
}

/** Ages as typed, one field per guest: the numbers, or null until every guest has one from 0 to 120. */
export function agesFrom(typed: readonly string[], count: number): number[] | null {
  if (count === 0) return null;
  const ages = Array.from({ length: count }, (_, i) => (/^\d{1,3}$/.test((typed[i] ?? "").trim()) ? Number(typed[i]) : -1));
  return ages.every((a) => a >= 0 && a <= 120) ? ages : null;
}

/** Ages go in only when every guest of that kind has one; until then the server lists them as missing. */
export function withAges(line: DeskLineDraft, unitId: string, ages: number[] | null): DeskLineDraft {
  const { [unitId]: _before, ...rest } = line.ages ?? {};
  const all = ages ? { ...rest, [unitId]: ages } : rest;
  const { ages: _all, ...bare } = line;
  return Object.keys(all).length ? { ...bare, ages: all } : bare;
}

/** Start times as the picker needs them: two that read the same get a number, so each can be chosen. */
export function namedSlots<T extends { label: string }>(slots: readonly T[]): (T & { name: string })[] {
  const seen = new Map<string, number>();
  return slots.map((s) => {
    const n = (seen.get(s.label) ?? 0) + 1;
    seen.set(s.label, n);
    return { ...s, name: n === 1 ? s.label : `${s.label} (${n})` };
  });
}
