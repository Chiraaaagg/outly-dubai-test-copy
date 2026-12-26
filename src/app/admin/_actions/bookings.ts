"use server";

import "@/server/wiring";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, Errors } from "@/server/lib/errors";
import { parseWith } from "@/server/lib/http";
import { authService } from "@/server/services/auth.service";
import { fmtMinor } from "@/app/admin/_components/desk/format";
import { cancellationService, type ManualCheckOutcome, type ManualRefusalResult, type ManualReturn, type RecordReturnedResult, type ZeroHeldBy } from "@/server/services/cancellation.service";
import { approvalEnvironment, evidenceField, OPS_QUEUE_PERMISSION, opsQueueService, REFETCH_REASONS, type ResolutionResult } from "@/server/services/ops-queue.service";
import { form, runAction, type ActionResult } from "./result";

/**
 * Operations console actions for instant bookings (doc 22 §23 B5, R-B4-5).
 * Each one resolves the session with the permission the page already
 * checked, calls one ops-queue.service method (which checks the permission
 * again and audits by ids and codes only), and returns the shared
 * `ActionResult`. `cancelDeskBookingAction` starts a supplier cancel and a
 * refund, and `checkManualCancelAction` with `recordReturnedAction` leads to
 * one; the others move no money. None but the first sends a supplier mutation.
 *
 *  - `bookingPageStampAction` only reads, for an open page that asks whether
 *    it is still up to date. It has the page's own guard.
 *  - `deliberateReadAction` and `requestRefetchAction` need `tickets.resend`.
 *  - `requestResolutionAction` and `approveResolutionAction` need
 *    `bookings.privileged_resolution`, a fresh authenticator code and, in
 *    production, a second approver (approval.service).
 *  - `cancelDeskBookingAction` needs `orders.cancel`, and `refunds.initiate`
 *    to cancel (cancellation.service `staffRequest`): Desk bookings only,
 *    inside the stored policy.
 *  - `checkManualCancelAction`, `refuseManualCancelAction` and
 *    `recordReturnedAction` need both of those: a cancellation TravelDesk
 *    operations make by hand (doc 32), on any order.
 */

const totp = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app");

function refreshPaths(reference: string | undefined) {
  revalidatePath("/admin/bookings");
  if (reference) revalidatePath(`/admin/bookings/${encodeURIComponent(reference)}`);
}

/** Optional, only used to refresh the detail page. */
const referenceField = z.string().trim().max(40).optional();

/** The stamp of the order page as it would be now (`pageStamp`). */
export async function bookingPageStampAction(reference: string): Promise<ActionResult<{ stamp: string }>> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies(OPS_QUEUE_PERMISSION);
    return { stamp: await opsQueueService.pageStamp(actor, parseWith(z.string().trim().min(1).max(40), reference)) };
  });
}

export type DeliberateReadResult = ActionResult<{ outcome: string }>;

export async function deliberateReadAction(_prev: DeliberateReadResult | null, fd: FormData): Promise<DeliberateReadResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("tickets.resend");
    const input = parseWith(z.object({ supplierBookingId: z.uuid(), reference: referenceField }).strict(), {
      supplierBookingId: form.str(fd, "supplierBookingId"),
      reference: form.str(fd, "reference"),
    });
    const r = await opsQueueService.deliberateRead(actor, input.supplierBookingId);
    refreshPaths(input.reference);
    return r;
  });
}

export type RefetchResult = ActionResult<{ documentId: string }>;

export async function requestRefetchAction(_prev: RefetchResult | null, fd: FormData): Promise<RefetchResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("tickets.resend");
    const input = parseWith(z.object({ documentId: z.uuid(), reason: z.enum(REFETCH_REASONS), reference: referenceField }).strict(), {
      documentId: form.str(fd, "documentId"),
      reason: form.str(fd, "reason"),
      reference: form.str(fd, "reference"),
    });
    await opsQueueService.requestRefetch(actor, input.documentId, input.reason);
    refreshPaths(input.reference);
    return { documentId: input.documentId };
  });
}

export type ResolutionActionResult = ActionResult<ResolutionResult>;

/** Refusals a form can act on are field errors; the rest are the result's `refused` reason. */
function stepUpField(r: ResolutionResult): ResolutionResult {
  if (r.status === "refused" && r.reason === "step_up_required") throw Errors.validation({ totpCode: "The code was not accepted; wait for a new one" });
  return r;
}

