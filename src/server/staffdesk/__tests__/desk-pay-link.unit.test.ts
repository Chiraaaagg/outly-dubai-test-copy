import { describe, expect, it } from "vitest";
import { PAY_STATE_TEXT } from "@/components/pay/pay-state";
import { manualLockSnapshot } from "@/server/services/manual-cancellation";
import { cancelRefusedOf, paidStateOf } from "../desk-pay-link.service";

type Order = Parameters<typeof paidStateOf>[0];
/** `confirmed`: whether the booking has an event into `confirmed`, as the order is read. */
const order = (saga: string, bookings: { state: string; confirmed?: boolean; request?: boolean; percent?: number }[]) =>
  ({
    status: "paid",
    paymentSaga: { state: saga, payment: { gatewayPaymentId: "zz", authorizedAt: new Date(), capturedMinor: 62_500n, refundedMinor: 0n, refunds: [{ status: "pending" }] } },
    items: bookings.map((b) => ({ cancellationRequests: b.request ? [{ eligibility: b.percent ? manualLockSnapshot(b.percent, null) : {} }] : [], supplierBookings: [{ state: b.state, confirmedAt: new Date(), events: b.confirmed ? [{ id: "zz" }] : [] }] })),
  }) as unknown as Order;

describe("an open cancellation on the payment page (doc 32)", () => {
  it("is in progress until the operator answers, with or without a ticket", () => {
    for (const state of ["confirmed", "cancelling", "cancel_unverified", "outcome_unknown"]) expect(paidStateOf(order("fulfilled", [{ state, confirmed: true, request: true }]), true), state).toBe("cancelling");
    expect(paidStateOf(order("fulfilled", [{ state: "cancelling", confirmed: true }]), false)).toBe("cancelling");
  });

  it("says that it is being checked once TravelDesk may have made it, and only then", () => {
    const by = (percent: number) => paidStateOf(order("fulfilled", [{ state: "confirmed", confirmed: true, request: true, percent }]), false);
    expect(by(100)).toBe("cancel_checking");
    expect(by(75)).toBe("cancelling");
  });

  it("a hold that could not be given back is not booked", () => {
    for (const saga of ["confirm_pending", "fulfilled"]) {
      const hold = order(saga, [{ state: "cancel_refused" }]);
      expect(paidStateOf(hold, true), saga).not.toMatch(/^(booked|ticket_ready)$/);
      expect(cancelRefusedOf(hold), saga).toBe(false);
    }
  });

  it("reads as booked again once it is refused", () => {
    expect(paidStateOf(order("fulfilled", [{ state: "confirmed", confirmed: true }]), true)).toBe("ticket_ready");
    expect(paidStateOf(order("fulfilled", [{ state: "cancel_refused", confirmed: true }]), false)).toBe("booked");
    expect(paidStateOf(order("fulfilled", [{ state: "cancel_refused", confirmed: true }]), true)).toBe("ticket_ready");
    expect(cancelRefusedOf(order("fulfilled", [{ state: "cancel_refused", confirmed: true }]))).toBe(true);
    expect(cancelRefusedOf(order("fulfilled", [{ state: "confirmed", confirmed: true }]))).toBe(false);
  });
});

describe("a cancelled booking on the payment page (doc 32)", () => {
  it("that only waited for an external supplier was never confirmed, although `confirmedAt` is set", () => {
    for (const saga of ["confirm_pending", "refund_pending", "refunded"]) {
      const state = paidStateOf(order(saga, [{ state: "cancelled" }]), false);
      expect(state, saga).toBe("not_booked_refunded");
      expect(PAY_STATE_TEXT[state as "not_booked_refunded"].title).toBe("We couldn't confirm your booking");
    }
  });

  it("that TravelDesk cancelled without a request of ours: no refund is promised, and it is not being booked", () => {
    const o = order("fulfilled", [{ state: "cancelled", confirmed: true }]);
    o.paymentSaga!.payment!.refunds = [];
    expect(paidStateOf(o, false)).toBe("cancelled");
    expect(PAY_STATE_TEXT.cancelled.body).not.toMatch(/started/);
  });

  it("that was confirmed first is cancelled, with no word of a full refund", () => {
    for (const saga of ["fulfilled", "refund_pending", "refunded"]) expect(paidStateOf(order(saga, [{ state: "cancelled", confirmed: true }]), false), saga).toBe("cancelled_refunding");
    expect(paidStateOf(order("fulfilled", [{ state: "cancelled" }, { state: "cancelled", confirmed: true }]), false)).toBe("cancelled_refunding");
    expect(paidStateOf(order("refunded", [{ state: "rejected" }]), false)).toBe("not_booked_refunded");
  });
});
