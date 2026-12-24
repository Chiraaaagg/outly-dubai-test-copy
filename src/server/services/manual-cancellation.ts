import "server-only";
import { Prisma } from "@prisma/client";
import { partialRefundMinor } from "@/lib/refund-steps";

/**
 * A cancellation our team has TravelDesk operations make by hand (doc 32): the
 * supplier's API cancels at a 100% refund only, so one inside a 75% or 50%
 * step is never sent through it. Such a request carries three keys in its
 * eligibility snapshot, written once when it was made. A full cancellation gets
 * them later, at 100%, when the API could not make it (`handToStaff` in
 * cancellation.service.ts). Kept apart from the two services that read them
 * (cancellation and the booking engine), so both ask the same question.
 *
 * Any one of the keys makes the request a manual one. So a damaged snapshot
 * still never sends an API cancel and never reads as a full refund: its
 * percent is null, and whoever needs an amount must stop and tell staff.
 */
export interface ManualLock {
  /** The refund percent fixed for this request, 1 to 100; null when the snapshot cannot be trusted. */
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
 * else writes a waiting request but a staff clear, which starts the day again.
 */
export const REFUND_MISMATCH_REASON = "refund_provider_mismatch" satisfies RefundWaitReason;
/** The provider holds two refunds with our reference, or one with another amount. Only a person can tell what happened. */
export const REFUND_REFERENCE_REASON = "refund_reference_mismatch";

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

/** `readManualLock(...) === null` in SQL, for `cancellation_requests cr`: a JSON null still counts as a key. */
export const NOT_MANUAL_SQL = Prisma.sql`(cr.eligibility->'mode') IS NULL AND (cr.eligibility->'lockedPercent') IS NULL AND (cr.eligibility->'lockedStepUntilUtc') IS NULL`;

/**
 * What a request pays back of the item's payable: all of it, or the locked
 * percent of a manual one. Null when that cannot be told; never a guess.
 */
export function requestRefundMinor(eligibility: unknown, payableMinor: bigint | null): bigint | null {
  if (payableMinor === null || payableMinor <= 0n) return null;
  const lock = readManualLock(eligibility);
  if (!lock) return payableMinor;
  if (lock.percent === null) return null;
  const amount = partialRefundMinor(payableMinor, lock.percent);
  return amount > 0n ? amount : null;
}