export async function requestResolutionAction(_prev: ResolutionActionResult | null, fd: FormData): Promise<ResolutionActionResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("bookings.privileged_resolution");
    const totpCode = parseWith(z.object({ totpCode: totp }), { totpCode: form.str(fd, "totpCode") ?? "" }).totpCode;
    const action = form.str(fd, "action");
    const raw =
      action === "close_exception" || action === "close_refund_failed" || action === "close_manual_request"
        ? { action, targetId: form.str(fd, "targetId"), outcome: form.str(fd, "outcome"), evidence: form.str(fd, "evidence") ?? "" }
        : { action, target: form.str(fd, "target"), targetId: form.str(fd, "targetId"), reasonCode: form.str(fd, "reasonCode"), evidence: form.str(fd, "evidence") ?? "" };
    const r = stepUpField(await opsQueueService.requestResolution(actor, raw, { environment: approvalEnvironment(), totpCode }));
    refreshPaths(form.str(fd, "reference"));
    return r;
  });
}

export async function approveResolutionAction(_prev: ResolutionActionResult | null, fd: FormData): Promise<ResolutionActionResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("bookings.privileged_resolution");
    const input = parseWith(z.object({ approvalId: z.uuid(), totpCode: totp, reference: referenceField }).strict(), {
      approvalId: form.str(fd, "approvalId"),
      totpCode: form.str(fd, "totpCode") ?? "",
      reference: form.str(fd, "reference"),
    });
    const r = stepUpField(await opsQueueService.approveResolution(actor, input.approvalId, input.totpCode));
    refreshPaths(input.reference);
    return r;
  });
}

/** `request`: the request it is about, as it stood. The page shows the message only while that is still so. */
export type CancelDeskBookingResult = ActionResult<{ message: string; request: { id: string; status: string; manual: boolean } }>;

const CANCEL_PROGRESS_TEXT: Record<string, string> = {
  requested: "Cancelling with TravelDesk",
  cancelling: "Cancelling with TravelDesk",
  cancel_unverified: "Cancelling with TravelDesk",
  refund_pending: "Cancelled. Refund started.",
  refund_failed: "Cancelled. The refund did not go through. Our team has been told.",
  exception_open: "Sent to a manager.",
};

/** Cancel a confirmed Desk booking inside its free cancellation, or send it to a manager when it is outside. */
export async function cancelDeskBookingAction(_prev: CancelDeskBookingResult | null, fd: FormData): Promise<CancelDeskBookingResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("orders.cancel");
    const input = parseWith(z.object({ orderId: z.uuid(), orderItemId: z.uuid(), kind: z.enum(["cancel", "exception"]), expectedPercent: z.coerce.number().int().min(1).max(100).optional(), reference: referenceField }).strict(), {
      orderId: form.str(fd, "orderId"),
      orderItemId: form.str(fd, "orderItemId"),
      kind: form.str(fd, "kind"),
      expectedPercent: form.str(fd, "expectedPercent"),
      reference: form.str(fd, "reference"),
    });
    const r = await cancellationService.staffRequest(actor, { orderId: input.orderId, orderItemId: input.orderItemId, kind: input.kind, expectedPercent: input.expectedPercent });
    // Also on a refusal: when the refund step has passed, the page must show the new amount.
    refreshPaths(input.reference);
    if (!r.ok) throw r.reason === "not_found" ? Errors.notFound("Booking") : Errors.conflict(r.message);
    const message = r.manual && r.status === "requested" ? "Saved. Now ask TravelDesk operations to cancel it by hand, and what share they return." : (CANCEL_PROGRESS_TEXT[r.status] ?? "Cancelling with TravelDesk");
    return { message, request: { id: r.requestId, status: r.status, manual: r.manual } };
  });
}

/**
 * `ended`: nothing waits on TravelDesk any more, so the page takes the buttons away. `requestId`: the request the message is
 * about. `speaksOf`: the states of it in which the message is true (`stillTrue`); in any other the page drops it.
 */
export type ManualCancelResult = ActionResult<{ message: string; ended: boolean; requestId: string; speaksOf: { statuses: string[]; returned?: number | null } }>;

