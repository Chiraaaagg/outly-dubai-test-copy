import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork, publishedProduct } from "../../__tests__/security/_mercury-fixtures";
import { fakeEnv } from "../../crm/__tests__/_memory-store";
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
 * "Bitrix never blocks" for the steps staff press (doc 31 §2.13, §2.18): one booking is taken from
 * its first screen to a payment that is opened and cancelled, both ways to pay, while the CRM is
 * (a) a portal that never answers, (b) busy with this very deal, and (c) refusing every row. The
 * steps must all finish; what the CRM misses waits in the outbox. The two moments after payment
 * (order rows and delivery) are in desk-crm.db.test.ts.
 *
 * The set-up is that of desk-pay-link-commit.db.test.ts: only the supplier read and the payment
 * company (`FakeStripe` behind the real `StripeGateway`) are stand-ins. The outbox, its locks and
 * the payment saga are real. No request leaves the process. Synthetic people, offers and amounts.
 */

const h = vi.hoisted(() => ({ supplier: vi.fn() }));
vi.mock("../../services/supplier-quote.service", async (original) => ({
  ...(await original<typeof import("../../services/supplier-quote.service")>()),
  staffSupplierQuote: h.supplier,
}));

const run = runId();
const HOST = `slow-desk-${run}.bitrix24.test`;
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
let contact: typeof import("../desk-contact.service").deskContactService;
let delivery: typeof import("../desk-delivery.service").deskDeliveryService;
let links: typeof import("../desk-pay-link.service").deskPayLinkService;
let checkout: typeof import("../desk-checkout.service").deskCheckoutService;
let client: FakeStripe;
let agent: DeskStaff;
/** Two adults at AED 1,249: AED 2,498, under the approval limit. */
let product: DeskProduct;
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
  const made = { id, mappingId };
  products.push(made);
  return made;
}

async function newBooking(): Promise<string> {
  const { fileId } = await files.create(agent.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), idempotencyKey: key() });
  fileIds.push(fileId);
  return fileId;
}

/** Every step from the client's details to a payment, on an existing booking: a QR payment and a link, each opened and cancelled. */
async function workOn(fileId: string): Promise<void> {
  const { leadPhone } = await prisma.inquiry.findUniqueOrThrow({ where: { id: fileId } });
  await files.updateClient(agent.actor, fileId, { name: `${clientName(run)} Two`, phoneE164: leadPhone });
  await files.updateDraft(agent.actor, fileId, draftOf(product, { slotRef: "21:00" }));
  await delivery.changeEmail(agent.actor, fileId, `zz-sec-${run}-slow@outlyy.test`);
  await contact.giveMyself(agent.actor, fileId);

  await checkout.start(agent.actor, { fileId, quoteId: (await quotes.price(agent.actor, fileId)).quoteId });
  expect(await checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "cancelled" });

  const { url } = await links.issue(agent.actor, { fileId, quoteId: (await quotes.price(agent.actor, fileId)).quoteId, idempotencyKey: key() });
  expect(await links.openPayment(tokenOf(url), { ipHash: "zz-ip", userAgent: "vitest" })).toMatchObject({ ok: true });
  expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "cancelled" });
}

/** The booking holds what the steps wrote: nothing was rolled back quietly. */
async function expectDone(fileId: string): Promise<void> {
  expect(await prisma.inquiry.findUniqueOrThrow({ where: { id: fileId } })).toMatchObject({ leadName: `${clientName(run)} Two`, leadEmail: `zz-sec-${run}-slow@outlyy.test` });
  const orders = await prisma.order.findMany({ where: { sourceInquiryId: fileId }, select: { status: true } });
  expect(orders.map((o) => o.status)).toEqual(["payment_failed", "payment_failed"]);
  expect(await prisma.deskPayLink.findMany({ where: { inquiryId: fileId }, select: { closeReason: true } })).toEqual([{ closeReason: "cancelled" }]);
}

const outbox = (fileId: string) => prisma.crmOutbox.findMany({ where: { portal: HOST, entityId: fileId }, orderBy: { createdAt: "asc" } });

