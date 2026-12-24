import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork, publishedProduct } from "../../__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { FakeStripe, testConfig } from "../../payments/__tests__/_stripe-fake";
import { EXPOSURE_LIMITS_SETTING_KEY } from "../../payments/exposure-limits";
import { configurePaymentGateways } from "../../payments/registry";
import { StripeGateway } from "../../payments/stripe/stripe-gateway";
import { ADULT, instantDoc } from "../../services/__tests__/_b2-fakes";
import { MARGIN_COST_INPUTS_SETTING_KEY } from "../../services/margin.service";
import type { StaffSupplierQuoteResult } from "../../services/supplier-quote.service";
import { storedOffer, storedTour } from "../../suppliers/__tests__/fixtures/traveldesk-terms";
import { offerTermsHash } from "../../suppliers/traveldesk/traveldesk.offer-terms";
import { STAFF_DESK_LIMITS_KEY } from "../contracts";
import { clientName, deskStaff, draftOf, retire, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";
import { switchLinks, testLimits, tokenOf } from "./_pay-link-fixtures";

/**
 * Changing the way to pay on one booking (doc 31 §2.18, §2.8, §2.26): a payment link after a
 * cancelled QR payment, and a QR payment after a cancelled link. From the approval limit up the
 * first approval is spent either way, so the second way needs a new one.
 *
 * The set-up is that of desk-pay-link-commit.db.test.ts: only the supplier read and the payment
 * company (`FakeStripe` behind the real `StripeGateway`) are stand-ins. The cancel runs the
 * production payment saga. No request leaves the process. Synthetic people, offers and amounts.
 */

const h = vi.hoisted(() => ({ supplier: vi.fn() }));
vi.mock("../../services/supplier-quote.service", async (original) => ({
  ...(await original<typeof import("../../services/supplier-quote.service")>()),
  staffSupplierQuote: h.supplier,
}));

const run = runId();
const saved = { ...process.env };
/** The one offer class that is on in the test environment without evidence (migration 20261122120000). */
const CLASS_KEY = "live.fixed_slot_single.self.internal.per_person";
const ADULT_NET = 75_000n;
const NET = 2n * ADULT_NET;
const settingsBefore = new Map<string, Prisma.JsonValue | undefined>();
const fileIds: string[] = [];
const products: DeskProduct[] = [];

let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("../desk-file.service").deskFileService;
let quotes: typeof import("../desk-quote.service").deskQuoteService;
let approvals: typeof import("../desk-approval.service").deskApprovalService;
let links: typeof import("../desk-pay-link.service").deskPayLinkService;
let checkout: typeof import("../desk-checkout.service").deskCheckoutService;
let client: FakeStripe;
let agent: DeskStaff;
let manager: DeskStaff;
/** Two adults at AED 1,249: AED 2,498, under the approval limit. */
let below: DeskProduct;
/** Two adults at AED 1,250: AED 2,500, exactly the approval limit. */
let atLimit: DeskProduct;
let supplierId: string;
let adapterBefore: string | null = null;
let n = 10;

const key = () => `zz-${uuidv7()}`;

async function setSetting(settingKey: string, value: unknown): Promise<void> {
  if (!settingsBefore.has(settingKey)) settingsBefore.set(settingKey, (await prisma.setting.findUnique({ where: { key: settingKey } }))?.value);
  const json = value as Prisma.InputJsonValue;
  await prisma.setting.upsert({ where: { key: settingKey }, create: { key: settingKey, value: json }, update: { value: json } });
}

/** A published product with one adults-only option, linked to a stored supplier offer whose terms were approved. */
async function sellable(label: string, adultAed: number): Promise<DeskProduct> {
  const id = uuidv7();
  const slug = `zz-desk-${run}-${label}`;
  const title = `zz desk ${label} ${run}`;
  const { categorySlug } = await prisma.product.findUniqueOrThrow({ where: { id: (await publishedProduct()).id }, select: { categorySlug: true } });
  const price = { aed: adultAed, inr: adultAed * 25 };
  const doc = instantDoc({
    id,
    slug,
    title,
    categorySlug,
    relatedSlugs: [],
    timeSlots: ["21:00"],
    price: { adult: price },
    variants: [{ id: "std", name: "Standard", blurb: "Synthetic", delta: { inr: 0, aed: 0 }, highlights: [], isPrivate: false, units: [{ ...ADULT, price }] }],
  });
  await prisma.product.create({
    data: { id, slug, title, tier: doc.tier, status: "published", categorySlug, confirmation: "instant", durationMinutes: doc.durationMinutes, content: doc as unknown as Prisma.InputJsonValue },
  });

  const tourId = 985_000_000 + Math.floor(Math.random() * 10_000_000);
  const offerId = tourId + 1;
  const tour = storedTour({ tourId });
  const offer = storedOffer({
    offerId,
    tourId,
    childrenAllowed: false,
    infantsAllowed: false,
    pricingPeriods: [{ periodId: 1, dateStart: "2026-01-01", dateEnd: null, price: { currency: "AED", perAdultMinor: String(ADULT_NET), perChildMinor: "0", perTripMinor: "0" } }],
  });
  const item = { supplierId, environment: "test" as const, name: title, payloadHash: "x", lastSeenAt: new Date() };
  await prisma.supplierCatalogueItem.create({ data: { ...item, id: uuidv7(), kind: "tour", externalId: String(tourId), payload: tour as never } });
  await prisma.supplierCatalogueItem.create({ data: { ...item, id: uuidv7(), kind: "offer", externalId: String(offerId), parentExternalId: String(tourId), bookingKind: "live_book", payload: offer as never } });
  const mappingId = uuidv7();
  await prisma.productSupplierMapping.create({
    data: {
      id: mappingId,
      productId: id,
      supplierId,
      variantCode: "std",
      externalRef: { tourId, offerId, bookingKind: "live_book", isExternal: false },
      supplierProductId: String(tourId),
      supplierOfferId: String(offerId),
      bookingKind: "live_book",
      environment: "test",
      syncStatus: "ok",
      approvedOfferHash: offerTermsHash(offer, tour)!,
    },
  });
  const product = { id, mappingId };
  products.push(product);
  return product;
}

/** A new booking, priced by the real price check. */
async function priced(product: DeskProduct): Promise<{ fileId: string; quoteId: string }> {
  const { fileId } = await files.create(agent.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), idempotencyKey: key() });
  fileIds.push(fileId);
  await files.updateDraft(agent.actor, fileId, draftOf(product, { slotRef: "21:00" }));
  const { quoteId } = await quotes.price(agent.actor, fileId);
  return { fileId, quoteId };
}

