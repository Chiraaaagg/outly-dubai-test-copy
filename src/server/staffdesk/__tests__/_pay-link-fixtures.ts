import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../../__tests__/security/_mercury-fixtures";
import { sha256Hex } from "../../lib/crypto";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import type { RefundSteps } from "@/lib/refund-steps";
import type { DeskLimits } from "../contracts";
import { deskOrder, SERVICE_DATE, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";

/**
 * Quotes, limits and link orders for the payment link suites (not a test file). The link
 * itself is always made by the service. Two adults at AED 100: AED 200 in all, unless a
 * test asks for another price. Synthetic people, prices and hotel ids only.
 */

export const LINK_TOTAL = 20_000n;
export const HOTEL = { hotelRef: "zz-hotel-77", hotelName: "zz Hidden Palms Hotel" };

export function switchLinks(on: boolean): void {
  process.env.STAFF_DESK_ENABLED = "true";
  process.env.STAFF_DESK_LINKS_ENABLED = String(on);
  resetEnvCache();
}

export const testLimits = (over: Partial<DeskLimits> = {}): DeskLimits => ({
  maxOrderSellAedMinor: 350_000,
  approvalFromTotalAedMinor: 250_000,
  maxNetPerBookingMinor: 300_000,
  maxNetPerStaffPerDayMinor: 90_000_000,
  minWalletAfterMinor: 0,
  maxItemsPerOrder: 1,
  maxDeskUncapturedHolds: 5,
  maxDeskRiskyPaymentsPer15Min: 5,
  staffReadsPerMinute: 6,
  pilotStaffIds: [],
  linkCurrencies: ["AED"],
  linkMaxHours: 24,
  ...over,
});

export interface QuoteSpec {
  draftHash: string;
  /** Price of one of the two adults, in whole dirhams. */
  adultAed?: number;
  serviceDate?: string;
  slotRef?: string;
  freeCancellationUntilUtc?: string | null;
  refundSteps?: RefundSteps;
}

/** A stored staff quote with one line, in the shape the price check writes. */
export async function linkQuote(staffId: string, fileId: string, product: DeskProduct, spec: QuoteSpec): Promise<{ quoteId: string; totalMinor: bigint }> {
  const prisma = await db();
  const quoteId = uuidv7();
  const adultAed = spec.adultAed ?? 100;
  const totalMinor = BigInt(adultAed) * 200n;
  const until = spec.freeCancellationUntilUtc === undefined ? "2030-01-14T06:00:00.000Z" : spec.freeCancellationUntilUtc;
  const line = {
    index: 0,
    productId: product.id,
    variantId: "std",
    mappingId: product.mappingId,
    approvedOfferHash: "zz-hash",
    supplierEnvironment: "test",
    supplierAccountId: "default",
    serviceDate: spec.serviceDate ?? SERVICE_DATE,
    slotRef: spec.slotRef ?? "4711@15:00",
    units: { adult: 2 },
    unitDefinitions: [
      { unitId: "adult", label: "Adult", per: "person", ageMin: null, ageMax: null, residency: "any", heightMinCm: null, heightMaxCm: null, seatConsuming: true, minQty: 0, maxQty: 9, price: { aed: adultAed, inr: adultAed * 25 }, supplierUnit: "adult" },
    ],
    pickup: HOTEL,
    chargedMinor: String(totalMinor),
    discountAllocMinor: "0",
    taxAllocMinor: "0",
    supplierNetAedMinor: "12345",
    supplierNetUsdMinor: null,
    margin: { policyVersion: 1, floorBps: 1_500, grossMarginBps: 3_000, costLines: [], fx: null },
    freeCancellationUntilUtc: until,
    nonRefundableAfterConfirm: until === null && !spec.refundSteps,
    ...(spec.refundSteps ? { refundSteps: spec.refundSteps } : {}),
  };
  await prisma.quote.create({
    data: {
      id: quoteId,
      fingerprint: sha256Hex(`zz-link:${quoteId}`),
      ownerKind: "staff",
      staffUserId: staffId,
      currency: "AED",
      totalMinor,
      lines: [line] as unknown as Prisma.InputJsonValue,
      request: { deskFileId: fileId, draftHash: spec.draftHash, lines: [], currency: "AED", couponCode: null },
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });
  return { quoteId, totalMinor };
}

export interface LinkOrderSpec {
  staff: DeskStaff;
  product: DeskProduct;
  fileId: string;
  linkId: string;
  quoteId: string;
  saga?: string;
  /** Approved cards have one. */
  paid?: boolean;
  authorizedAt?: Date;
}

/** The order a press on the link opened, as the commit writes it: order, item, payment, saga, authorisation. */
export async function linkOrder(run: string, o: LinkOrderSpec): Promise<{ orderId: string; paymentId: string }> {
  const prisma = await db();
  const orderId = await deskOrder(run, o.fileId, o.paid ? "paid" : "pending_payment");
  const product = await prisma.product.findUniqueOrThrow({ where: { id: o.product.id }, select: { tier: true, slug: true } });
  const itemId = uuidv7();
  const paymentId = uuidv7();
  await prisma.orderItem.create({
    data: {
      id: itemId,
      orderId,
      productId: o.product.id,
      mappingId: o.product.mappingId,
      titleSnapshot: "zz desk tour",
      tierSnapshot: product.tier,
      slugSnapshot: product.slug,
      kindSnapshot: "activity",
      confirmationSnapshot: "instant",
      fulfilmentModeSnapshot: "instant",
      freeCancellationHoursSnapshot: 24,
      durationMinutesSnapshot: 60,
      serviceDate: new Date(`${SERVICE_DATE}T00:00:00.000Z`),
      pax: { adult: 2 },
      unitInr: 0n,
      unitAed: 10_000n,
      totalInr: 0n,
      totalAed: LINK_TOTAL,
      netCostAed: 12_345n,
      fulfilmentOrigin: "staff_desk",
      chargedCurrency: "AED",
      chargedAmountMinor: LINK_TOTAL,
      discountAllocMinor: 0n,
      taxAllocMinor: 0n,
      quoteId: o.quoteId,
    },
  });
  await prisma.quote.update({ where: { id: o.quoteId }, data: { status: "used", usedByOrderId: orderId } });
  await prisma.payment.create({
    data: {
      id: paymentId,
      orderId,
      gateway: "fake_aed_card",
      source: "gateway_verified",
      rail: "aed_card",
      provider: "fake_aed_card",
      providerAccountId: "zz-acct",
      environment: "test",
      idempotencyKey: `pay:${orderId}:1`,
      gatewayPaymentId: o.paid ? `zz_pay_${randomBytes(6).toString("hex")}` : null,
      method: "card",
      amountMinor: LINK_TOTAL,
      currency: "AED",
      status: o.paid ? "authorized" : "created",
      authorizedAt: o.paid ? (o.authorizedAt ?? new Date()) : null,
      quoteId: o.quoteId,
    },
  });
  await prisma.paymentSaga.create({ data: { id: uuidv7(), orderId, orderItemId: itemId, paymentId, rail: "aed_card", state: o.saga ?? (o.paid ? "authorized" : "session_created") } });
  await prisma.staffBookingAuthorisation.create({
    data: {
      id: uuidv7(),
      orderId,
      orderItemId: itemId,
      quoteId: o.quoteId,
      quoteLineIndex: 0,
      environment: "test",
      mappingId: o.product.mappingId,
      approvedOfferHash: "zz-hash",
      expectedNetAedMinor: 12_345n,
      sellCurrency: "AED",
      sellMinor: LINK_TOTAL,
      listMinor: LINK_TOTAL,
      floorMinor: 1n,
      marginBps: 3_000,
      marginPolicyVersion: 1,
      basis: "gateway",
      paymentId,
      payLinkId: o.linkId,
      preparedBy: o.staff.id,
      authorisedBy: o.staff.id,
      sessionId: o.staff.sessionId,
      orderTotalMinor: LINK_TOTAL,
      orderTotalAedMinor: LINK_TOTAL,
      approvalFromMinor: 250_000n,
      intakeExpiresAt: new Date(Date.now() + 600_000),
      requestHash: "zz-request",
    },
  });
  return { orderId, paymentId };
}

export const tokenOf = (url: string) => url.slice(url.indexOf("#") + 1);
