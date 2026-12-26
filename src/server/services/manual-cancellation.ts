import "server-only";
import { Prisma } from "@prisma/client";
import { partialRefundMinor } from "@/lib/refund-steps";

/**
 * A cancellation our team has TravelDesk operations make by hand (doc 32): the
 * supplier's API cancels at a 100% refund only, so one inside a 75% or 50%
 * step is never sent through it. Such a request carries three keys in its
 * eligibility snapshot, written once when it was made. A full cancellation gets
 * them later, at 100%, when the API could not make it (`handToStaff` in
 * cancellation.service.ts). A Desk client who asked in time while our team
 * acted too late gets them at 100% at once (`askedInTime`). Kept apart from the
 * two services that read them (cancellation and the booking engine), so both
 * ask the same question.
 *
 * Any one of the keys makes the request a manual one. So a damaged snapshot
 * still never sends an API cancel and never reads as a full refund: its
 * percent is null, and whoever needs an amount must stop and tell staff.
 *
 * The locked percent is only the most the client can get. The client gets back
 * what TravelDesk returns to us (owner's rule, 26 December 2026). Staff record
 * that percent on the request (`returnedSnapshot`), and no refund opens before.
 */
export interface ManualLock {
  /** The most this request can pay back, 1 to 100; null when the snapshot cannot be trusted. */
  percent: number | null;
  /** The end of the step it was asked in; null when unreadable or none was stored. Used for alerts and shown to staff only. */
  stepUntilUtc: string | null;
}

/** The request's reason codes: made and waiting for our team, and ended because TravelDesk said no. */
export const MANUAL_CANCEL_REASON = "manual_supplier_cancel";
export const MANUAL_REFUSED_REASON = "supplier_refused_manual";
/** The refund was stopped because money already went back at the payment provider, outside Outly. */
export const REFUND_OUTSIDE_REASON = "refund_made_outside_outly";
/** Ended by a privileged staff resolution because TravelDesk never gave a clear answer. Nothing was refunded. */
export const MANUAL_CLOSED_REASON = "manual_closed_by_staff";
/** Why the refund of a booking already cancelled by hand is not opened yet. It is tried again on every tick. */
export const REFUND_WAIT_REASONS = ["refund_waits_for_other", "refund_provider_unreadable", "refund_provider_mismatch"] as const;
export type RefundWaitReason = (typeof REFUND_WAIT_REASONS)[number];
/**
 * The wait that trying again does not end: no gateway for the payment here, or the provider's answer is not about it.
 * A day after it was first seen the request ends `refund_failed` with this same code, and staff settle it
 * (`close_refund_failed`). The request's `updatedAt` is when it was first seen: it is written with this code, and nothing
 * else writes a waiting request but a staff clear and a new record of what TravelDesk returns, which start the day again.
 */
export const REFUND_MISMATCH_REASON = "refund_provider_mismatch" satisfies RefundWaitReason;
/** The provider holds two refunds with our reference, or one with another amount. Only a person can tell what happened. */
export const REFUND_REFERENCE_REASON = "refund_reference_mismatch";

/** The booking is cancelled, but nobody has recorded what TravelDesk returns, so the refund waits. */
export const RETURN_NOT_RECORDED_REASON = "supplier_return_not_recorded";
/** Ended `refused` although the booking is cancelled: TravelDesk returned nothing, so nothing was refunded. */
export const CANCELLED_NO_REFUND_REASON = "cancelled_no_refund";

/** A Desk client's own request to cancel waits for our team, and free cancellation ends soon, or has ended meanwhile (`warnClientAsks`). */
export const CLIENT_ASK_NEAR_DEADLINE_REASON = "client_ask_near_deadline";
export const CLIENT_ASK_DEADLINE_PASSED_REASON = "client_ask_deadline_passed";

/** Our team had ended a request, and TravelDesk shows the booking cancelled after all: a new one is open for them. */
export const CANCELLED_AFTER_END_REASON = "cancelled_after_end";

/**
 * Whether TravelDesk is known to have cancelled the booking before our team asked again: only what it returns and the
 * check are left to do. A later alert can replace the reason code. The new request of a late cancel is then still known by
 * its snapshot: 100% by hand, never handed over (`withoutLateReads`), and not a client who asked in time (`askedInTime`).
 */
