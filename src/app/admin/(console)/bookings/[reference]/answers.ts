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

/** An answer with its turn: which one came last. */
export type Turned<T> = T & { turn: number };

/** Whether `answer` came after every other one. An older answer may not stand beside it, or hide it. */
export function isLast(answer: { turn: number } | null, others: readonly ({ turn: number } | null)[]): boolean {
  return answer !== null && others.every((o) => o === null || o.turn < answer.turn);
}

/** Whether the record dialog closes because what it sent was just saved. `sent`: null since it was opened again. */
export const justRecorded = (result: { ok: boolean } | null, sent: object | null): boolean => result?.ok === true && sent !== null;