/** Another transaction (a push, an erasure) holds the deal's link row for as long as `work` runs. */
async function whileDealIsBusy(fileId: string, work: () => Promise<void>): Promise<void> {
  let release = () => {};
  const done = new Promise<void>((resolve) => (release = resolve));
  let holder: Promise<void> = Promise.resolve();
  await new Promise<void>((locked, failed) => {
    holder = prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM crm_links WHERE portal = ${HOST} AND entity_id = ${fileId}::uuid FOR UPDATE`;
        if (rows.length !== 1) throw new Error("the booking has no CRM link to hold");
        locked();
        await done;
      },
      { maxWait: 10_000, timeout: 110_000 },
    );
    holder.catch(failed);
  });
  try {
    await work();
  } finally {
    release();
    await holder;
  }
}

describe.skipIf(!dbEnabled)("Desk steps while the CRM is slow or down", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    // The mappings below are for the supplier's test environment; without a key no real supplier can be asked.
    process.env.TRAVELDESK_ENV = "test";
    process.env.SUPPLIER_ADAPTER_TRAVELDESK = "mock";
    for (const [k, v] of Object.entries(fakeEnv({ APP_ENV: "development", CRM_BITRIX_PORTAL_HOST: HOST }))) if (v !== undefined) process.env[k] = String(v);
    process.env.CRM_SYNC_ENABLED = "true";
    process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3000";
    switchLinks(true);
    prisma = await db();
    files = (await import("../desk-file.service")).deskFileService;
    quotes = (await import("../desk-quote.service")).deskQuoteService;
    contact = (await import("../desk-contact.service")).deskContactService;
    delivery = (await import("../desk-delivery.service")).deskDeliveryService;
    links = (await import("../desk-pay-link.service")).deskPayLinkService;
    checkout = (await import("../desk-checkout.service")).deskCheckoutService;
    const { reconcileKey } = await import("../../services/supplier-booking.service");

    const flag = await prisma.supplierCapabilityFlag.findUnique({ where: { adapter_environment_classKey: { adapter: "traveldesk", environment: "test", classKey: CLASS_KEY } } });
    if (!flag?.enabled || flag.requiresOfferEvidence) throw new Error("the seeded test-environment flag for the fixed-start key is not as migration 20261122120000 wrote it");

    agent = await deskStaff(run, "slow-agent", ["desk_agent"]);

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

    product = await sellable("slow", 1_249);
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
      await prisma.crmOutbox.deleteMany({ where: { portal: HOST } });
      await prisma.crmLink.deleteMany({ where: { portal: HOST } });
      await prisma.crmPortalState.deleteMany({ where: { portal: HOST } });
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

  it("a portal that never answers is never asked: every step finishes and the changes wait in the outbox", async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown) => {
        const address = input instanceof Request ? input.url : String(input);
        asked.push(new URL(address).host);
        // A step that waited for this would run into the test's time limit.
        return new Promise(() => {});
      }),
    );
    try {
      const fileId = await newBooking();
      await workOn(fileId);
      await expectDone(fileId);
      expect(asked).toEqual([]);
      const rows = await outbox(fileId);
      // At least the new booking, the changed name and the new address.
      expect(rows.length).toBeGreaterThanOrEqual(3);
      expect(rows.every((r) => r.status === "queued" && r.attempts === 0)).toBe(true);
    } finally {
      forbidNetwork();
    }
  }, 60_000);

  it("a deal that is locked by another transaction delays no step past its own time limit, and the change is sent later", async () => {
    const fileId = await newBooking();
    // The lock is let go only after the last step: a step that waited for it would never end.
    await whileDealIsBusy(fileId, () => workOn(fileId));
    await expectDone(fileId);
    const later = (await outbox(fileId)).filter((r) => r.dedupeKey.includes(":deferred-"));
    expect(later.length).toBeGreaterThanOrEqual(2);
    expect(later.every((r) => r.status === "queued" && r.nextAttemptAt > r.createdAt)).toBe(true);
  }, 120_000);

  it("an outbox that refuses every row fails no step", async () => {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION zz_desk_crm_refuses() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'zz crm down'; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER zz_desk_crm_refuses BEFORE INSERT ON crm_outbox FOR EACH ROW EXECUTE FUNCTION zz_desk_crm_refuses()`);
    try {
      const fileId = await newBooking();
      await workOn(fileId);
      await expectDone(fileId);
      expect(await outbox(fileId)).toEqual([]);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER zz_desk_crm_refuses ON crm_outbox`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION zz_desk_crm_refuses()`);
    }
  }, 60_000);
});