/** A manager's yes to the booking as it is priced now, asked for by the agent. */
async function approved(fileId: string, quoteId: string): Promise<string> {
  await approvals.request(agent.actor, fileId, quoteId);
  return (await approvals.approve(manager.actor, fileId, quoteId)).approvalId;
}

const showQr = (fileId: string, quoteId: string) => checkout.start(agent.actor, { fileId, quoteId });
const send = (fileId: string, quoteId: string) => links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() });
const press = (url: string) => links.openPayment(tokenOf(url), { ipHash: "zz-ip", userAgent: "vitest" });

/** The spent approval is not enough. Which of the two words staff read depends on how it was spent. */
const NO_APPROVAL = { code: expect.stringMatching(/^(needs_approval|approval_ended)$/) };

const ordersOf = (fileId: string) =>
  prisma.order.findMany({ where: { sourceInquiryId: fileId }, orderBy: { placedAt: "asc" }, include: { payments: true, staffAuthorisations: true } });
/** The orders whose payment page the payment company would still take money on. */
const openPages = (orderIds: string[]) =>
  [...client.sessions.values()].filter((s) => s.status === "open" && orderIds.includes(s.client_reference_id as string)).map((s) => s.client_reference_id);
const approvalOf = (id: string) => prisma.deskSaleApproval.findUniqueOrThrow({ where: { id }, select: { usedOrderId: true, usedPayLinkId: true } });

