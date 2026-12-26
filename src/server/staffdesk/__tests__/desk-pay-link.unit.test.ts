import { describe, expect, it } from "vitest";
import { PAY_STATE_TEXT } from "@/components/pay/pay-state";
import { manualLockSnapshot, returnedSnapshot } from "@/server/services/manual-cancellation";
import { cancelRefusedOf, paidStateOf } from "../desk-pay-link.service";

type Order = Parameters<typeof paidStateOf>[0];
/** `confirmed`: whether the booking has an event into `confirmed`, as the order is read. */
const order = (saga: string, bookings: { state: string; confirmed?: boolean; request?: boolean; percent?: number }[]) =>
  ({
    status: "paid",
    paymentSaga: { state: saga, payment: { gatewayPaymentId: "zz", authorizedAt: new Date(), capturedMinor: 62_500n, refundedMinor: 0n, refunds: [{ status: "pending" }] } },
    items: bookings.map((b) => ({ cancellationRequests: b.request ? [{ status: "requested", eligibility: b.percent ? manualLockSnapshot(b.percent, null) : {} }] : [], supplierBookings: [{ state: b.state, confirmedAt: new Date(), events: b.confirmed ? [{ id: "zz" }] : [] }] })),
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

  it("by hand, while nobody knows what TravelDesk returns: cancelled, and no refund is promised", () => {
    for (const percent of [100, 75]) {
      const o = order("fulfilled", [{ state: "cancelled", confirmed: true, request: true, percent }]);
      o.paymentSaga!.payment!.refunds = [];
      expect(paidStateOf(o, true), String(percent)).toBe("cancelled");
    }
    // An ordinary one gets its full refund by itself, in a moment.
    const api = order("fulfilled", [{ state: "cancelled", confirmed: true, request: true }]);
    api.paymentSaga!.payment!.refunds = [];
    expect(paidStateOf(api, true)).toBe("cancelling");
  });

  it("by hand, once a share above 0 is recorded: the client gets back what the operator returns", () => {
    const recorded = (...percents: (number | null)[]) => {
      const o = order("fulfilled", percents.map(() => ({ state: "cancelled", confirmed: true, request: true, percent: 75 })));
      percents.forEach((p, i) => p !== null && Object.assign(o.items[i].cancellationRequests[0].eligibility as object, returnedSnapshot(p, "staff-1", new Date())));
      o.paymentSaga!.payment!.refunds = [];
      return o;
    };
    expect(paidStateOf(recorded(40), true)).toBe("cancelled_returning");
    expect(PAY_STATE_TEXT.cancelled_returning.body).toMatch(/^You get back what the operator returns to us\./);
    expect(PAY_STATE_TEXT.cancelled_returning.body).not.toMatch(/checking|TravelDesk|full|[\u2013\u2014]/);
    // Not while one of the order's shares is unknown.
    expect(paidStateOf(recorded(40, null), true)).toBe("cancelled");
    expect(paidStateOf(recorded(0), true)).toBe("cancelled");
    // Once the refund is open its own words take over.
    const open = recorded(40);
    open.paymentSaga!.payment!.refunds = [{ status: "pending" }] as never;
    expect(paidStateOf(open, true)).not.toBe("cancelled_returning");
  });

  it("with nothing returned: there is no refund, and it says so; a refund made by hand since then wins", () => {
    const o = order("fulfilled", [{ state: "cancelled", confirmed: true }]);
    o.items[0].cancellationRequests = [{ status: "refused", eligibility: { ...manualLockSnapshot(75, null), ...returnedSnapshot(0, "staff-1", new Date()) } }];
    expect(paidStateOf(o, true)).toBe("cancelled_refunding");
    o.paymentSaga!.payment!.refunds = [];
    expect(paidStateOf(o, true)).toBe("cancelled_no_refund");
    expect(PAY_STATE_TEXT.cancelled_no_refund.body).toMatch(/no refund is due for this booking/);
    // Not while another activity of the order stands.
    const two = order("fulfilled", [{ state: "confirmed", confirmed: true }, { state: "cancelled", confirmed: true }]);
    two.items[1].cancellationRequests = o.items[0].cancellationRequests;
    two.paymentSaga!.payment!.refunds = [];
    expect(paidStateOf(two, true)).toBe("ticket_ready");
  });

  it("no text about an open cancellation promises a refund", () => {
    for (const s of ["cancelling", "cancel_checking"] as const) expect(PAY_STATE_TEXT[s].body, s).toMatch(/If a refund is due/);
  });

  it("that was confirmed first is cancelled, with no word of a full refund", () => {
    for (const saga of ["fulfilled", "refund_pending", "refunded"]) expect(paidStateOf(order(saga, [{ state: "cancelled", confirmed: true }]), false), saga).toBe("cancelled_refunding");
    expect(paidStateOf(order("fulfilled", [{ state: "cancelled" }, { state: "cancelled", confirmed: true }]), false)).toBe("cancelled_refunding");
    expect(paidStateOf(order("refunded", [{ state: "rejected" }]), false)).toBe("not_booked_refunded");
  });
});
