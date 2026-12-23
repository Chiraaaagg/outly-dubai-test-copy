import { describe, expect, it, vi } from "vitest";
import type { SupplierBooking } from "@prisma/client";
import type { PaymentEvidence, StaffAuthorisation, StaffAuthorisationPort } from "../../suppliers/booking-port";
import { isSagaBookedOrigin } from "../../suppliers/booking-port";

/**
 * Whose rules a stored `commit_basis` brings (doc 31 §2.2), as pure rules:
 * `paymentEvidence`, the one gate in front of every confirm, and which items
 * belong to a payment saga. The same rules on Postgres are in
 * staff-booking-engine.db.test.ts. The database module is replaced;
 * synthetic ids and amounts only.
 */

vi.mock("../../lib/db", () => ({ prisma: {}, TX_OPTIONS: {} }));

const { reserveBackedBy, supplierBookingService: svc } = await import("../supplier-booking.service");

const evidence = (paymentId = "pay-1"): PaymentEvidence => ({
  orderItemId: "item-1",
  paymentId,
  provider: "fake",
  providerPaymentId: "fp_1",
  currency: "AED",
  capturedMinor: 10_000n,
  verifiedAt: new Date("2030-01-10T08:00:00Z"),
});

const authorisation = (over: Partial<StaffAuthorisation> = {}): StaffAuthorisation => ({
  id: "auth-1",
  orderId: "order-1",
  orderItemId: "item-1",
  basis: "gateway",
  paymentId: "pay-1",
  expectedNetAedMinor: 8_000n,
  intakeExpiresAt: new Date("2030-01-10T09:00:00Z"),
  consumedAt: new Date("2030-01-10T08:00:00Z"),
  consumedBySupplierBookingId: "sb-1",
  ...over,
});

function staffPort(auth: StaffAuthorisation | null, paid: PaymentEvidence | null) {
  return {
    validFor: vi.fn(async () => auth),
    gatewayEvidenceFor: vi.fn(async () => paid),
    receiptEvidenceFor: vi.fn(async () => null),
  } satisfies StaffAuthorisationPort;
}

const booking = (commitBasis: string | null) => ({ id: "sb-1", orderId: "order-1", orderItemId: "item-1", commitBasis }) as SupplierBooking;

describe("paymentEvidence by commit basis", () => {
  it.each([null, "gateway_evidence"])("basis %s asks the public port only", async (basis) => {
    const payments = { capturedFor: vi.fn(async () => evidence()) };
    const staff = staffPort(authorisation(), evidence());
    expect(await svc.paymentEvidence(booking(basis), { payments, staff })).toEqual(evidence());
    expect(staff.validFor).not.toHaveBeenCalled();
    expect(staff.gatewayEvidenceFor).not.toHaveBeenCalled();
  });

  it("staff_gateway needs the authorisation this booking consumed and the capture it names, never the public port", async () => {
    const payments = { capturedFor: vi.fn(async () => evidence()) };
    const staff = staffPort(authorisation(), evidence());
    expect(await svc.paymentEvidence(booking("staff_gateway"), { payments, staff })).toEqual(evidence());
    expect(staff.validFor).toHaveBeenCalledWith("item-1", "sb-1");
    expect(payments.capturedFor).not.toHaveBeenCalled();

    expect(await svc.paymentEvidence(booking("staff_gateway"), { payments, staff: staffPort(null, evidence()) })).toBeNull();
    expect(await svc.paymentEvidence(booking("staff_gateway"), { payments, staff: staffPort(authorisation(), null) })).toBeNull();
    expect(await svc.paymentEvidence(booking("staff_gateway"), { payments, staff: staffPort(authorisation(), evidence("pay-other")) })).toBeNull();
    expect(await svc.paymentEvidence(booking("staff_gateway"), { payments, staff: staffPort(authorisation({ basis: "cash", paymentId: null }), evidence()) })).toBeNull();
    // An engine started without the staff port sends nothing.
    expect(await svc.paymentEvidence(booking("staff_gateway"), { payments })).toBeNull();
  });

  it.each(["staff_manual", "staff_credit", "unknown"])("basis %s has no evidence yet", async (basis) => {
    const payments = { capturedFor: vi.fn(async () => evidence()) };
    expect(await svc.paymentEvidence(booking(basis), { payments, staff: staffPort(authorisation(), evidence()) })).toBeNull();
    expect(payments.capturedFor).not.toHaveBeenCalled();
  });
});

describe("which origins a payment saga books", () => {
  it("instant_checkout and staff_desk, nothing else", () => {
    expect(["instant_checkout", "staff_desk", "assisted_conversion", ""].map(isSagaBookedOrigin)).toEqual([true, true, false, false]);
  });

  it("a further staff_desk item of the order is backed by the order's payment, an assisted one is not", () => {
    const at = new Date("2030-01-06T08:00:00Z");
    const saga = (origin: string) =>
      ({
        orderId: "order-1",
        orderItemId: "item-1",
        state: "reserve_pending",
        attentionRequiredAt: null,
        order: { items: [{ id: "item-1", fulfilmentOrigin: origin }, { id: "item-2", fulfilmentOrigin: origin }] },
        payment: {
          orderId: "order-1",
          amountMinor: 10_000n,
          source: "gateway_verified",
          gateway: "fake-aed-card",
          provider: "fake-aed-card",
          gatewayPaymentId: "fp_1",
          status: "captured",
          capturedAt: at,
          capturedMinor: 10_000n,
          refundedMinor: 0n,
          authorizedAt: at,
          authorizationExpiresAt: null,
          threeDs: "passed",
          risk: "normal",
          refunds: [],
        },
      }) as unknown as Parameters<typeof reserveBackedBy>[1][number];
    const second = { orderId: "order-1", orderItemId: "item-2" };
    expect(reserveBackedBy(second, [saga("staff_desk")], at)).toBe(true);
    expect(reserveBackedBy(second, [saga("instant_checkout")], at)).toBe(true);
    expect(reserveBackedBy(second, [saga("assisted_conversion")], at)).toBe(false);
  });
});
