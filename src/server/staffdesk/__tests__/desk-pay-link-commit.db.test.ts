import type { Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork, publishedProduct } from "../../__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { FakeStripe, stripeError, testConfig } from "../../payments/__tests__/_stripe-fake";
import type { CreateSessionInput } from "../../payments/contracts";
import { EXPOSURE_LIMITS_SETTING_KEY } from "../../payments/exposure-limits";
import { configurePaymentGateways } from "../../payments/registry";
import { CHECKOUT_REQUESTED_MIN_LIFETIME_MS, StripeGateway } from "../../payments/stripe/stripe-gateway";
import { ADULT, instantDoc } from "../../services/__tests__/_b2-fakes";
import { MARGIN_COST_INPUTS_SETTING_KEY } from "../../services/margin.service";
import type { StaffSupplierQuoteResult } from "../../services/supplier-quote.service";
import { storedOffer, storedTour } from "../../suppliers/__tests__/fixtures/traveldesk-terms";
import { offerTermsHash } from "../../suppliers/traveldesk/traveldesk.offer-terms";
import { STAFF_DESK_LIMITS_KEY, type DeskLimits, type DeskRefusalCode } from "../contracts";
import { auditActions, clientName, deskStaff, draftOf, retire, SERVICE_DATE, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";
import { switchLinks, testLimits, tokenOf } from "./_pay-link-fixtures";

/**
 * A client's press on a payment link, from the price check to the payment page (doc 31 §2.18,
 * "Paying a link"), on the disposable database. Then what only the real parts together can
 * show: the sale limits at every way to sell, and two people pressing at the same moment.
 *
 * Only two things are stand-ins: the supplier read (`staffSupplierQuote`) and the payment
 * company (`FakeStripe` behind the real `StripeGateway`). Readiness, the limits row, margin,
 * the wallet, the approval, the quotes, the press limits, the commit and the authorisations
 * are the app's own. No request leaves the process. Synthetic people, offers and amounts.
 */

const h = vi.hoisted(() => ({ supplier: vi.fn() }));
vi.mock("../../services/supplier-quote.service", async (original) => ({
  ...(await original<typeof import("../../services/supplier-quote.service")>()),
  staffSupplierQuote: h.supplier,
}));

/** The real adapter, with every request for a page written down as the commit made it. */
class RecordingStripe extends StripeGateway {
  readonly inputs: CreateSessionInput[] = [];
  override async createSession(input: CreateSessionInput) {
    this.inputs.push(structuredClone(input));
    return super.createSession(input);
  }
}

const run = runId();
const saved = { ...process.env };
/** The one offer class that is on in the test environment without evidence (migration 20261122120000). */
const CLASS_KEY = "live.fixed_slot_single.self.internal.per_person";
const ADULT_NET = 75_000n;
const NET = 2n * ADULT_NET;
/** Far more in the wallet than any test needs. */
const FULL_WALLET = 100_000_000n;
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
let stripe: RecordingStripe;
let agent: DeskStaff;
let manager: DeskStaff;
/** Two adults at AED 1,249: AED 2,498, under the approval limit. */
let below: DeskProduct;
/** Two adults at AED 1,250: AED 2,500, exactly the approval limit. */
let atLimit: DeskProduct;
/** Two adults at AED 1,751: AED 3,502, the first whole-dirham price over the Desk's largest sale. */
let dear: DeskProduct;
/** What the supplier asks for the two adults. */
let net = NET;
let walletKey: string;
let supplierId: string;
let adapterBefore: string | null = null;
let n = 10;

const key = () => `zz-${uuidv7()}`;

async function setSetting(settingKey: string, value: unknown): Promise<void> {
  if (!settingsBefore.has(settingKey)) settingsBefore.set(settingKey, (await prisma.setting.findUnique({ where: { key: settingKey } }))?.value);
  const json = value as Prisma.InputJsonValue;
  await prisma.setting.upsert({ where: { key: settingKey }, create: { key: settingKey, value: json }, update: { value: json } });
}

/** Wide limits, with only the agent in the pilot. */
const limits = (over: Partial<DeskLimits> = {}) =>
  setSetting(STAFF_DESK_LIMITS_KEY, testLimits({ pilotStaffIds: [agent.id], maxOrderSellAedMinor: 400_000, maxDeskUncapturedHolds: 100, maxDeskRiskyPaymentsPer15Min: 100, ...over }));
const wallet = (fundsMinor: bigint) => setSetting(walletKey, { lastFunds: { minor: String(fundsMinor), at: new Date().toISOString() } });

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

  const tourId = 940_000_000 + Math.floor(Math.random() * 40_000_000);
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

async function send(fileId: string, quoteId: string): Promise<{ linkId: string; token: string }> {
  const { linkId, url } = await links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() });
  return { linkId, token: tokenOf(url) };
}

