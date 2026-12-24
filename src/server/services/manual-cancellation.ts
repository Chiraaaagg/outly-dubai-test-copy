import "server-only";
import { Prisma } from "@prisma/client";
import { partialRefundMinor } from "@/lib/refund-steps";

/**
 * A cancellation our team has TravelDesk operations make by hand (doc 32): the
 * supplier's API cancels at a 100% refund only, so one inside a 75% or 50%
 * step is never sent through it. Such a request carries three keys in its
 * eligibility snapshot, written once when it was made. Kept apart from the two
 * services that read them (cancellation and the booking engine), so both ask
 * the same question.
 *
 * Any one of the keys makes the request a manual one. So a damaged snapshot
 * still never sends an API cancel and never reads as a full refund: its
 * percent is null, and whoever needs an amount must stop and tell staff.
 */
export interface ManualLock {
  /** The refund percent fixed for this request, 1 to 99; null when the snapshot cannot be trusted. */
  percent: number | null;
  /** The end of the step it was asked in; null when unreadable. Used for alerts and shown to staff only. */
  stepUntilUtc: string | null;
}

/** The request's reason codes: made and waiting for our team, and ended because TravelDesk said no. */
export const MANUAL_CANCEL_REASON = "manual_supplier_cancel";
export const MANUAL_REFUSED_REASON = "supplier_refused_manual";
/** The refund was stopped because money already went back at the payment provider, outside Outly. */
export const REFUND_OUTSIDE_REASON = "refund_made_outside_outly";

/** The snapshot keys of a request made inside a partial refund step. No amounts. */
export function manualLockSnapshot(percent: number, stepUntilUtc: string) {
  return { mode: "manual", lockedPercent: percent, lockedStepUntilUtc: stepUntilUtc };
}

/** The lock of a manual request, or null for every other request. */
export function readManualLock(eligibility: unknown): ManualLock | null {
  if (typeof eligibility !== "object" || eligibility === null) return null;
  if (!("mode" in eligibility) && !("lockedPercent" in eligibility) && !("lockedStepUntilUtc" in eligibility)) return null;
  const { mode, lockedPercent: p, lockedStepUntilUtc: until } = eligibility as { mode?: unknown; lockedPercent?: unknown; lockedStepUntilUtc?: unknown };
  return {
    percent: mode === "manual" && typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 99 ? p : null,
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