describe.skipIf(!dbEnabled)("changing the way to pay on one booking", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    // The mappings below are for the supplier's test environment; without a key no real supplier can be asked.
    process.env.TRAVELDESK_ENV = "test";
    process.env.SUPPLIER_ADAPTER_TRAVELDESK = "mock";
    process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3000";
    switchLinks(true);
    prisma = await db();
    files = (await import("../desk-file.service")).deskFileService;
    quotes = (await import("../desk-quote.service")).deskQuoteService;
    approvals = (await import("../desk-approval.service")).deskApprovalService;
    links = (await import("../desk-pay-link.service")).deskPayLinkService;
    checkout = (await import("../desk-checkout.service")).deskCheckoutService;
    const { reconcileKey } = await import("../../services/supplier-booking.service");

    const flag = await prisma.supplierCapabilityFlag.findUnique({ where: { adapter_environment_classKey: { adapter: "traveldesk", environment: "test", classKey: CLASS_KEY } } });
    if (!flag?.enabled || flag.requiresOfferEvidence) throw new Error("the seeded test-environment flag for the fixed-start key is not as migration 20261122120000 wrote it");

    agent = await deskStaff(run, "switch-agent", ["desk_agent"]);
    manager = await deskStaff(run, "switch-manager", ["desk_approver"]);

    // Readiness reads the supplier with this code only. An earlier suite may have left the row on another adapter.
    const supplier = await prisma.supplier.findUnique({ where: { code: "traveldesk" }, select: { id: true, adapter: true } });
    supplierId = supplier?.id ?? uuidv7();
    if (!supplier) await prisma.supplier.create({ data: { id: supplierId, code: "traveldesk", name: "TravelDesk", source: "api", adapter: "traveldesk" } });
    else if (supplier.adapter !== "traveldesk") {
      adapterBefore = supplier.adapter;
      await prisma.supplier.update({ where: { id: supplierId }, data: { adapter: "traveldesk" } });
    }

    // Written before the first read: some of these are cached for a minute.
    await setSetting(STAFF_DESK_LIMITS_KEY, testLimits({ pilotStaffIds: [agent.id], maxDeskUncapturedHolds: 100, maxDeskRiskyPaymentsPer15Min: 100 }));
    await setSetting(MARGIN_COST_INPUTS_SETTING_KEY, { version: 1, source: "zz synthetic", recordedAt: "2026-01-01T00:00:00.000Z", lines: [] });
    await setSetting(reconcileKey("traveldesk", "test"), { lastFunds: { minor: "100000000", at: new Date().toISOString() } });
    // Wide on purpose: other suites leave remedies behind.
    await setSetting(EXPOSURE_LIMITS_SETTING_KEY, { maxInstantOrderAedMinor: 50_000, outlyFundedCapMinor: { INR: 0, AED: 1_000_000_000 } });

    // Loaded before the stand-in is set: the first cancel loads it, and it would put the real set-up (none) back.
    await import("../../wiring");
    client = new FakeStripe();
    configurePaymentGateways(() => ({ gateways: [new StripeGateway({ config: testConfig({ rails: ["aed_card"] }), client })], production: false }));

    below = await sellable("below", 1_249);
    atLimit = await sellable("limit", 1_250);
  });
  beforeEach(() => {
    h.supplier.mockReset();
    h.supplier.mockImplementation(
      async (): Promise<StaffSupplierQuoteResult> => ({
        ok: true,
        slotRef: "11@21:00",
        netAedMinor: NET,
        netUsdMinor: 40_800n,
        checkedAt: new Date().toISOString(),
        capacity: "limited",
        seatsLeft: 12,
        cutoffUtc: "2030-01-14T17:00:00.000Z",
        issuesTicketsAtConfirm: "unknown",
        supplierFreeCancellationUntilUtc: null,
        ticketValidUntil: null,
      }),
    );
  });
  afterAll(async () => {
    if (prisma) {
      // Payments left open here must not look open to another suite's payment job.
      await prisma.paymentSaga.updateMany({ where: { order: { sourceInquiryId: { in: fileIds } }, state: "session_created" }, data: { state: "failed" } });
      await prisma.order.updateMany({ where: { sourceInquiryId: { in: fileIds }, status: "pending_payment" }, data: { status: "payment_failed" } });
      // Orders and authorisations name the products and mappings, so these are switched off, not deleted.
      const mappingIds = products.map((p) => p.mappingId);
      const refs = await prisma.productSupplierMapping.findMany({ where: { id: { in: mappingIds } }, select: { supplierProductId: true, supplierOfferId: true } });
      await prisma.productSupplierMapping.updateMany({ where: { id: { in: mappingIds } }, data: { isActive: false } });
      await prisma.product.updateMany({ where: { id: { in: products.map((p) => p.id) } }, data: { status: "draft" } });
      const externalIds = refs.flatMap((r) => [r.supplierProductId, r.supplierOfferId]).filter((id): id is string => id !== null);
      if (externalIds.length) await prisma.supplierCatalogueItem.deleteMany({ where: { supplierId, environment: "test", externalId: { in: externalIds } } });
      if (adapterBefore) await prisma.supplier.update({ where: { id: supplierId }, data: { adapter: adapterBefore } });
      for (const [settingKey, value] of settingsBefore) {
        if (value === undefined || value === null) await prisma.setting.deleteMany({ where: { key: settingKey } });
        else await prisma.setting.update({ where: { key: settingKey }, data: { value: value as Prisma.InputJsonValue } });
      }
      await retire(run);
    }
    configurePaymentGateways(null);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  it("under the limit: a link after a cancelled QR payment, on a fresh check, and the client can pay on it", async () => {
    const { fileId, quoteId } = await priced(below);
    const first = await showQr(fileId, quoteId);
    // While the QR payment can still take money there is no second way to pay, on a new check either.
    await expect(send(fileId, (await quotes.price(agent.actor, fileId)).quoteId)).rejects.toMatchObject({ code: "payment_open" });
    expect(await checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "cancelled" });

    const { quoteId: fresh } = await quotes.price(agent.actor, fileId);
    const { linkId, url } = await send(fileId, fresh);
    const answer = await press(url);

    const orders = await ordersOf(fileId);
    expect(orders.map((o) => o.status)).toEqual(["payment_failed", "pending_payment"]);
    expect(orders[0].id).toBe(first.orderId);
    expect(answer).toEqual({ ok: true, redirectUrl: orders[1].payments[0].paymentLinkUrl });
    expect(orders[1].staffAuthorisations).toMatchObject([{ payLinkId: linkId, approvalId: null, revokedAt: null }]);
    // Only the new page can take money.
    expect(openPages(orders.map((o) => o.id))).toEqual([orders[1].id]);
  });

  it("from the limit up: a link after a cancelled QR payment needs a new approval, and stands on it", async () => {
    const { fileId, quoteId } = await priced(atLimit);
    const spent = await approved(fileId, quoteId);
    const { orderId } = await showQr(fileId, quoteId);
    expect(await checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "cancelled" });

    // The same total and terms: the first yes would cover them if it were not used up.
    const { quoteId: fresh } = await quotes.price(agent.actor, fileId);
    await expect(send(fileId, fresh)).rejects.toMatchObject(NO_APPROVAL);
    expect(await prisma.deskPayLink.count({ where: { inquiryId: fileId } })).toBe(0);

    const renewed = await approved(fileId, fresh);
    expect(renewed).not.toBe(spent);
    const { linkId, url } = await send(fileId, fresh);
    expect(await press(url)).toMatchObject({ ok: true });
    expect(await approvalOf(spent)).toEqual({ usedOrderId: orderId, usedPayLinkId: null });
    expect(await approvalOf(renewed)).toEqual({ usedOrderId: null, usedPayLinkId: linkId });
    expect((await ordersOf(fileId))[1].staffAuthorisations).toMatchObject([{ payLinkId: linkId, approvalId: renewed }]);
  });

  it("under the limit: a QR payment after a cancelled link, and the old link stays dead", async () => {
    const { fileId, quoteId } = await priced(below);
    const { url } = await send(fileId, quoteId);
    await expect(showQr(fileId, quoteId)).rejects.toMatchObject({ code: "link_open" });
    expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "cancelled" });

    const { quoteId: fresh } = await quotes.price(agent.actor, fileId);
    const { orderId } = await showQr(fileId, fresh);
    expect(await press(url)).toMatchObject({ ok: false, reason: "state" });
    const orders = await ordersOf(fileId);
    expect(orders).toMatchObject([{ id: orderId, status: "pending_payment", staffAuthorisations: [{ payLinkId: null, approvalId: null, revokedAt: null }] }]);
    expect(openPages([orderId])).toEqual([orderId]);
  });

  it("from the limit up: a QR payment after a cancelled link needs a new approval, and stands on it", async () => {
    const { fileId, quoteId } = await priced(atLimit);
    const spent = await approved(fileId, quoteId);
    const { linkId } = await send(fileId, quoteId);
    expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "cancelled" });

    const { quoteId: fresh } = await quotes.price(agent.actor, fileId);
    await expect(showQr(fileId, fresh)).rejects.toMatchObject(NO_APPROVAL);
    expect(await ordersOf(fileId)).toEqual([]);

    const renewed = await approved(fileId, fresh);
    expect(renewed).not.toBe(spent);
    const { orderId } = await showQr(fileId, fresh);
    expect(await approvalOf(spent)).toEqual({ usedOrderId: null, usedPayLinkId: linkId });
    expect(await approvalOf(renewed)).toEqual({ usedOrderId: orderId, usedPayLinkId: null });
    expect(await ordersOf(fileId)).toMatchObject([{ id: orderId, status: "pending_payment", staffAuthorisations: [{ payLinkId: null, approvalId: renewed }] }]);
  });

  it("after a link whose payment page was opened: the cancel closes that page too, then the QR payment starts", async () => {
    const { fileId, quoteId } = await priced(below);
    const { url } = await send(fileId, quoteId);
    expect(await press(url)).toMatchObject({ ok: true });
    expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "cancelled" });

    const { quoteId: fresh } = await quotes.price(agent.actor, fileId);
    const { orderId } = await showQr(fileId, fresh);
    const orders = await ordersOf(fileId);
    expect(orders.map((o) => o.status)).toEqual(["payment_failed", "pending_payment"]);
    expect(openPages(orders.map((o) => o.id))).toEqual([orderId]);
  });
});