const press = (token: string) => links.openPayment(token, { ipHash: "zz-ip", userAgent: "vitest" });

const ordersOf = (fileId: string) =>
  prisma.order.findMany({
    where: { sourceInquiryId: fileId },
    include: { items: true, payments: true, paymentSaga: true, staffAuthorisations: true, deskReview: true },
  });

/** The one order of the file. */
async function orderOf(fileId: string) {
  const orders = await ordersOf(fileId);
  expect(orders).toHaveLength(1);
  return orders[0];
}

/** What the payment company was asked for one order: by the commit, on the wire, and the pages it holds. */
function askedFor(orderId: string) {
  return {
    inputs: stripe.inputs.filter((i) => i.orderId === orderId),
    requests: client.callsOf("sessions.create").filter((c) => c.params?.client_reference_id === orderId),
    pages: [...client.sessions.values()].filter((s) => s.client_reference_id === orderId),
  };
}

describe.skipIf(!dbEnabled)("a client's press on a payment link, up to the payment page", () => {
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
    walletKey = (await import("../../services/supplier-booking.service")).reconcileKey("traveldesk", "test");

    const flag = await prisma.supplierCapabilityFlag.findUnique({ where: { adapter_environment_classKey: { adapter: "traveldesk", environment: "test", classKey: CLASS_KEY } } });
    if (!flag?.enabled || flag.requiresOfferEvidence) throw new Error("the seeded test-environment flag for the fixed-start key is not as migration 20261122120000 wrote it");

    agent = await deskStaff(run, "press-agent", ["desk_agent"]);
    manager = await deskStaff(run, "press-manager", ["desk_approver"]);

    // Readiness reads the supplier with this code only. An earlier suite may have left the row on another adapter.
    const supplier = await prisma.supplier.findUnique({ where: { code: "traveldesk" }, select: { id: true, adapter: true } });
    supplierId = supplier?.id ?? uuidv7();
    if (!supplier) await prisma.supplier.create({ data: { id: supplierId, code: "traveldesk", name: "TravelDesk", source: "api", adapter: "traveldesk" } });
    else if (supplier.adapter !== "traveldesk") {
      adapterBefore = supplier.adapter;
      await prisma.supplier.update({ where: { id: supplierId }, data: { adapter: "traveldesk" } });
    }

    // Written before the first read: some of these are cached for a minute.
    await limits();
    await setSetting(MARGIN_COST_INPUTS_SETTING_KEY, { version: 1, source: "zz synthetic", recordedAt: "2026-01-01T00:00:00.000Z", lines: [] });
    await wallet(FULL_WALLET);
    // Wide on purpose: other suites leave remedies behind.
    await setSetting(EXPOSURE_LIMITS_SETTING_KEY, { maxInstantOrderAedMinor: 50_000, outlyFundedCapMinor: { INR: 0, AED: 1_000_000_000 } });

    client = new FakeStripe();
    stripe = new RecordingStripe({ config: testConfig({ rails: ["aed_card"] }), client });
    configurePaymentGateways(() => ({ gateways: [stripe], production: false }));

    below = await sellable("below", 1_249);
    atLimit = await sellable("limit", 1_250);
    dear = await sellable("dear", 1_751);
  });
  beforeEach(() => {
    net = NET;
    h.supplier.mockReset();
    h.supplier.mockImplementation(
      async (): Promise<StaffSupplierQuoteResult> => ({
        ok: true,
        slotRef: "11@21:00",
        netAedMinor: net,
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

  it("below AED 2,500: one order in the issuer's name, on a fresh price, and its page", async () => {
    const { fileId, quoteId } = await priced(below);
    const { linkId, token } = await send(fileId, quoteId);
    expect(h.supplier).toHaveBeenCalledTimes(1);

    const answer = await press(token);
    const order = await orderOf(fileId);
    const [payment] = order.payments;
    expect(answer).toEqual({ ok: true, redirectUrl: payment.paymentLinkUrl });
    expect(h.supplier).toHaveBeenCalledTimes(2);
    expect(h.supplier).toHaveBeenLastCalledWith(expect.objectContaining({ mappingId: below.mappingId, serviceDate: SERVICE_DATE, supplierUnits: { adult: 2 } }), 6);

    expect(order).toMatchObject({ status: "pending_payment", rail: "assisted", paymentCollection: "gateway", currency: "AED", totalAed: 249_800n, deskReview: { kind: "direct" } });
    expect(order.items).toMatchObject([{ fulfilmentOrigin: "staff_desk", chargedAmountMinor: 249_800n, netCostAed: NET, timeslot: "11@21:00" }]);
    expect(payment).toMatchObject({ source: "gateway_verified", status: "created", amountMinor: 249_800n });
    expect(order.paymentSaga).toMatchObject({ state: "session_created", paymentId: payment.id });
    expect(order.staffAuthorisations).toMatchObject([
      { basis: "gateway", paymentId: payment.id, payLinkId: linkId, approvalId: null, authorisedBy: agent.id, sessionId: agent.sessionId, mappingId: below.mappingId, environment: "test", expectedNetAedMinor: NET, orderTotalMinor: 249_800n, orderTotalAedMinor: 249_800n, approvalFromMinor: 250_000n },
    ]);

    // The press sells on its own quote. The one the link was sent with is over.
    expect(payment.quoteId).not.toBe(quoteId);
    expect(await prisma.quote.findUniqueOrThrow({ where: { id: payment.quoteId! } })).toMatchObject({ status: "used", usedByOrderId: order.id, totalMinor: 249_800n });
    expect(await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).toMatchObject({ status: "superseded", usedByOrderId: null });
    expect(await prisma.deskPayLink.findUniqueOrThrow({ where: { id: linkId } })).toMatchObject({ closedAt: null, firstPressedAt: expect.any(Date), termsAcceptedAt: expect.any(Date) });
    expect(await auditActions(fileId)).toEqual(expect.arrayContaining(["desk.link_created", "desk.link_pressed", "desk.payment_opened"]));

    const { inputs, requests } = askedFor(order.id);
    expect(inputs).toMatchObject([{ quoteId: payment.quoteId, currency: "AED", amountMinor: 249_800n, idempotencyKey: `pay:${order.id}:1`, returnUrl: "http://localhost:3000/pay" }]);
    // The token stays out of everything the payment company gets.
    expect(JSON.stringify(requests)).not.toContain(token);
  });

  it("from AED 2,500: no link without a manager's approval, and the sale stands on that approval", async () => {
    const { fileId, quoteId } = await priced(atLimit);
    await expect(send(fileId, quoteId)).rejects.toMatchObject({ code: "needs_approval" });
    await approvals.request(agent.actor, fileId, quoteId);
    const { approvalId } = await approvals.approve(manager.actor, fileId, quoteId);
    const { linkId, token } = await send(fileId, quoteId);

    const answer = await press(token);
    const order = await orderOf(fileId);
    expect(answer).toEqual({ ok: true, redirectUrl: order.payments[0].paymentLinkUrl });
    expect(order).toMatchObject({ totalAed: 250_000n, deskReview: { kind: "approved" } });
    expect(order.staffAuthorisations).toMatchObject([{ payLinkId: linkId, approvalId, authorisedBy: agent.id, orderTotalAedMinor: 250_000n, approvalFromMinor: 250_000n }]);
    // The link used the approval up; the order is not a second use of it.
    expect(await prisma.deskSaleApproval.findUniqueOrThrow({ where: { id: approvalId } })).toMatchObject({ usedPayLinkId: linkId, usedOrderId: null, approvedBy: manager.id });
  });

  it("two first presses in parallel: one order and one page", async () => {
    const { fileId, quoteId } = await priced(below);
    const { token } = await send(fileId, quoteId);
    const answers = await Promise.all([press(token), press(token)]);

    const order = await orderOf(fileId);
    const page = { ok: true, redirectUrl: order.payments[0].paymentLinkUrl };
    // The press limits let one check through every ten seconds, so the other press is told to try again, or gets the same page.
    expect(answers).toContainEqual(page);
    for (const answer of answers) if (!answer.ok) expect(answer.reason).toBe("try_again");
    // Trying again gives that page, and asks nobody for a new one.
    expect(await press(token)).toEqual(page);
    expect(await orderOf(fileId)).toMatchObject({ id: order.id });
    expect(order.staffAuthorisations).toHaveLength(1);
    expect(askedFor(order.id).pages).toHaveLength(1);
  });

  it("two presses in parallel on an order that has no page yet: both get the same one", async () => {
    const { fileId, quoteId } = await priced(below);
    const { token } = await send(fileId, quoteId);
    client.fail("sessions.create", stripeError.connection());
    expect(await press(token)).toMatchObject({ ok: false, reason: "try_again", view: { state: "paying" } });

    // Neither is held back by the press limits: the order exists.
    const answers = await Promise.all([press(token), press(token)]);
    const order = await orderOf(fileId);
    const page = { ok: true, redirectUrl: order.payments[0].paymentLinkUrl };
    expect(page.redirectUrl).toMatch(/^https:\/\//);
    expect(answers).toEqual([page, page]);
    expect(askedFor(order.id).pages).toHaveLength(1);
  });

  it("a retry after the payment company's answer was lost asks for exactly the same page", async () => {
    const { fileId, quoteId } = await priced(below);
    const { token } = await send(fileId, quoteId);
    // The page is made, and we never hear of it.
    client.fail("sessions.create", stripeError.connection("ETIMEDOUT"), { applied: true });
    expect(await press(token)).toMatchObject({ ok: false, reason: "try_again", view: { state: "paying" } });
    const reads = h.supplier.mock.calls.length;
    const waiting = await orderOf(fileId);
    expect(waiting).toMatchObject({ status: "pending_payment", payments: [{ status: "created", paymentLinkUrl: null }], paymentSaga: { state: "session_created" } });

    const answer = await press(token);
    const order = await orderOf(fileId);
    expect(order.id).toBe(waiting.id);
    const { inputs, requests, pages } = askedFor(order.id);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toEqual(inputs[0]);
    // Counted from the quote's end, not from the press.
    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: order.payments[0].quoteId! } });
    expect(inputs[1].expiresAt).toBe(new Date(quote.expiresAt.getTime() + CHECKOUT_REQUESTED_MIN_LIFETIME_MS).toISOString());
    // The same on the wire: the payment company refuses a repeated key with other values.
    expect(requests).toHaveLength(2);
    expect(requests[1].params).toEqual(requests[0].params);
    expect(requests[1].options).toEqual(requests[0].options);
    expect(pages).toHaveLength(1);
    expect(answer).toEqual({ ok: true, redirectUrl: pages[0].url });
    expect(h.supplier).toHaveBeenCalledTimes(reads);
  });

  it("a cancelled link starts nothing", async () => {
    const { fileId, quoteId } = await priced(below);
    const { linkId, token } = await send(fileId, quoteId);
    expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "cancelled" });
    const [reads, pages] = [h.supplier.mock.calls.length, stripe.inputs.length];

    expect(await press(token)).toEqual({ ok: false, reason: "state", view: await links.view("nothing") });
    // Nor when the press had passed the page's own check before the cancel.
    await expect(checkout.commit({ actor: agent.actor, fileId, quoteId, approveOwn: false, payLinkId: linkId })).rejects.toMatchObject({ code: "quote_mismatch" });
    expect(await ordersOf(fileId)).toEqual([]);
    expect(await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).toMatchObject({ status: "active", usedByOrderId: null });
    expect(h.supplier).toHaveBeenCalledTimes(reads);
    expect(stripe.inputs).toHaveLength(pages);
  });

  it("a replaced link's address starts nothing; the new one sells", async () => {
    const { fileId, quoteId } = await priced(below);
    const old = await send(fileId, quoteId);
    const { linkId } = await links.replace(agent.actor, { fileId, idempotencyKey: key() });
    expect(linkId).not.toBeNull();
    const [reads, pages] = [h.supplier.mock.calls.length, stripe.inputs.length];

    expect(await press(old.token)).toMatchObject({ ok: false, reason: "state", view: { state: "replaced", summary: null } });
    expect(await ordersOf(fileId)).toEqual([]);
    expect(h.supplier).toHaveBeenCalledTimes(reads);
    expect(stripe.inputs).toHaveLength(pages);
    expect(await auditActions(fileId)).not.toContain("desk.link_pressed");

    expect(await press(tokenOf((await links.urlFor(agent.actor, fileId))!))).toMatchObject({ ok: true });
    expect((await orderOf(fileId)).staffAuthorisations).toMatchObject([{ payLinkId: linkId }]);
    // Also while the new link is being paid.
    expect(await press(old.token)).toMatchObject({ ok: false, reason: "state", view: { state: "replaced" } });
    expect(await ordersOf(fileId)).toHaveLength(1);
  });

  /** A price check with a manager's approval that nothing has used yet. */
  async function approved(product: DeskProduct): Promise<{ fileId: string; quoteId: string; approvalId: string }> {
    const booking = await priced(product);
    await approvals.request(agent.actor, booking.fileId, booking.quoteId);
    const { approvalId } = await approvals.approve(manager.actor, booking.fileId, booking.quoteId);
    return { ...booking, approvalId };
  }
  const approvalRow = (id: string) => prisma.deskSaleApproval.findUniqueOrThrow({ where: { id } });
  const linksOf = (fileId: string) => prisma.deskPayLink.findMany({ where: { inquiryId: fileId } });

  /**
   * `deskGates` is a stand-in in the suites of the approval and of the link. Here it is the
   * real one. In each test the same booking passes with the limit exactly met and is refused
   * one step over, so nothing else can be the reason.
   */
  describe("the sale limits, for the link, the approval and the client's press", () => {
    interface Rule {
      code: DeskRefusalCode;
      product: () => DeskProduct;
      /** The supplier's price, when it is not the usual one. */
      net?: bigint;
      met: () => Promise<void>;
      over: () => Promise<void>;
    }
    const RULES: [string, Rule][] = [
      ["AED 500.01 of cost", { code: "over_cost_limit", product: () => below, net: 50_001n, met: () => limits({ maxNetPerBookingMinor: 50_001 }), over: () => limits({ maxNetPerBookingMinor: 50_000 }) }],
      ["a sale over AED 3,500", { code: "over_desk_limit", product: () => dear, met: () => limits({ maxOrderSellAedMinor: 350_200 }), over: () => limits({ maxOrderSellAedMinor: 350_000 }) }],
      [
        "one fils too little left in the wallet",
        {
          code: "wallet_low",
          product: () => below,
          met: async () => {
            await limits({ minWalletAfterMinor: 5_000 });
            await wallet(NET + 5_000n);
          },
          over: () => wallet(NET + 4_999n),
        },
      ],
      ["an empty pilot list", { code: "not_pilot_user", product: () => below, met: () => limits(), over: () => limits({ pilotStaffIds: [] }) }],
    ];
    afterEach(async () => {
      await limits();
      await wallet(FULL_WALLET);
    });

    /** The refused codes on the file's history. */
    const refusedCodes = async (fileId: string) =>
      (await prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId, action: "desk.payment_refused" }, orderBy: { id: "asc" }, select: { after: true } })).map((r) => (r.after as { code: string }).code);

    it.each(RULES)("%s: no link", async (_name, rule) => {
      net = rule.net ?? NET;
      await rule.met();
      const { fileId, quoteId, approvalId } = await approved(rule.product());

      await rule.over();
      await expect(send(fileId, quoteId)).rejects.toMatchObject({ code: rule.code });
      expect(await linksOf(fileId)).toEqual([]);
      expect(await approvalRow(approvalId)).toMatchObject({ usedPayLinkId: null });

      await rule.met();
      await send(fileId, quoteId);
      expect(await linksOf(fileId)).toHaveLength(1);
    });

    it.each(RULES)("%s: no approval", async (_name, rule) => {
      net = rule.net ?? NET;
      await rule.met();
      const { fileId, quoteId } = await priced(rule.product());
      await approvals.request(agent.actor, fileId, quoteId);

      await rule.over();
      await expect(approvals.approve(manager.actor, fileId, quoteId)).rejects.toMatchObject({ code: rule.code });
      expect(await prisma.deskSaleApproval.count({ where: { inquiryId: fileId } })).toBe(0);

      await rule.met();
      await approvals.approve(manager.actor, fileId, quoteId);
      expect(await prisma.deskSaleApproval.count({ where: { inquiryId: fileId } })).toBe(1);
    });

    it.each(RULES)("%s: the client's press takes no payment", async (_name, rule) => {
      net = rule.net ?? NET;
      await rule.met();
      const [fits, tooMuch] = [await approved(rule.product()), await approved(rule.product())];
      const sent = { fits: await send(fits.fileId, fits.quoteId), tooMuch: await send(tooMuch.fileId, tooMuch.quoteId) };
      expect(await press(sent.fits.token)).toMatchObject({ ok: true });
      const pages = stripe.inputs.length;

      await rule.over();
      const { fileId, quoteId } = tooMuch;
      // The gate at the payment itself, as when the limit moved after the press had checked the price.
      await expect(checkout.commit({ actor: agent.actor, fileId, quoteId, approveOwn: false, payLinkId: sent.tooMuch.linkId })).rejects.toMatchObject({ code: rule.code });
      const answer = await press(sent.tooMuch.token);
      if (rule.code === "over_desk_limit") {
        // The price check says it first, and what the client was offered cannot be sold any more.
        expect(answer).toMatchObject({ ok: false, reason: "state", view: { state: "changed" } });
        expect(await refusedCodes(fileId)).toEqual([rule.code]);
      } else {
        expect(answer).toMatchObject({ ok: false, reason: "cannot_pay_now", view: { state: "open" } });
        expect(await refusedCodes(fileId)).toEqual([rule.code, rule.code]);
      }
      expect(await ordersOf(fileId)).toEqual([]);
      expect(stripe.inputs).toHaveLength(pages);
    });

    it("one fils under the margin floor: no approval, no link and no payment", async () => {
      const { marginService } = await import("../../services/margin.service");
      const total = 249_800n;
      const share = total * BigInt((await marginService.currentPolicy()).floorBps);
      /** The highest cost that still meets the floor: the profit is rounded up. */
      const atFloor = total - (share + 9_999n) / 10_000n;
      net = atFloor;
      /** The price check refuses such a cost by itself, so the stored quote is changed after it. */
      const storeNet = async (quoteId: string, value: bigint) => {
        const { lines } = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId }, select: { lines: true } });
        const [line] = lines as Prisma.JsonObject[];
        await prisma.quote.update({ where: { id: quoteId }, data: { lines: [{ ...line, supplierNetAedMinor: String(value) }] as unknown as Prisma.InputJsonValue } });
      };

      const asked = await priced(below);
      await approvals.request(agent.actor, asked.fileId, asked.quoteId);
      await storeNet(asked.quoteId, atFloor + 1n);
      await expect(approvals.approve(manager.actor, asked.fileId, asked.quoteId)).rejects.toMatchObject({ code: "below_floor" });
      expect(await prisma.deskSaleApproval.count({ where: { inquiryId: asked.fileId } })).toBe(0);
      await storeNet(asked.quoteId, atFloor);
      await approvals.approve(manager.actor, asked.fileId, asked.quoteId);

      const { fileId, quoteId } = await priced(below);
      await storeNet(quoteId, atFloor + 1n);
      await expect(send(fileId, quoteId)).rejects.toMatchObject({ code: "below_floor" });
      expect(await linksOf(fileId)).toEqual([]);
      await storeNet(quoteId, atFloor);
      const { linkId, token } = await send(fileId, quoteId);

      await storeNet(quoteId, atFloor + 1n);
      await expect(checkout.commit({ actor: agent.actor, fileId, quoteId, approveOwn: false, payLinkId: linkId })).rejects.toMatchObject({ code: "below_floor" });
      // And when the supplier became dearer since the link was sent.
      net = atFloor + 1n;
      expect(await press(token)).toMatchObject({ ok: false, reason: "cannot_pay_now", view: { state: "open" } });
      expect(await refusedCodes(fileId)).toEqual(["below_floor", "below_floor"]);
      expect(await ordersOf(fileId)).toEqual([]);
    });
  });

  describe("two people at the same moment", () => {
    it("Take payment and Send payment link on one approval: one wins, and the approval is used once", async () => {
      for (let round = 0; round < 3; round++) {
        const { fileId, quoteId, approvalId } = await approved(atLimit);
        const [paid, sent] = await Promise.allSettled([checkout.start(agent.actor, { fileId, quoteId, approveOwn: false }), send(fileId, quoteId)]);
        const [orders, made, approval] = [await ordersOf(fileId), await linksOf(fileId), await approvalRow(approvalId)];
        if (paid.status === "fulfilled") {
          expect(sent).toMatchObject({ status: "rejected", reason: { code: expect.stringMatching(/^(payment_open|quote_expired)$/) } });
          expect(orders).toMatchObject([{ id: paid.value.orderId, staffAuthorisations: [{ approvalId }] }]);
          expect(made).toEqual([]);
          expect(approval).toMatchObject({ usedOrderId: paid.value.orderId, usedPayLinkId: null });
        } else {
          expect(paid.reason).toMatchObject({ code: "link_open" });
          expect(sent.status).toBe("fulfilled");
          expect(orders).toEqual([]);
          expect(made).toMatchObject([{ approvalId, closedAt: null }]);
          expect(approval).toMatchObject({ usedOrderId: null, usedPayLinkId: made[0].id });
        }
      }
    });

    it("a manager withdraws while the agent takes the payment: sold on a standing approval, or not sold", async () => {
      for (let round = 0; round < 3; round++) {
        const { fileId, quoteId, approvalId } = await approved(atLimit);
        const [paid, withdrawn] = await Promise.allSettled([checkout.start(agent.actor, { fileId, quoteId, approveOwn: false }), approvals.withdraw(manager.actor, fileId)]);
        const [orders, approval] = [await ordersOf(fileId), await approvalRow(approvalId)];
        if (paid.status === "fulfilled") {
          expect(withdrawn).toMatchObject({ status: "rejected", reason: { code: "approval_ended" } });
          expect(orders).toHaveLength(1);
          expect(approval).toMatchObject({ usedOrderId: orders[0].id, withdrawnAt: null });
        } else {
          expect(paid.reason).toMatchObject({ code: "approval_ended" });
          expect(withdrawn.status).toBe("fulfilled");
          expect(orders).toEqual([]);
          expect(approval).toMatchObject({ usedOrderId: null, usedPayLinkId: null, withdrawnBy: manager.id });
        }
      }
    });
  });
});