const MANUAL_CHECK_TEXT: Record<Exclude<ManualCheckOutcome, "cancelled" | "not_open">, string> = {
  still_booked: "TravelDesk still shows it booked. Nothing changed. Ask their operations team, then check again.",
  not_cancelled: "TravelDesk does not show it cancelled yet. Nothing changed. Ask their operations team, then check again.",
  unknown: "TravelDesk gave no clear answer. Nothing changed. Try again in a few minutes.",
  read_failed: "TravelDesk could not be read just now. Nothing changed. Try again in a few minutes.",
  busy: "Another TravelDesk request is running. Nothing changed. Try again in a minute.",
  other_account: "This booking is on another TravelDesk account, so it cannot be checked here. Nothing changed.",
  payment_open: "The payment for this order is not finished yet. Nothing changed. Try again later.",
  not_configured: "TravelDesk is not connected here. Nothing changed.",
};

function manualInput(fd: FormData) {
  return parseWith(z.object({ orderId: z.uuid(), requestId: z.uuid(), reference: referenceField }).strict(), {
    orderId: form.str(fd, "orderId"),
    requestId: form.str(fd, "requestId"),
    reference: form.str(fd, "reference"),
  });
}

function cancelledText(r: ManualReturn): string {
  // Not whether it has arrived: true while it is on its way and once it is made.
  if (r.refund === "started") return `TravelDesk shows it cancelled. The refund${r.refundMinor === null ? "" : ` of ${fmtMinor(Number(r.refundMinor), r.currency)}, ${r.returnedPercent}%,`} has already started.`;
  if (r.returnedPercent === 0) return "TravelDesk shows it cancelled. TravelDesk returns nothing, so there is no refund.";
  if (r.refund === "not_here") return "TravelDesk shows it cancelled. The refund was not made here and does not start by itself.";
  if (r.maxPercent !== null && r.returnedPercent === null) return "TravelDesk shows it cancelled. No refund starts until someone records what TravelDesk returns.";
  if (r.returnedPercent === null || r.refundMinor === null) return "TravelDesk shows it cancelled. The refund amount could not be read, so a manager must handle it.";
  return `TravelDesk shows it cancelled. The refund of ${fmtMinor(Number(r.refundMinor), r.currency)}, ${r.returnedPercent}%, starts by itself.`;
}

/** The states `cancelledText` is true in. */
function cancelledIn(r: ManualReturn) {
  const waits = r.returnedPercent === 0 ? ["requested", "refund_failed", "refused"] : ["requested"];
  return { statuses: r.refund === "started" ? ["refund_pending", "refunded"] : r.refund === "not_here" ? ["refund_failed", "refused"] : waits, returned: r.returnedPercent };
}

/** "Check with TravelDesk": one read. The refund follows by itself, once TravelDesk shows the booking cancelled and what it returns is recorded. */
export async function checkManualCancelAction(_prev: ManualCancelResult | null, fd: FormData): Promise<ManualCancelResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("orders.cancel");
    const input = manualInput(fd);
    const r = await cancellationService.checkManual(actor, { orderId: input.orderId, requestId: input.requestId });
    if (!r.ok) throw Errors.notFound("Cancellation");
    refreshPaths(input.reference);
    // A refusal, as for the record: the refresh can take the request away, or bring a newer one.
    if (r.outcome === "not_open") throw Errors.conflict("This request is not waiting for TravelDesk any more. Nothing changed.");
    if (r.outcome === "cancelled") return { message: cancelledText(r), ended: true, requestId: input.requestId, speaksOf: cancelledIn(r) };
    return { message: MANUAL_CHECK_TEXT[r.outcome], ended: false, requestId: input.requestId, speaksOf: { statuses: ["requested"] } };
  });
}

/** Why "TravelDesk refused" was not saved: the read before it gave no clear "still booked". */
const REFUSAL_UNCLEAR_TEXT: Record<Extract<ManualRefusalResult, { reason: "unclear" }>["check"], string> = {
  not_cancelled: "TravelDesk does not clearly show it still booked. Nothing changed. Try again in a few minutes.",
  unknown: MANUAL_CHECK_TEXT.unknown,
  read_failed: MANUAL_CHECK_TEXT.read_failed,
  busy: MANUAL_CHECK_TEXT.busy,
  payment_open: "TravelDesk shows it cancelled, but the payment for this order is not finished yet. Nothing changed. Try again later.",
  other_account: MANUAL_CHECK_TEXT.other_account,
  not_configured: MANUAL_CHECK_TEXT.not_configured,
};

