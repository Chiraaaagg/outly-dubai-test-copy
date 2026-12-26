import { fmtMinor } from "@/app/admin/_components/desk/format";
import type { Currency } from "@/lib/types";
import type { RefundShare } from "@/server/services/ops-queue.service";

/** Words and small rules of the hand cancellation on the order page, apart from the components so that both sides can use them. */

const amountOf = (s: RefundShare): string => (s.minor === null ? "" : `, ${fmtMinor(Number(s.minor), s.currency as Currency)}`);

/** What staff refund at the payment provider for a request whose refund failed here. Null for one that is not made by hand: all of it is due. */
export function refundNowText(share: RefundShare | null): string | null {
  if (!share) return null;
  if (share.percent === null) return "The most this client can get cannot be read. Send this to a manager before any refund.";
  if (!share.recorded) return `Refund at most ${share.percent}%${amountOf(share)}, and only what TravelDesk returned.`;
  if (share.percent === 0) return "TravelDesk returns nothing. Refund nothing.";
  return `Refund exactly ${share.percent}%${amountOf(share)}.`;
}

/** The recorded percent beside a request, also a closed one. Null when none is recorded. */
export function recordedText(share: RefundShare | null, status: string): string | null {
  if (!share?.recorded) return null;
  if (share.percent === 0) return "Recorded: TravelDesk returns nothing";
  // Refused: the booking stands, so the share became nobody's money.
  return `Recorded: TravelDesk returns ${share.percent}%${status === "refused" ? "" : `${amountOf(share)} for the client`}`;
}

/** What the page shows of the item's newest request. `returned`: the recorded percent. */
export type RequestState = { status: string; returned: number | null };

/** The states a saved answer is true in. `returned` absent: it says nothing about the share. */
export type SpeaksOf = { statuses: readonly string[]; returned?: number | null };

/**
 * Whether a saved answer still stands. `states`: every state the page has shown since the button was pressed, the one at
 * that moment first. Until the page shows a state the answer speaks of, it stands only while nothing has changed yet.
 * After that it goes with the first state it does not speak of, and does not come back.
 */
export function stillTrue(states: readonly (RequestState | null)[], of: SpeaksOf): boolean {
  const speaks = (s: RequestState | null) => s !== null && of.statuses.includes(s.status) && (of.returned === undefined || of.returned === s.returned);
  const at = states.findIndex(speaks);
  return at < 0 ? states.length === 1 : states.slice(at).every(speaks);
}

/** An answer with its turn: which one came last. */
export type Turned<T> = T & { turn: number };

/** Whether `answer` came after every other one. An older answer may not stand beside it, or hide it. */
export function isLast(answer: { turn: number } | null, others: readonly ({ turn: number } | null)[]): boolean {
  return answer !== null && others.every((o) => o === null || o.turn < answer.turn);
}

type RecordAnswer = { ok: boolean; code?: string };

/** An answer refused because the request has moved on: the refund started, or it closed. The panel says it, because the refresh takes the form away. */
export const isFinalRefusal = (result: RecordAnswer | null): boolean => result?.ok === false && (result.code === "CONFLICT" || result.code === "NOT_FOUND");

/** Whether the record dialog closes on the answer to what it sent: saved, or refused for good. `sent`: null since it was opened again. */
export const recordAnswered = (result: RecordAnswer | null, sent: object | null): boolean => sent !== null && (result?.ok === true || isFinalRefusal(result));

/** The typed percent as a whole number from 0 to `max`. Null for anything else: the browser's own check can be off, and an empty field is not 0. */
export function wholePercent(text: string, max: number): number | null {
  const n = /^\d{1,3}$/.test(text) ? Number(text) : null;
  return n !== null && n <= max ? n : null;
}

/**
 * What the percent field shows after a save or a refresh. `shown`: what the page last put there; `recorded`: what it has
 * recorded now. A typed value stays until it is saved. Then the page's own value counts, never the typed one ("07" is
 * saved as 7, and a colleague's record can be newer).
 */
export function percentToShow({ value, shown, recorded, saved }: { value: string; shown: string; recorded: string; saved: boolean }): string {
  return saved || value === shown ? recorded : value;
}