export function lateCancelFound(r: { reasonCode: string | null; eligibility: unknown }): boolean {
  if (r.reasonCode === CANCELLED_AFTER_END_REASON) return true;
  return cancelMayHaveLanded(r.eligibility) && !("handedOverAtUtc" in (r.eligibility as object));
}

/** Another open request of the item that gave way to that new one: TravelDesk made the first cancel after all. */
export const REPLACED_REASON = "replaced_by_full_cancel";
/** A request that ended at a lower percent, while a full cancel of the same booking had been sent before it. A person asks TravelDesk what it returned in all. */
export const SHORT_REFUND_REASON = "refund_short_of_full_cancel";
/** TravelDesk refused our cancellation and shows the booking cancelled after all. A person asks what it returned. */
export const CANCELLED_AFTER_REFUSAL_REASON = "cancelled_after_refusal";

/** The snapshot keys of a request TravelDesk operations must make by hand. No amounts. */
export function manualLockSnapshot(percent: number, stepUntilUtc: string | null) {
  return { mode: "manual", lockedPercent: percent, lockedStepUntilUtc: stepUntilUtc };
}

/** The lock of a manual request, or null for every other request. */
export function readManualLock(eligibility: unknown): ManualLock | null {
  if (typeof eligibility !== "object" || eligibility === null) return null;
  if (!("mode" in eligibility) && !("lockedPercent" in eligibility) && !("lockedStepUntilUtc" in eligibility)) return null;
  const { mode, lockedPercent: p, lockedStepUntilUtc: until } = eligibility as { mode?: unknown; lockedPercent?: unknown; lockedStepUntilUtc?: unknown };
  return {
    percent: mode === "manual" && typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 100 ? p : null,
    stepUntilUtc: typeof until === "string" && Number.isFinite(Date.parse(until)) ? until : null,
  };
}

/** The extra snapshot key of a request at 100% for a Desk client who asked in time. */
export const askedInTimeSnapshot = () => ({ askedInTime: true });

/**
 * A Desk client asked our team while cancelling was still free, and our team
 * acted after that. It is locked at 100% like a request whose cancel was sent
 * before, but no cancel was sent: the booking and its ticket stand until
 * TravelDesk cancels by hand. Anything but the exact key reads as not one of
 * these, so a damaged snapshot hides the ticket and never offers it.
 */
export function askedInTime(eligibility: unknown): boolean {
  if (readManualLock(eligibility)?.percent !== 100) return false;
  const e = eligibility as { askedInTime?: unknown };
  return e.askedInTime === true && !("handedOverAtUtc" in e);
}

/**
 * Whether an open request says that TravelDesk may have cancelled the booking
 * already, although it still reads `confirmed` here. A refund step is always
 * below 100%, so a manual request at 100% is one whose API cancel was sent
 * before (`handToStaff`, `openAfterEnd`), unless the client asked in time
 * (`askedInTime`). Its ticket is not offered meanwhile.
 */
export const cancelMayHaveLanded = (eligibility: unknown): boolean => readManualLock(eligibility)?.percent === 100 && !askedInTime(eligibility);

/** `readManualLock(...) === null` in SQL, for `cancellation_requests cr`: a JSON null still counts as a key. */
export const NOT_MANUAL_SQL = Prisma.sql`(cr.eligibility->'mode') IS NULL AND (cr.eligibility->'lockedPercent') IS NULL AND (cr.eligibility->'lockedStepUntilUtc') IS NULL`;

/** What TravelDesk returns, as a staff member recorded it on an open manual request: the percent, who and when. No amounts. */
export const returnedSnapshot = (percent: number, staffId: string, at: Date) => ({ returnedPercent: percent, returnedBy: staffId, returnedAtUtc: at.toISOString() });

/**
 * The recorded percent of a manual request, 0 up to its lock. Null: nobody
 * recorded one, or it cannot be trusted. Then no refund may open.
 */
export function readReturned(eligibility: unknown): number | null {
  const max = readManualLock(eligibility)?.percent;
  if (!max) return null;
  const { returnedPercent: p } = eligibility as { returnedPercent?: unknown };
  return typeof p === "number" && Number.isInteger(p) && p >= 0 && p <= max ? p : null;
}

/**
 * The most a request can pay back of the item's payable: all of it, or the
 * locked percent of a manual one. Null when that cannot be told; never a guess.
 */
