import { describe, expect, it } from "vitest";
import { refundMinorOf } from "../desk-status.service";

type Order = Parameters<typeof refundMinorOf>[0];
const order = (refundedMinor: bigint, refunds: [string, bigint][]) =>
  ({ paymentSaga: { payment: { capturedMinor: 62_500n, refundedMinor, refunds: refunds.map(([status, amountMinor]) => ({ status, amountMinor })) } } }) as unknown as Order;

describe("the refund on the Desk screen (doc 32)", () => {
  it("is what goes back, not what was paid", () => {
    expect(refundMinorOf(order(0n, [["pending", 46_875n]]))).toBe(46_875);
    expect(refundMinorOf(order(46_875n, [["succeeded", 46_875n]]))).toBe(46_875);
    expect(refundMinorOf(order(0n, [["failed", 46_875n], ["pending", 31_250n]]))).toBe(31_250);
    // Made at the provider, without a row of ours.
    expect(refundMinorOf(order(62_500n, []))).toBe(62_500);
  });

  it("is null while it is not known", () => {
    for (const o of [null, { paymentSaga: null } as unknown as Order, order(0n, []), order(0n, [["failed", 46_875n]])]) expect(refundMinorOf(o)).toBeNull();
  });
});