/** "TravelDesk refused": one read first, then the request ends if TravelDesk still shows it booked. The booking stands and nothing is refunded. */
export async function refuseManualCancelAction(_prev: ManualCancelResult | null, fd: FormData): Promise<ManualCancelResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("orders.cancel");
    const input = manualInput(fd);
    const r = await cancellationService.refuseManual(actor, { orderId: input.orderId, requestId: input.requestId });
    refreshPaths(input.reference);
    if (!r.ok) {
      if (r.reason === "not_found") throw Errors.notFound("Cancellation");
      // Not a conflict: the request is as it was, so its dialog says this and can ask again.
      if (r.reason === "unclear") throw new AppError({ status: 503, code: "UNAVAILABLE", message: REFUSAL_UNCLEAR_TEXT[r.check] });
      throw Errors.conflict("This request is not open any more. Nothing changed.");
    }
    if (r.outcome === "cancelled") return { message: `Not saved as refused. ${cancelledText(r)}`, ended: true, requestId: input.requestId, speaksOf: cancelledIn(r) };
    return { message: r.created ? "Saved. The booking stays as it is and nothing is refunded. Tell the client." : "Already saved as refused.", ended: true, requestId: input.requestId, speaksOf: { statuses: ["refused"] } };
  });
}

const RETURN_REFUSED_TEXT: Record<Exclude<Extract<RecordReturnedResult, { ok: false }>["reason"], "not_found" | "too_high">, string> = {
  started: "The refund has already started. Nothing changed.",
  failed_refund: "The refund was started and failed, so the recorded share is final. Nothing changed. Check the payment provider.",
  ended: "This request is not open any more. Nothing changed.",
  lock_unreadable: "The most this client can get cannot be read. Nothing was recorded. Send this to a manager.",
};

/** Why a recorded 0 did not close the request, and what to do. The money is named for the payment: it may be for another booking of the order. */
const ZERO_HELD_TEXT: Record<ZeroHeldBy, string> = {
  provider_unread: "Not closed yet: the payment provider cannot be read just now. Record 0 again later to close it.",
  provider_mismatch: "Not closed yet: this payment does not match our payment account. Check the provider's dashboard, then have this request closed with no refund.",
  refund_open: "Not closed yet: another refund on this payment is still open. Record 0 again once it is done.",
  money_back: "Not closed yet: money already went back on this payment. Check what it was for, then have this request closed with no refund.",
};

/** No numbers: the dialog above it names the range of this request. */
const PERCENT_TEXT = "Enter a whole number in the allowed range";

/** "TravelDesk returns N%": what the client gets back. The refund itself waits until TravelDesk shows the booking cancelled. */
export async function recordReturnedAction(_prev: ManualCancelResult | null, fd: FormData): Promise<ManualCancelResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("orders.cancel");
    const input = manualInput(fd);
    // As text first: an empty field must never count as 0, which means no refund.
    const { percent, evidence } = parseWith(z.object({ percent: z.string().trim().regex(/^\d{1,3}$/, PERCENT_TEXT).transform(Number).refine((n) => n <= 100, PERCENT_TEXT), evidence: evidenceField }).strict(), {
      percent: form.str(fd, "percent") ?? "",
      evidence: form.str(fd, "evidence") ?? "",
    });
    const r = await cancellationService.recordReturned(actor, { orderId: input.orderId, requestId: input.requestId, percent, evidence });
    refreshPaths(input.reference);
    if (!r.ok) {
      if (r.reason === "not_found") throw Errors.notFound("Cancellation");
      throw r.reason === "too_high" ? Errors.validation({ percent: `The client can get at most ${r.max}%` }) : Errors.conflict(RETURN_REFUSED_TEXT[r.reason]);
    }
    const gets = r.refundMinor === null ? "" : ` The client gets ${fmtMinor(Number(r.refundMinor), r.currency)}.`;
    // "Not closed yet" ends with the close. A share of a request that TravelDesk refused in the end is nobody's money.
    const statuses = r.heldBy ? ["refund_failed"] : ["requested", "refund_failed", ...(r.returnedPercent === 0 ? ["refused"] : ["refund_pending", "refunded"])];
    return { message: r.returnedPercent === 0 ? `Recorded: TravelDesk returns nothing. ${r.heldBy ? ZERO_HELD_TEXT[r.heldBy] : "No refund."}` : `Recorded: TravelDesk returns ${r.returnedPercent}%.${gets}`, ended: false, requestId: input.requestId, speaksOf: { statuses, returned: r.returnedPercent } };
  });
}