export function maxRefundMinor(eligibility: unknown, payableMinor: bigint | null): bigint | null {
  if (payableMinor === null || payableMinor <= 0n) return null;
  const lock = readManualLock(eligibility);
  if (!lock) return payableMinor;
  if (lock.percent === null) return null;
  const amount = partialRefundMinor(payableMinor, lock.percent);
  return amount > 0n ? amount : null;
}

/**
 * What a request owes the client: all of it, or for a manual one the percent
 * TravelDesk returns, 0n when that is nothing. Null while it is not recorded,
 * or when it cannot be told; never a guess.
 */
export function requestRefundMinor(eligibility: unknown, payableMinor: bigint | null): bigint | null {
  if (!readManualLock(eligibility)) return maxRefundMinor(eligibility, payableMinor);
  const returned = readReturned(eligibility);
  if (returned === null || payableMinor === null || payableMinor <= 0n) return null;
  return returned === 0 ? 0n : partialRefundMinor(payableMinor, returned);
}

/**
 * Late cancels. A request handed to our team at 100% had an API cancel sent
 * that did not show at TravelDesk. It may still land later, with nobody
 * looking. So TravelDesk is read again by itself, a few times: this long after
 * the hand-over, again this long after our team ended the request, and once
 * this long before the start.
 */
export const LATE_READ_AFTER_MS = [1, 6, 24].map((h) => h * 3_600_000);
export const LATE_READ_BEFORE_START_MS = 3 * 3_600_000;
/** A read that settled nothing (no answer, or the payment was not at rest yet) is tried again this often, for this long. Then the next time above comes. */
export const LATE_READ_RETRY_MS = 15 * 60_000;
export const LATE_READ_RETRY_FOR_MS = 2 * 3_600_000;
const LATE_READ_UNSETTLED: readonly unknown[] = ["read_failed", "payment_open", "error"];

/** The snapshot key that says when a request was handed over, and so that these reads are due. */
export const handedOverSnapshot = (at: Date) => ({ handedOverAtUtc: at.toISOString() });

/**
 * The snapshot for the new request of a late cancel: TravelDesk's answer is known, and the refund is for our team to start.
 * What was recorded on the ended request was said about another answer of TravelDesk, so it is left out too.
 */
export function withoutLateReads<T extends object>(eligibility: T): Omit<T, "handedOverAtUtc" | "returnedPercent" | "returnedBy" | "returnedAtUtc"> {
  const { handedOverAtUtc: _h, returnedPercent: _p, returnedBy: _b, returnedAtUtc: _a, ...rest } = eligibility as T & Record<"handedOverAtUtc" | "returnedPercent" | "returnedBy" | "returnedAtUtc", unknown>;
  return rest;
}

/** Whether such a read is due now. `reads`: the ones made so far, none after one that found it cancelled. */
export function lateReadDue(eligibility: unknown, closedAt: Date | null, reads: readonly { at: Date; outcome: unknown }[], now: Date): boolean {
  const e = (typeof eligibility === "object" && eligibility !== null ? eligibility : {}) as { handedOverAtUtc?: unknown; serviceStartUtc?: unknown };
  const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) : Number.NaN);
  const handed = ms(e.handedOverAtUtc);
  if (!Number.isFinite(handed) || reads.some((r) => r.outcome === "cancelled")) return false;
  const from = Math.max(handed, closedAt?.getTime() ?? 0);
  const passed = [...LATE_READ_AFTER_MS.map((d) => from + d), ms(e.serviceStartUtc) - LATE_READ_BEFORE_START_MS].filter((t) => t > from && t <= now.getTime());
  if (!passed.length) return false;
  const due = Math.max(...passed);
  const since = reads.filter((r) => r.at.getTime() >= due);
  if (!since.length) return true;
  if (since.some((r) => !LATE_READ_UNSETTLED.includes(r.outcome))) return false;
  const last = since.reduce((a, b) => (b.at > a.at ? b : a));
  // An error of our own proves nothing and may hide a due refund: that one is tried again for as long as the request is looked at.
  return now.getTime() - last.at.getTime() >= LATE_READ_RETRY_MS && (last.outcome === "error" || now.getTime() - due < LATE_READ_RETRY_FOR_MS);
}
