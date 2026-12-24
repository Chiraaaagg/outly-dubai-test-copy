import { describe, expect, it } from "vitest";
import { PAY_STATE_TEXT } from "@/components/pay/pay-state";
import { paidStateOf } from "../desk-pay-link.service";

type Order = Parameters<typeof paidStateOf>[0];
/** `confirmed`: whether the booking has an event into `confirmed`, as the order is read. */
const order = (saga: string, bookings: { state: string; confirmed?: boolean; request?: boolean }[]) =>
  ({
    status: "paid",
    paymentSaga: { state: saga, payment: { gatewayPaymentId: "zz", authorizedAt: new Date(), capturedMinor: 62_500n, refundedMinor: 0n, refunds: [{ status: "pending" }] } },
    items: bookings.map((b) => ({ cancellationRequests: b.request ? [{ id: "zz" }] : [], supplierBookings: [{ state: b.state, confirmedAt: new Date(), events: b.confirmed ? [{ id: "zz" }] : [] }] })),
  }) as unknown as Order;

describe("an open cancellation on the payment page (doc 32)", () => {
  it("is in progress until the operator answers, with or without a ticket", () => {
    for (const state of ["confirmed", "cancelling", "cancel_unverified", "outcome_unknown"]) expect(paidStateOf(order("fulfilled", [{ state, confirmed: true, request: true }]), true), state).toBe("cancelling");
    expect(paidStateOf(order("fulfilled", [{ state: "cancelling", confirmed: true }]), false)).toBe("cancelling");
  });

  it("reads as booked again once it is refused", () => {
    expect(paidStateOf(order("fulfilled", [{ state: "confirmed", confirmed: true }]), true)).toBe("ticket_ready");
    expect(paidStateOf(order("fulfilled", [{ state: "cancel_refused", confirmed: true }]), false)).toBe("booked");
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

  it("that was confirmed first is cancelled, with no word of a full refund", () => {
    for (const saga of ["fulfilled", "refund_pending", "refunded"]) expect(paidStateOf(order(saga, [{ state: "cancelled", confirmed: true }]), false), saga).toBe("cancelled_refunding");
    expect(paidStateOf(order("fulfilled", [{ state: "cancelled" }, { state: "cancelled", confirmed: true }]), false)).toBe("cancelled_refunding");
    expect(paidStateOf(order("refunded", [{ state: "rejected" }]), false)).toBe("not_booked_refunded");
  });
});
