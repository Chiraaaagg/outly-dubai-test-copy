import { describe, expect, it } from "vitest";
import {
  bookingReasonText,
  cancellationReason,
  clearAttentionRefusal,
  detailHref,
  maskedContact,
  maskRecipient,
  mergeRows,
  pageWindow,
  QUEUE_MAX_PAGE,
  QUEUE_MAX_PAGE_SIZE,
  QUEUE_PAGE_SIZE,
  refundShareOf,
  resolutionInputSchema,
  stateLabel,
  type QueueRow,
} from "../ops-queue.service";

/** Pure parts of ops-queue.service.ts; the queries and staff actions run in src/server/__tests__/b5/console-*.test.ts (db project). */

function row(key: string, since: string): QueueRow {
  return {
    key,
    source: "supplier_booking",
    id: key,
    orderId: null,
    orderReference: null,
    orderItemId: null,
    itemTitle: null,
    serviceDate: null,
    since,
    state: "outcome_unknown",
    stateLabel: "Outcome unknown",
    tone: "danger",
    detail: null,
    attention: false,
    contact: null,
    href: null,
  };
}

describe("ops queue helpers", () => {
  it("a cancellation reason that asks staff to act shows only while the request waits on TravelDesk", () => {
    const manual = { reasonCode: "manual_supplier_cancel" };
    expect(cancellationReason({ ...manual, status: "requested" }, "confirmed")).toBe("Ask TravelDesk to cancel it by hand");
    expect(cancellationReason({ ...manual, status: "requested" }, "cancelled")).toBeNull();
    expect(cancellationReason({ status: "requested", reasonCode: "cancelled_after_end" }, "confirmed")).toBe("TravelDesk shows it cancelled now. Record what TravelDesk returns, then check with TravelDesk. No refund starts before both");
    for (const status of ["refund_pending", "refunded", "refused"]) {
      expect(cancellationReason({ ...manual, status }, "cancelled"), status).toBeNull();
      expect(cancellationReason({ status, reasonCode: "cancelled_after_end" }, "cancelled"), status).toBeNull();
      expect(cancellationReason({ status, reasonCode: "cancel_near_deadline" }, "cancelled"), status).toBeNull();
      expect(cancellationReason({ status, reasonCode: "cancel_near_start" }, "cancelled"), status).toBeNull();
    }
    // It waits on staff exactly while the booking is cancelled.
    expect(cancellationReason({ status: "requested", reasonCode: "supplier_return_not_recorded" }, "cancelled")).toBe("TravelDesk shows it cancelled. Record what TravelDesk returns. No refund starts before that");
    expect(cancellationReason({ status: "refused", reasonCode: "cancelled_no_refund" }, "cancelled")).toBe("Cancelled. TravelDesk returned nothing, so no refund is due");
    // A full cancel was sent before this one: staff ask what came back in all, also once it is paid.
    const short = { reasonCode: "refund_short_of_full_cancel" };
    for (const status of ["refund_pending", "refunded"]) expect(cancellationReason({ ...short, status }, "cancelled")).toMatch(/^A cancellation with a full refund was sent before this one\. Ask TravelDesk what it returned in all\./);
    expect(cancellationReason({ ...short, status: "refund_failed" }, "cancelled")).toMatch(/^The refund was not made here\. Check the payment provider first\. A cancellation/);
    expect(cancellationReason({ status: "exception_closed", reasonCode: "replaced_by_full_cancel" }, "confirmed")).toMatch(/^Replaced: TravelDesk cancelled it after the first request/);
    // Why a request ended still shows, and so does a code without a label.
    expect(cancellationReason({ status: "refused", reasonCode: "supplier_refused_manual" }, "confirmed")).toBe("TravelDesk refused to cancel");
    expect(cancellationReason({ status: "exception_closed", reasonCode: "handled_by_staff_cancel" }, "confirmed")).toBe("Our team started the cancellation for the client");
    expect(cancellationReason({ status: "exception_closed", reasonCode: "handled_by_client_cancel" }, "cancelled")).toBe("The client asked to cancel online");
    expect(cancellationReason({ status: "refunded", reasonCode: "some_code" }, "cancelled")).toBe("some_code");
    expect(cancellationReason({ status: "requested", reasonCode: null }, undefined)).toBeNull();
    expect(cancellationReason({ status: "exception_open", reasonCode: "client_ask_near_deadline" }, "confirmed")).toMatch(/^The client asked to cancel\. Cancel it before free cancellation ends/);
    expect(cancellationReason({ status: "exception_open", reasonCode: "client_ask_deadline_passed" }, "confirmed")).toMatch(/^The client asked in time, and free cancellation is over now\. Have it cancelled by hand now\. The client gets only what TravelDesk returns/);
    for (const reasonCode of ["client_ask_near_deadline", "client_ask_deadline_passed"])
      for (const state of ["cancelled", "cancel_refused", undefined]) expect(cancellationReason({ status: "exception_open", reasonCode }, state)).toMatch(/the booking has changed since\. The client gets only what TravelDesk returns/);
  });

  it("the short refund names the recorded percent, on the request and on the booking", () => {
    const short = { reasonCode: "refund_short_of_full_cancel", eligibility: { mode: "manual", lockedPercent: 75, lockedStepUntilUtc: null, returnedPercent: 40 } };
    for (const status of ["refunded", "refund_failed"]) expect(cancellationReason({ ...short, status }, "cancelled")).toContain("If that is more than the recorded 40%, the client is owed the rest");
    expect(cancellationReason({ ...short, status: "refunded", eligibility: {} }, "cancelled")).toContain("If that is more than the client got back, the client is owed the rest");
    const flagged = { errorCode: "refund_short_of_full_cancel", attentionRequiredAt: new Date() };
    expect(bookingReasonText(flagged, 0)).toContain("more than the recorded 0%");
    expect(bookingReasonText(flagged, null)).toContain("more than the client got back");
    expect(bookingReasonText({ ...flagged, attentionRequiredAt: null }, 40)).toBeNull();
  });

  it("the share of a manual request past its wait: recorded, or the most it can be; none for any other", () => {
    const facts = { payableMinor: 45_000n, currency: "AED" };
    const lock = { mode: "manual", lockedPercent: 75, lockedStepUntilUtc: null };
    for (const status of ["refund_failed", "refunded"]) expect(refundShareOf({ status, eligibility: { ...lock, returnedPercent: 40 } }, facts)).toEqual({ percent: 40, minor: "18000", currency: "AED", recorded: true });
    expect(refundShareOf({ status: "refund_failed", eligibility: lock }, facts)).toEqual({ percent: 75, minor: "33750", currency: "AED", recorded: false });
    expect(refundShareOf({ status: "refused", eligibility: { ...lock, returnedPercent: 0 } }, facts)).toEqual({ percent: 0, minor: "0", currency: "AED", recorded: true });
    expect(refundShareOf({ status: "refund_failed", eligibility: { mode: "manual" } }, facts)).toEqual({ percent: null, minor: null, currency: "AED", recorded: false });
    expect(refundShareOf({ status: "requested", eligibility: lock }, facts)).toBeNull();
    expect(refundShareOf({ status: "refund_failed", eligibility: {} }, facts)).toBeNull();
  });

  it("labels every state as text with a tone, and falls back to the code for an unknown one", () => {
    expect(stateLabel("supplier_booking", "outcome_unknown")).toEqual({ label: "Outcome unknown", tone: "danger" });
    expect(stateLabel("payment_saga", "capture_unknown").label).toBe("Capture outcome unknown");
    expect(stateLabel("cancellation_request", "exception_open").tone).toBe("accent");
    expect(stateLabel("refund", "something_new")).toEqual({ label: "something new", tone: "neutral" });
  });

  it("keeps page and size inside the limits", () => {
    expect(pageWindow(undefined, undefined)).toEqual({ page: 1, pageSize: QUEUE_PAGE_SIZE });
    expect(pageWindow("0", "-3")).toEqual({ page: 1, pageSize: QUEUE_PAGE_SIZE });
    expect(pageWindow("9999", "500")).toEqual({ page: QUEUE_MAX_PAGE, pageSize: QUEUE_MAX_PAGE_SIZE });
    expect(pageWindow("abc", 5)).toEqual({ page: 1, pageSize: 5 });
  });

  it("merges sources oldest first and slices the requested page", () => {
    const a = [row("a1", "2026-11-01T00:00:00.000Z"), row("a2", "2026-11-01T00:03:00.000Z")];
    const b = [row("b1", "2026-11-01T00:01:00.000Z"), row("b2", "2026-11-01T00:02:00.000Z")];
    expect(mergeRows([a, b], 1, 3).map((r) => r.key)).toEqual(["a1", "b1", "b2"]);
    expect(mergeRows([a, b], 2, 3).map((r) => r.key)).toEqual(["a2"]);
  });

  it("masks contact and recipients for staff without customer PII access", () => {
    expect(maskedContact("+919876543210")).toEqual({ name: null, phone: "+91 ••••• •3210", email: null, masked: true });
    expect(maskedContact(null).phone).toBe("—");
    expect(maskRecipient("someone@example.test")).toBe("s•••@example.test");
    expect(maskRecipient("+971501234567")).toBe("+971 •• ••• 4567");
    expect(maskRecipient("opaque")).toBe("•••");
  });

  it("links to the order's item section", () => {
    expect(detailHref("OUT-123456", "0190-item")).toBe("/admin/bookings/OUT-123456#item-0190-item");
    expect(detailHref("OUT-123456", null)).toBe("/admin/bookings/OUT-123456");
    expect(detailHref(null, "x")).toBeNull();
  });

  it("refuses to clear a flag that holds an automatic money step or resend", () => {
    const at = new Date();
    const order = "0190";
    expect(clearAttentionRefusal("supplier_booking", { state: "confirmed", attentionAt: null, orderId: order })).toBe("not_flagged");
    expect(clearAttentionRefusal("supplier_booking", { state: "confirmed", attentionAt: at, orderId: null })).toBe("no_order");
    for (const state of ["queued", "reserved", "awaiting_payment", "confirming", "awaiting_external"]) {
      expect(clearAttentionRefusal("supplier_booking", { state, attentionAt: at, orderId: order })).toBe("holds_money_step");
    }
    expect(clearAttentionRefusal("supplier_booking", { state: "confirmed", attentionAt: at, orderId: order })).toBeNull();
    // R-B5-6: the recovering states can carry the late-acceptance hold; a late-accepted booking is refused in any state.
    for (const state of ["outcome_unknown", "not_found_unresolved", "cancel_unverified"]) {
      expect(clearAttentionRefusal("supplier_booking", { state, attentionAt: at, orderId: order })).toBe("holds_money_step");
    }
    expect(clearAttentionRefusal("supplier_booking", { state: "confirmed", attentionAt: at, orderId: order, lateAccepted: true })).toBe("late_acceptance_hold");
    expect(clearAttentionRefusal("supplier_booking", { state: "manual_review", attentionAt: at, orderId: order, lateAccepted: true })).toBe("late_acceptance_hold");
    expect(clearAttentionRefusal("payment_saga", { state: "reserve_pending", attentionAt: at, orderId: order })).toBe("holds_money_step");
    expect(clearAttentionRefusal("payment_saga", { state: "fulfilled", attentionAt: at, orderId: order })).toBeNull();
    expect(clearAttentionRefusal("notification", { state: "unknown", attentionAt: at, orderId: order })).toBe("holds_resend");
    expect(clearAttentionRefusal("notification", { state: "failed", attentionAt: at, orderId: order })).toBeNull();
    expect(clearAttentionRefusal("cancellation_request", { state: "refunded", attentionAt: at, orderId: order, closed: true })).toBe("closed");
    expect(clearAttentionRefusal("supplier_document", { state: "pending", attentionAt: at, orderId: order })).toBeNull();
  });

  it("accepts only the fixed reason and outcome codes and a short evidence reference", () => {
    const id = "01900000-0000-7000-8000-000000000001";
    expect(resolutionInputSchema.safeParse({ action: "clear_attention", target: "supplier_booking", targetId: id, reasonCode: "handled_offline", evidence: "CALL-42" }).success).toBe(true);
    expect(resolutionInputSchema.safeParse({ action: "clear_attention", target: "supplier_booking", targetId: id, reasonCode: "because", evidence: "CALL-42" }).success).toBe(false);
    expect(resolutionInputSchema.safeParse({ action: "clear_attention", target: "orders", targetId: id, reasonCode: "handled_offline", evidence: "CALL-42" }).success).toBe(false);
    expect(resolutionInputSchema.safeParse({ action: "clear_attention", target: "supplier_booking", targetId: id, reasonCode: "handled_offline", evidence: "x".repeat(121) }).success).toBe(false);
    expect(resolutionInputSchema.safeParse({ action: "close_exception", targetId: id, outcome: "declined", evidence: "CALL-42" }).success).toBe(true);
    expect(resolutionInputSchema.safeParse({ action: "close_exception", targetId: id, outcome: "refunded", evidence: "CALL-42" }).success).toBe(false);
    expect(resolutionInputSchema.safeParse({ action: "close_exception", targetId: id, outcome: "declined", evidence: "CALL-42", amount: 1 }).success).toBe(false);
    expect(resolutionInputSchema.safeParse({ action: "close_manual_request", targetId: id, outcome: "no_clear_answer", evidence: "CALL-42" }).success).toBe(true);
    expect(resolutionInputSchema.safeParse({ action: "close_manual_request", targetId: id, outcome: "refunded_at_provider", evidence: "CALL-42" }).success).toBe(false);
    for (const outcome of ["refunded_at_provider", "no_refund_due"]) expect(resolutionInputSchema.safeParse({ action: "close_refund_failed", targetId: id, outcome, evidence: "CALL-42" }).success).toBe(true);
    expect(resolutionInputSchema.safeParse({ action: "close_manual_request", targetId: id, outcome: "no_clear_answer", evidence: "" }).success).toBe(false);
  });
});
