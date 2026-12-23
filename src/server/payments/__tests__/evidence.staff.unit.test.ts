import { describe, expect, it, vi } from "vitest";
import { evidenceFrom, paymentEvidenceFrom, staffGatewayEvidenceFor } from "../evidence";

/**
 * Evidence of a Desk sale (doc 31 §2.2, §2.18 "Evidence" and origin guard).
 * The public port never answers for a `staff_desk` item; the staff entry
 * applies the same rules to `staff_desk` items and to nothing else. The
 * database module is replaced; synthetic ids and amounts only.
 */

vi.mock("../../lib/db", () => ({ prisma: { orderItem: { findUnique: vi.fn(async () => null) } } }));

type Row = Parameters<typeof evidenceFrom>[0];
type SagaRow = Row["paymentSagas"][number];
type PaymentRow = NonNullable<SagaRow["payment"]>;
type Item = Row["order"]["items"][number];

function payment(over: Partial<PaymentRow> = {}): PaymentRow {
  return {
    id: "pay-1",
    orderId: "order-1",
    gateway: "fake-aed-card",
    provider: "fake-aed-card",
    gatewayPaymentId: "fp_1",
    source: "gateway_verified",
    status: "captured",
    currency: "AED",
    amountMinor: 10_000n,
    capturedMinor: 10_000n,
    refundedMinor: 0n,
    capturedAt: new Date("2030-01-10T08:00:00Z"),
    refunds: [],
    ...over,
  };
}

function item(id: string, origin: string, minor = 10_000n): Item {
  return { id, fulfilmentOrigin: origin, chargedCurrency: "AED", chargedAmountMinor: minor, discountAllocMinor: 0n, taxAllocMinor: 0n };
}

function saga(pay: Partial<PaymentRow> = {}, over: Partial<SagaRow> = {}): SagaRow {
  return { id: "saga-1", orderId: "order-1", orderItemId: "item-1", state: "confirm_pending", attentionRequiredAt: null, payment: payment(pay), ...over };
}

function row(items: Item[], pay: Partial<PaymentRow> = {}): Row {
  return {
    ...items[0],
    order: { id: "order-1", currency: "AED", totalInr: 0n, totalAed: 10_000n, items, paymentSaga: items.length > 1 ? saga(pay) : null },
    paymentSagas: [saga(pay)],
  };
}

const db = (r: Row | null) => ({ orderItem: { findUnique: vi.fn(async () => r) } }) as never;

describe("a staff_desk item and the two evidence entries", () => {
  it("capturedFor is null for a paid staff_desk item; the staff entry answers with the same capture", async () => {
    const r = row([item("item-1", "staff_desk")]);
    expect(evidenceFrom(r)).toBeNull();
    expect(await paymentEvidenceFrom(db(r)).capturedFor("item-1")).toBeNull();
    expect(await staffGatewayEvidenceFor(db(r), "item-1")).toMatchObject({ orderItemId: "item-1", paymentId: "pay-1", currency: "AED", capturedMinor: 10_000n });
  });

  it.each(["instant_checkout", "assisted_conversion"])("the staff entry is null for a paid %s item", async (origin) => {
    expect(await staffGatewayEvidenceFor(db(row([item("item-1", origin)])), "item-1")).toBeNull();
  });

  it("the staff entry needs the same verified capture: a manual row, a hold, a short capture or a refund is no evidence", async () => {
    const staff = (pay: Partial<PaymentRow>) => staffGatewayEvidenceFor(db(row([item("item-1", "staff_desk")], pay)), "item-1");
    expect(await staff({ source: "manual" })).toBeNull();
    expect(await staff({ gateway: "manual" })).toBeNull();
    expect(await staff({ status: "authorized", capturedMinor: 0n, capturedAt: null })).toBeNull();
    expect(await staff({ capturedMinor: 9_999n })).toBeNull();
    expect(await staff({ refundedMinor: 1n })).toBeNull();
    expect(await staffGatewayEvidenceFor(db(null), "item-1")).toBeNull();
  });

  it("several items count only when every one was sold the same way", async () => {
    const both = (a: string, b: string) => row([item("item-1", a, 6_000n), item("item-2", b, 4_000n)]);
    expect(await staffGatewayEvidenceFor(db(both("staff_desk", "staff_desk")), "item-1")).toMatchObject({ capturedMinor: 6_000n });
    expect(evidenceFrom(both("staff_desk", "staff_desk"))).toBeNull();
    // A mixed order is evidence for neither entry.
    expect(await staffGatewayEvidenceFor(db(both("staff_desk", "instant_checkout")), "item-1")).toBeNull();
    expect(evidenceFrom(both("instant_checkout", "staff_desk"))).toBeNull();
    expect(evidenceFrom(both("instant_checkout", "instant_checkout"))).toMatchObject({ capturedMinor: 6_000n });
  });
});
