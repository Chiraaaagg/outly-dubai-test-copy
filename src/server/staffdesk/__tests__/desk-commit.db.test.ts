import type { Prisma, SupplierBookingState } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { sha256Hex } from "../../lib/crypto";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { Clock, FakeEngine, OPEN_LIMITS } from "../../payments/__tests__/_b3-harness";
import { FakeStripe, stripeError, testConfig } from "../../payments/__tests__/_stripe-fake";
import { createGatewayRegistry } from "../../payments/registry";
import { StripeGateway } from "../../payments/stripe/stripe-gateway";
import type { DeskDraft, DeskLimits, DeskRefusalCode } from "../contracts";
import { clientName, deskLink, deskOrder, deskProduct, deskStaff, draftOf, retire, SERVICE_DATE, switchDesk, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";

/**
 * The Desk commit on Postgres (doc 31 §2.18): Direct sale, Limits, Approval limit, Approval
 * life, Manager's own sale, One open payment, Expired quote and repeated clicks, INR, and
 * closing an order by hand.
 *
 * Rows, locks, triggers, `createOrder`, the saga and `StripeGateway` are real; Stripe and the
 * supplier are in memory. No request leaves the process. Synthetic people and amounts.
 */

const h = vi.hoisted(() => ({ code: vi.fn(async (_actor: unknown, _code: unknown) => {}) }));
vi.mock("../../services/auth.service", async (original) => ({ ...(await original<typeof import("../../services/auth.service")>()), requireFreshTotp: h.code }));

const run = runId();
const saved = { ...process.env };
const MIN = 60_000;
const NET = 10_000;
const FX = "25.00";

let prisma: Awaited<ReturnType<typeof db>>;
let commitModule: typeof import("../desk-commit");
let sagaModule: typeof import("../../payments/saga");
let authorisations: typeof import("../../payments/staff-authorisation");
let checkoutModule: typeof import("../desk-checkout.service");
let agent: DeskStaff;
let colleague: DeskStaff;
let manager: DeskStaff;
let admin: DeskStaff;
let product: DeskProduct;
let n = 10;
let staffNo = 0;
const fileIds: string[] = [];

const LIMITS: Omit<DeskLimits, "pilotStaffIds"> = {
  maxOrderSellAedMinor: 350_000,
  approvalFromTotalAedMinor: 250_000,
  maxNetPerBookingMinor: 50_000,
  maxNetPerStaffPerDayMinor: 100_000_000,
  minWalletAfterMinor: 0,
  maxItemsPerOrder: 1,
  // Wide on purpose: other suites leave Desk payments behind.
  maxDeskUncapturedHolds: 1_000_000,
  maxDeskRiskyPaymentsPer15Min: 1_000_000,
  staffReadsPerMinute: 6,
  linkCurrencies: ["AED"],
  linkMaxHours: 24,
};

/** Stripe, with a moment between its answer and ours. */
class SlowStripe extends StripeGateway {
  beforeAnswer: (() => Promise<unknown>) | null = null;
  override async createSession(input: Parameters<StripeGateway["createSession"]>[0]) {
    const answer = await super.createSession(input);
    const wait = this.beforeAnswer;
    this.beforeAnswer = null;
    await wait?.();
    return answer;
  }
}

/** One Desk with its own Stripe, clock and limits. `state` is what the outside world says. */
function deskWorld(over: Partial<DeskLimits> = {}) {
  const clock = new Clock();
  const client = new FakeStripe(clock.now);
  const stripe = new SlowStripe({ config: testConfig({ rails: ["aed_card", "inr_pacb"] }), client, now: clock.now });
  const gateways = createGatewayRegistry([stripe], { production: false });
  const engine = new FakeEngine(clock, async () => ({ capturedFor: async () => null }));
  // Booking is part 2's and part 3's subject; here nothing may reach a supplier.
  engine.refuseIntake = true;
  const saga = sagaModule.createPaymentSaga({
    gateways,
    engine,
    bookings: engine,
    deskSessions: { cancelRequested: (id) => authorisations.cancelRequested(prisma, id), payLinkIdFor: (id) => authorisations.payLinkIdFor(prisma, id) },
    now: clock.now,
  });
  const state = {
    enabled: true,
    links: true,
    bookable: true,
    paused: false,
    queue: true,
    fundsMinor: 10_000_000n as bigint | null,
    controlCapMinor: 500_000,
    limits: { ...LIMITS, pilotStaffIds: [agent.id, colleague.id, manager.id], ...over } as DeskLimits | null,
  };
  const desk = commitModule.createDeskCommit({
    enabled: () => state.enabled,
    linksEnabled: () => state.links,
    limits: async () => state.limits,
    gateways,
    bookable: async () => state.bookable,
    supplier: async (line) => ({ supplierId: uuidv7(), code: "zz-desk", environment: "test", accountId: line.supplierAccountId!, paused: state.paused, maxBookingNetMinor: state.controlCapMinor, minFundsAfterMinor: 0, fundsMinor: state.fundsMinor }),
    queueFits: async () => state.queue,
    exposureLimits: async () => OPEN_LIMITS,
    margin: {
      currentPolicy: async () => ({ version: 1, floorBps: 1_500 }) as never,
      // A 15% floor on the synthetic net, rupees at 25.00.
      evaluate: async ({ chargedMinor, currency, supplierNetAedMinor }) => {
        const net = currency === "INR" ? supplierNetAedMinor * 25n : supplierNetAedMinor;
        if (chargedMinor * 8_500n < net * 10_000n) return { ok: false as const, reason: "margin_below_floor" as const };
        return { ok: true as const, snapshot: { policyVersion: 1, floorBps: 1_500, grossMarginBps: 2_000, costLines: [] } };
      },
    },
    returnUrl: (from) => (from === "link" ? "http://localhost:3000/pay" : "http://localhost:3000/booking/confirmation"),
    advance: (id) => saga.advance(id),
    now: clock.now,
  });
  return { clock, client, stripe, saga, state, desk, checkout: checkoutModule.createDeskCheckoutService(desk) };
}
type World = ReturnType<typeof deskWorld>;

async function newFile(by: DeskStaff = agent, over: { draft?: DeskDraft; email?: string; file?: Partial<Prisma.DeskFileUncheckedCreateInput>; name?: string } = {}): Promise<string> {
  const id = uuidv7();
  fileIds.push(id);
  await prisma.inquiry.create({
    data: { id, reference: `INQ-ZZ${id.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: over.name ?? clientName(run), leadPhone: syntheticPhone(run, n++), leadEmail: over.email, countryCode: "AE" },
  });
  await prisma.deskFile.create({ data: { inquiryId: id, createdBy: by.id, draft: (over.draft ?? draftOf(product)) as unknown as Prisma.InputJsonValue, ...over.file } });
  return id;
}

interface QuoteOptions {
  total?: number;
  net?: number;
  currency?: "AED" | "INR";
  ttlMs?: number;
  draft?: DeskDraft;
  /** Changed fields of the stored line. */
  line?: Record<string, unknown>;
  storedTotal?: number;
}
/** A price check's quote, as `storedLineJson` writes it. */
async function quote(w: World, fileId: string, by: DeskStaff = agent, o: QuoteOptions = {}): Promise<string> {
  const id = uuidv7();
  const { total = 20_000, net = NET, currency = "AED" } = o;
  const draft = o.draft ?? draftOf(product);
  const now = w.clock.now();
  await prisma.quote.create({
    data: {
      id,
      fingerprint: sha256Hex(`zz-desk-commit:${id}`),
      ownerKind: "staff",
      staffUserId: by.id,
      currency,
      totalMinor: BigInt(o.storedTotal ?? total),
      request: { deskFileId: fileId, draftHash: commitModule.draftHashOf(draft), lines: [], currency, couponCode: null },
      createdAt: now,
      expiresAt: new Date(now.getTime() + (o.ttlMs ?? 15 * MIN)),
      lines: [
        {
          index: 0,
          productId: product.id,
          productVersion: 1,
          variantId: "std",
          mappingId: product.mappingId,
          approvedOfferHash: "zz-hash",
          supplierEnvironment: "test",
          supplierAccountId: "default",
          serviceDate: SERVICE_DATE,
          slotRef: "zz-slot@15:00",
          units: { adult: 2 },
          unitDefinitions: [{ unitId: "adult", label: "Adult", supplierUnit: "adult", price: { aed: 100, inr: 2_500 } }],
          addonIds: [],
          pickup: null,
          chargedMinor: String(total),
          discountAllocMinor: "0",
          taxAllocMinor: "0",
          supplierNetAedMinor: String(net),
          supplierNetUsdMinor: "1400",
          margin: { policyVersion: 1, floorBps: 1_500, grossMarginBps: 2_000, costLines: [], fx: currency === "INR" ? { version: 1, inrPerAed: FX, source: "zz" } : null },
          freeCancellationUntilUtc: null,
          nonRefundableAfterConfirm: true,
          ...o.line,
        },
      ],
    },
  });
  return id;
}

/** A manager's approval of a quote, as part 8 writes it. */
async function approve(fileId: string, quoteId: string, over: Partial<Prisma.DeskSaleApprovalUncheckedCreateInput> = {}): Promise<string> {
  const facts = (await commitModule.readDeskQuote(prisma, quoteId))!;
  const id = uuidv7();
  await prisma.deskSaleApproval.create({
    data: {
      id,
      inquiryId: fileId,
      quoteId,
      draftHash: facts.draftHash,
      currency: facts.currency,
      totalMinor: facts.totalMinor,
      totalAedMinor: facts.totalAedMinor,
      snapshot: commitModule.deskTermsOf(facts) as unknown as Prisma.InputJsonValue,
      approvedBy: manager.id,
      sessionId: manager.sessionId,
      approvedAt: new Date(),
      expiresAt: new Date(Date.now() + 60 * MIN),
      ...over,
    },
  });
  return id;
}

const take = (w: World, fileId: string, quoteId: string, by: DeskStaff = agent, approveOwn = false) => w.checkout.start(by.actor, { fileId, quoteId, approveOwn });
const ordersOf = (fileId: string) =>
  prisma.order.findMany({
    where: { sourceInquiryId: fileId },
    orderBy: { placedAt: "asc" },
    include: { items: true, payments: true, paymentSaga: true, staffAuthorisations: true, deskReview: true, verifications: true },
  });
const auditOf = async (fileId: string) => prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId }, orderBy: { id: "asc" }, select: { action: true, actorId: true, after: true } });
const cancelledRows = async (fileId: string) => (await auditOf(fileId)).filter((r) => r.action === "desk.payment_cancelled");
const expired = (w: World) => w.client.callsOf("sessions.expire").length;
const created = (w: World) => w.client.callsOf("sessions.create").length;

/** The supplier booking of an order's one item, started by the engine on its authorisation. */
async function startBooking(order: Awaited<ReturnType<typeof ordersOf>>[number], state: SupplierBookingState = "queued"): Promise<string> {
  const { supplierId } = await prisma.productSupplierMapping.findUniqueOrThrow({ where: { id: product.mappingId } });
  const id = uuidv7();
  await prisma.supplierBooking.create({
    data: { id, orderId: order.id, orderItemId: order.items[0].id, supplierId, environment: "test", idempotencyKey: `zz-desk:${order.items[0].id}`, clientRef: `ZZDK${id.replace(/-/g, "").slice(-12)}`, state, bookingKind: "live_book", afterReserve: "await_payment", commitBasis: "staff_gateway", tourExternalId: "zz-tour", offerExternalId: "zz-offer", serviceDate: new Date(`${SERVICE_DATE}T00:00:00Z`), adults: 2, guestName: "zz client", expectedNetMinor: BigInt(NET), expectedNetUsdMinor: 1_400n },
  });
  await prisma.staffBookingAuthorisation.update({ where: { id: order.staffAuthorisations[0].id }, data: { consumedAt: new Date(), consumedBySupplierBookingId: id } });
  return id;
}

/** The press is refused with this code, and nothing was made. */
async function refused(press: Promise<unknown>, code: DeskRefusalCode, fileId: string) {
  await expect(press).rejects.toMatchObject({ code });
  expect(await ordersOf(fileId)).toEqual([]);
}
/** A person whose day is still empty. */
async function freshAgent(): Promise<DeskStaff> {
  return deskStaff(run, `commit-day-${staffNo++}`, ["desk_agent"]);
}

describe.skipIf(!dbEnabled)("Desk commit", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchDesk(true);
    prisma = await db();
    commitModule = await import("../desk-commit");
    sagaModule = await import("../../payments/saga");
    authorisations = await import("../../payments/staff-authorisation");
    checkoutModule = await import("../desk-checkout.service");
    agent = await deskStaff(run, "commit-agent", ["desk_agent"]);
    colleague = await deskStaff(run, "commit-colleague", ["desk_agent"]);
    manager = await deskStaff(run, "commit-manager", ["desk_approver"]);
    admin = await deskStaff(run, "commit-admin", ["admin"]);
    product = await deskProduct(run);
  });
  beforeEach(() => {
    h.code.mockReset();
    h.code.mockResolvedValue(undefined);
  });
  afterAll(async () => {
    if (!prisma) return;
    // Payments left open here must not look open to another suite's payment job.
    await prisma.paymentSaga.updateMany({ where: { order: { sourceInquiryId: { in: fileIds } }, state: "session_created" }, data: { state: "failed" } });
    await prisma.order.updateMany({ where: { sourceInquiryId: { in: fileIds }, status: "pending_payment" }, data: { status: "payment_failed" } });
    await retire(run);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  describe("a direct sale", () => {
    it("AED 2,499.99 by an agent: one order, one page, every row, and no cost shown", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId, agent, { total: 249_999, net: 50_000 });
      const result = await take(w, fileId, quoteId);

      const [order, ...rest] = await ordersOf(fileId);
      expect(rest).toEqual([]);
      expect(Object.keys(result).sort()).toEqual(["expiresAt", "orderId", "reference", "url"]);
      expect(result).toMatchObject({ orderId: order.id, reference: order.reference });
      expect(result.url).toMatch(/^https:\/\//);
      expect(order).toMatchObject({ status: "pending_payment", rail: "assisted", paymentCollection: "gateway", currency: "AED", totalAed: 249_999n, leadEmail: null });
      expect(order.items).toMatchObject([{ fulfilmentOrigin: "staff_desk", quoteId, quoteLineIndex: 0, chargedAmountMinor: 249_999n }]);
      expect(order.payments).toMatchObject([{ source: "gateway_verified", method: "card", amountMinor: 249_999n, quoteId, paymentLinkUrl: result.url }]);
      expect(order.paymentSaga).toMatchObject({ state: "session_created", orderItemId: order.items[0].id, paymentId: order.payments[0].id });
      expect(order.staffAuthorisations).toMatchObject([
        { basis: "gateway", paymentId: order.payments[0].id, authorisedBy: agent.id, preparedBy: agent.id, sessionId: agent.sessionId, environment: "test", accountId: "default", mappingId: product.mappingId, approvedOfferHash: "zz-hash", expectedNetAedMinor: 50_000n, expectedNetUsdMinor: 1_400n, orderTotalMinor: 249_999n, orderTotalAedMinor: 249_999n, approvalFromMinor: 250_000n, approvalId: null, payLinkId: null, deliveryChoice: "by_staff" },
      ]);
      expect(order.deskReview).toMatchObject({ kind: "direct" });
      expect(await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).toMatchObject({ status: "used", usedByOrderId: order.id });

      const rows = await auditOf(fileId);
      expect(rows.map((r) => r.action)).toEqual(["desk.payment_opened"]);
      expect(rows[0]).toMatchObject({ actorId: agent.id, after: { orderId: order.id, totalMinor: 249_999, currency: "AED", kind: "direct" } });
      // Who sold on what: enough to find every row again, and the sale limits of that moment.
      expect(rows[0].after).toMatchObject({
        itemIds: [order.items[0].id],
        authorisationIds: [order.staffAuthorisations[0].id],
        sessionId: agent.sessionId,
        limits: { version: expect.stringMatching(/^[0-9a-f]{16}$/), maxTotalAedMinor: 350_000, approvalFromAedMinor: 250_000 },
      });
      expect(JSON.stringify(rows[0].after)).not.toMatch(/net|cost|margin/i);
      // The page returns to the neutral confirmation page.
      expect(JSON.stringify(w.client.callsOf("sessions.create")[0].params)).toContain("/booking/confirmation?result=success");
    });

    it("the item keeps the partial refund steps it was sold with; without them, or with unreadable ones, the snapshot is as before (doc 32)", async () => {
      const w = deskWorld();
      const refundSteps = { v: 1, basis: "slot_start", startUtc: "2030-01-15T11:00:00.000Z", steps: [{ percent: 75, moreThanHours: 48, untilUtc: "2030-01-13T11:00:00.000Z" }, { percent: 50, moreThanHours: 24, untilUtc: "2030-01-14T11:00:00.000Z" }] };
      const terms = { freeCancellationUntilUtc: "2030-01-12T11:00:00.000Z", nonRefundableAfterConfirm: false };
      for (const [line, snapshot] of [
        [{ ...terms, refundSteps }, { ...terms, refundSteps }],
        [terms, terms],
        [{ ...terms, refundSteps: { ...refundSteps, v: 9 } }, terms],
      ]) {
        const fileId = await newFile();
        await take(w, fileId, await quote(w, fileId, agent, { line }));
        expect((await ordersOf(fileId))[0].items[0].cancellationPolicySnapshot).toEqual(snapshot);
      }
    });

    it("works out the total from the lines: a stored total that differs is refused", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await refused(take(w, fileId, await quote(w, fileId, agent, { total: 260_000, storedTotal: 20_000 })), "quote_mismatch", fileId);
    });

    it("sends the ticket by email only to a checked address", async () => {
      const w = deskWorld();
      const email = `zz-${run}@outlyy.test`;
      const checked = { contactChannel: "email", contactHash: sha256Hex(email), contactVerifiedAt: new Date() };

      const open = await newFile(agent, { email });
      await refused(take(w, open, await quote(w, open)), "email_not_checked", open);

      const byStaff = await newFile(agent, { email, file: { deliveryChoice: "by_staff" } });
      await take(w, byStaff, await quote(w, byStaff));
      expect((await ordersOf(byStaff))[0]).toMatchObject({ leadEmail: null, verifications: [], staffAuthorisations: [{ deliveryChoice: "by_staff" }] });

      const byEmail = await newFile(agent, { email, file: checked });
      await take(w, byEmail, await quote(w, byEmail));
      expect((await ordersOf(byEmail))[0]).toMatchObject({ leadEmail: email, verifications: [{ channel: "email", method: "email_code", contactHash: checked.contactHash }], staffAuthorisations: [{ deliveryChoice: "email" }] });
    });

    it("refuses who may not sell, and records a refusal on the file", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      await refused(take(w, fileId, quoteId, colleague), "not_your_file", fileId);
      await expect(w.desk.commit({ actor: { type: "system", id: agent.id, sessionId: agent.sessionId, roles: [], permissions: new Set(["*"]) }, fileId, quoteId, approveOwn: false, payLinkId: null })).rejects.toMatchObject({ status: 401 });
      await expect(w.checkout.start({ ...agent.actor, permissions: new Set(["desk.use"]) }, { fileId, quoteId })).rejects.toMatchObject({ status: 403 });

      w.state.limits!.pilotStaffIds = [colleague.id];
      await refused(take(w, fileId, quoteId), "not_pilot_user", fileId);
      w.state.limits = null;
      await refused(take(w, fileId, quoteId), "limits_missing", fileId);
      w.state.enabled = false;
      await refused(take(w, fileId, quoteId), "desk_off", fileId);
      expect((await auditOf(fileId)).map((r) => (r.after as { code: string }).code)).toEqual(["not_pilot_user", "limits_missing"]);
    });

    it("refuses a name the supplier would refuse, before any payment", async () => {
      const w = deskWorld();
      const fileId = await newFile(agent, { name: "زائر تجريبي" });
      await refused(take(w, fileId, await quote(w, fileId)), "draft_incomplete", fileId);
    });

    it.each([
      ["not_bookable", (w: World): void => void (w.state.bookable = false)],
      ["supplier_paused", (w: World): void => void (w.state.paused = true)],
      ["queue_busy", (w: World): void => void (w.state.queue = false)],
      ["queue_busy", (w: World): void => void (w.state.limits!.maxDeskUncapturedHolds = 0)],
      ["over_cost_limit", (w: World): void => void (w.state.controlCapMinor = NET - 1)],
    ] as const)("%s when the outside world says no (%#)", async (code, change) => {
      const w = deskWorld();
      change(w);
      const fileId = await newFile();
      await refused(take(w, fileId, await quote(w, fileId)), code, fileId);
    });
  });

  describe("limits, on the edge and one step over", () => {
    it("cost of one booking", async () => {
      const w = deskWorld();
      const [at, over] = [await newFile(), await newFile()];
      await take(w, at, await quote(w, at, agent, { total: 100_000, net: 50_000 }));
      await refused(take(w, over, await quote(w, over, agent, { total: 100_000, net: 50_001 })), "over_cost_limit", over);
    });

    it("margin floor on the stored cost", async () => {
      const w = deskWorld();
      const [at, under] = [await newFile(), await newFile()];
      await take(w, at, await quote(w, at, agent, { total: 10_000, net: 8_500 }));
      await refused(take(w, under, await quote(w, under, agent, { total: 10_000, net: 8_501 })), "below_floor", under);
    });

    it("wallet left after the booking; an unknown wallet refuses", async () => {
      const w = deskWorld({ minWalletAfterMinor: 5_000 });
      const [at, under] = [await newFile(), await newFile()];
      w.state.fundsMinor = 15_000n;
      await take(w, at, await quote(w, at));
      w.state.fundsMinor = 14_999n;
      await refused(take(w, under, await quote(w, under)), "wallet_low", under);
      w.state.fundsMinor = null;
      await refused(take(w, under, await quote(w, under)), "wallet_low", under);
    });

    it("AED 3,500 for one sale, for a manager too", async () => {
      const w = deskWorld();
      const [at, over] = [await newFile(manager), await newFile(manager)];
      await take(w, at, await quote(w, at, manager, { total: 350_000 }), manager, true);
      await refused(take(w, over, await quote(w, over, manager, { total: 350_001 }), manager, true), "over_desk_limit", over);
    });

    it("cost per person per day: a cancelled payment frees its share, a live link holds its own", async () => {
      const seller = await freshAgent();
      const w = deskWorld({ maxNetPerStaffPerDayMinor: 2 * NET, pilotStaffIds: [seller.id] });
      const [a, b, c] = [await newFile(seller), await newFile(seller), await newFile(seller)];
      await take(w, a, await quote(w, a, seller), seller);
      await take(w, b, await quote(w, b, seller), seller);
      await refused(take(w, c, await quote(w, c, seller), seller), "over_daily_limit", c);

      await w.checkout.cancelPayment(seller.actor, b);
      expect(await commitModule.dailyCommittedNet(prisma, seller.id, new Date())).toBe(BigInt(NET));
      const linkId = await deskLink(seller, b, { reservedNetAedMinor: BigInt(NET) });
      expect(await commitModule.dailyCommittedNet(prisma, seller.id, new Date())).toBe(BigInt(2 * NET));
      expect(await commitModule.dailyCommittedNet(prisma, seller.id, new Date(), { exceptPayLinkId: linkId })).toBe(BigInt(NET));
      await refused(take(w, c, await quote(w, c, seller), seller), "over_daily_limit", c);
      // Tomorrow the sales are gone; the link still holds until it ends.
      expect(await commitModule.dailyCommittedNet(prisma, seller.id, new Date(Date.now() + 86_400_000))).toBe(0n);
    });

    it("two sales at the same moment cannot both take the last of the day", async () => {
      const seller = await freshAgent();
      const w = deskWorld({ maxNetPerStaffPerDayMinor: NET, pilotStaffIds: [seller.id] });
      const files = [await newFile(seller), await newFile(seller)];
      const quotes = [await quote(w, files[0], seller), await quote(w, files[1], seller)];
      const results = await Promise.allSettled(files.map((f, i) => take(w, f, quotes[i], seller)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "over_daily_limit" } });
      expect([...(await ordersOf(files[0])), ...(await ordersOf(files[1]))]).toHaveLength(1);
    });
  });

  describe("approval", () => {
    it("from AED 2,500.00 a manager approves first; the approval is spent by the order", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId, agent, { total: 250_000 });
      await refused(take(w, fileId, quoteId), "needs_approval", fileId);

      const approvalId = await approve(fileId, quoteId);
      await take(w, fileId, quoteId);
      const [order] = await ordersOf(fileId);
      expect(order).toMatchObject({ deskReview: { kind: "approved" }, staffAuthorisations: [{ approvalId, authorisedBy: agent.id }] });
      expect(await prisma.deskSaleApproval.findUniqueOrThrow({ where: { id: approvalId } })).toMatchObject({ usedOrderId: order.id });
    });

    it("a manager who sells on the approval they gave is reviewed as their own approver", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await approve(fileId, await quote(w, fileId, agent, { total: 260_000 }));
      await take(w, fileId, await quote(w, fileId, manager, { total: 260_000 }), manager);
      expect((await ordersOf(fileId))[0]).toMatchObject({ deskReview: { kind: "self_approved" } });
    });

    it("survives an equal new check, also one the manager made", async () => {
      const w = deskWorld();
      const [a, b] = [await newFile(), await newFile()];
      await approve(a, await quote(w, a, agent, { total: 260_000 }));
      await take(w, a, await quote(w, a, agent, { total: 260_000, line: { slotRef: "zz-new-id@15:00" } }));

      const managers = await quote(w, b, manager, { total: 260_000 });
      await refused(take(w, b, managers), "quote_mismatch", b);
      await approve(b, managers);
      await take(w, b, managers);
      expect(await ordersOf(b)).toHaveLength(1);
    });

    it.each([
      ["a higher price", { total: 260_100 }],
      ["a lower price", { total: 259_900 }],
      ["another start", { line: { slotRef: "zz-slot@15:30" } }],
      ["other supplier terms", { line: { approvedOfferHash: "zz-other" } }],
      ["a shorter free cancellation", { line: { freeCancellationUntilUtc: "2030-01-13T11:00:00.000Z", nonRefundableAfterConfirm: false } }],
      ["no cancellation any more", { line: { freeCancellationUntilUtc: null, nonRefundableAfterConfirm: true } }],
    ] as [string, QuoteOptions][])("ends with %s", async (_name, change) => {
      const w = deskWorld();
      const fileId = await newFile();
      const line = { freeCancellationUntilUtc: "2030-01-14T11:00:00.000Z", nonRefundableAfterConfirm: false };
      await approve(fileId, await quote(w, fileId, agent, { total: 260_000, line }));
      await refused(take(w, fileId, await quote(w, fileId, agent, { total: 260_000, ...change, line: { ...line, ...change.line } })), "approval_changed", fileId);
    });

    it("holds for better refund terms, and the order stores the better ones (doc 32)", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await approve(fileId, await quote(w, fileId, agent, { total: 260_000 }));
      const line = { freeCancellationUntilUtc: "2030-01-14T11:00:00.000Z", nonRefundableAfterConfirm: false };
      const { orderId } = await take(w, fileId, await quote(w, fileId, agent, { total: 260_000, line }));
      expect((await prisma.orderItem.findFirstOrThrow({ where: { orderId } })).cancellationPolicySnapshot).toEqual(line);
    });

    it("a new total under the limit sells directly", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const approvalId = await approve(fileId, await quote(w, fileId, agent, { total: 260_000 }));
      await take(w, fileId, await quote(w, fileId, agent, { total: 249_999 }));
      expect((await ordersOf(fileId))[0]).toMatchObject({ deskReview: { kind: "direct" }, staffAuthorisations: [{ approvalId: null }] });
      expect(await prisma.deskSaleApproval.findUniqueOrThrow({ where: { id: approvalId } })).toMatchObject({ usedOrderId: null });
    });

    it("a new check that takes the total from under the limit to the limit needs a manager", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const before = await quote(w, fileId, agent, { total: 249_999 });
      const after = await quote(w, fileId, agent, { total: 250_000 });
      // As the price check leaves them: one live quote per booking.
      await prisma.quote.update({ where: { id: before }, data: { status: "superseded" } });
      await refused(take(w, fileId, after), "needs_approval", fileId);
      // The cheaper price is gone, so it is no way round.
      await refused(take(w, fileId, before), "quote_expired", fileId);
      await approve(fileId, after);
      await take(w, fileId, after);
      expect((await ordersOf(fileId))[0]).toMatchObject({ totalAed: 250_000n, deskReview: { kind: "approved" } });
    });

    it("is refused when expired, withdrawn, for another file, or given by someone who may not approve any more", async () => {
      const w = deskWorld();
      const gone = await deskStaff(run, "commit-gone", ["desk_approver"]);
      const [old, withdrawn, other, disabled] = [await newFile(), await newFile(), await newFile(), await newFile()];
      const q = async (f: string) => quote(w, f, agent, { total: 260_000 });

      const oldQuote = await q(old);
      await approve(old, oldQuote, { approvedAt: new Date(Date.now() - 120 * MIN), expiresAt: new Date(Date.now() - 60 * MIN) });
      await refused(take(w, old, oldQuote), "approval_ended", old);

      const withdrawnQuote = await q(withdrawn);
      await approve(withdrawn, withdrawnQuote, { withdrawnAt: new Date(), withdrawnBy: manager.id });
      await refused(take(w, withdrawn, withdrawnQuote), "approval_ended", withdrawn);

      await refused(take(w, other, await q(other)), "needs_approval", other);
      await refused(take(w, other, withdrawnQuote), "quote_mismatch", other);

      const disabledQuote = await q(disabled);
      await approve(disabled, disabledQuote, { approvedBy: gone.id, sessionId: gone.sessionId });
      await prisma.adminUser.update({ where: { id: gone.id }, data: { status: "suspended" } });
      await refused(take(w, disabled, disabledQuote), "approval_ended", disabled);
    });

    it("does not cover an edited draft, and is not used twice", async () => {
      const w = deskWorld();
      const [edited, twice] = [await newFile(), await newFile()];
      const editedQuote = await quote(w, edited, agent, { total: 260_000 });
      await approve(edited, editedQuote);
      await prisma.deskFile.update({ where: { inquiryId: edited }, data: { draft: draftOf(product, { units: { adult: 3 } }) as unknown as Prisma.InputJsonValue } });
      await refused(take(w, edited, editedQuote), "quote_mismatch", edited);

      const first = await quote(w, twice, agent, { total: 260_000 });
      await approve(twice, first);
      await take(w, twice, first);
      expect(await w.checkout.cancelPayment(agent.actor, twice)).toEqual({ result: "cancelled" });
      await expect(take(w, twice, await quote(w, twice, agent, { total: 260_000 }))).rejects.toMatchObject({ code: "approval_ended" });
      expect(await ordersOf(twice)).toHaveLength(1);
    });

    it("gives one order under parallel presses, and the same page to both", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId, agent, { total: 260_000 });
      await approve(fileId, quoteId);
      const [a, b] = await Promise.all([take(w, fileId, quoteId), take(w, fileId, quoteId)]);
      expect(a).toEqual(b);
      expect(await ordersOf(fileId)).toHaveLength(1);
      expect(await take(w, fileId, quoteId)).toEqual(a);
      // A manager who opens the booking sees that page too.
      expect(await take(w, fileId, quoteId, manager)).toEqual(a);
    });
  });

  describe("a manager's own sale", () => {
    it("is one press, recorded as self-approved", async () => {
      const w = deskWorld();
      const fileId = await newFile(manager);
      const quoteId = await quote(w, fileId, manager, { total: 260_000 });
      await refused(take(w, fileId, quoteId, manager), "needs_approval", fileId);
      await take(w, fileId, quoteId, manager, true);

      const [order] = await ordersOf(fileId);
      expect(order.deskReview).toMatchObject({ kind: "self_approved" });
      expect(await prisma.deskSaleApproval.findMany({ where: { inquiryId: fileId } })).toMatchObject([{ selfApproved: true, approvedBy: manager.id, quoteId, totalMinor: 260_000n, usedOrderId: order.id }]);
      expect((await auditOf(fileId)).map((r) => r.action)).toEqual(["desk.payment_refused", "desk.sale_self_approved", "desk.payment_opened"]);
    });

    it("is not for an agent", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await expect(take(w, fileId, await quote(w, fileId, agent, { total: 260_000 }), agent, true)).rejects.toMatchObject({ status: 403 });
      expect(await ordersOf(fileId)).toEqual([]);
    });

    it("waits for an open request, and for a look at what changed", async () => {
      const w = deskWorld();
      const asked = await newFile(agent, { file: { approvalRequestedAt: new Date(), approvalRequestedBy: agent.id } });
      await refused(take(w, asked, await quote(w, asked, manager, { total: 260_000 }), manager, true), "approval_request_open", asked);

      const changed = await newFile(manager);
      const seen = (await commitModule.readDeskQuote(prisma, await quote(w, changed, manager, { total: 255_000 })))!;
      await prisma.deskFile.update({ where: { inquiryId: changed }, data: { approvalBaseline: commitModule.deskTermsOf(seen) as unknown as Prisma.InputJsonValue } });
      const now = await quote(w, changed, manager, { total: 260_000 });
      await refused(take(w, changed, now, manager, true), "change_not_reviewed", changed);
      await prisma.deskFile.update({ where: { inquiryId: changed }, data: { changeReviewedQuoteId: now, changeReviewedBy: manager.id, changeReviewedAt: new Date() } });
      await take(w, changed, now, manager, true);
      expect(await ordersOf(changed)).toHaveLength(1);
    });
  });

  describe("one open payment", () => {
    it("refuses a second one, in the service and in the database", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await take(w, fileId, await quote(w, fileId));
      await expect(take(w, fileId, await quote(w, fileId))).rejects.toMatchObject({ code: "payment_open" });
      await expect(deskOrder(run, fileId, "pending_payment")).rejects.toThrow();
      expect(await ordersOf(fileId)).toHaveLength(1);
      expect(created(w)).toBe(1);
    });

    it("sells nothing on a lead that became an order on the old form", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      const old = await deskOrder(run, fileId, "paid");
      await prisma.order.update({ where: { id: old }, data: { paymentCollection: "manual_link" } });
      await prisma.inquiry.update({ where: { id: fileId }, data: { status: "won", convertedOrderId: old } });
      await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("already order") });
      expect(created(w)).toBe(0);
    });

    it("cancel closes the page at the provider, says so honestly, and frees the booking", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      await take(w, fileId, quoteId);
      // The switch stops new sales. It must not trap this one.
      w.state.enabled = false;
      expect(await w.checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "cancelled" });
      expect(expired(w)).toBe(1);
      expect((await ordersOf(fileId))[0]).toMatchObject({ status: "payment_failed", staffAuthorisations: [{ revokeReason: "payment_cancelled", revokedBy: agent.id }] });
      expect((await auditOf(fileId)).map((r) => r.action)).toContain("desk.payment_cancel_requested");
      expect(await w.checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "cancelled" });
      const [{ id: orderId }] = await ordersOf(fileId);
      expect(await cancelledRows(fileId)).toEqual([{ action: "desk.payment_cancelled", actorId: agent.id, after: { orderId } }]);

      w.state.enabled = true;
      await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ code: "quote_expired" });
      await take(w, fileId, await quote(w, fileId));
      expect(await ordersOf(fileId)).toHaveLength(2);
    });

    it("says closing while the provider does not answer, and takes no other money until it does", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      await take(w, fileId, quoteId);
      w.client.fail("sessions.expire", stripeError.connection());
      expect(await w.checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "closing" });
      expect(await cancelledRows(fileId)).toEqual([]);
      await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ code: "payment_unsettled" });
      await expect(take(w, fileId, await quote(w, fileId))).rejects.toMatchObject({ code: "payment_unsettled" });
      expect(await w.checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "cancelled" });
      expect((await auditOf(fileId)).filter((r) => r.action === "desk.payment_cancel_requested")).toHaveLength(1);
      expect(await cancelledRows(fileId)).toHaveLength(1);
    });

    it("a client who paid a moment before the cancel is never charged", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await take(w, fileId, await quote(w, fileId));
      w.client.pay((await ordersOf(fileId))[0].payments[0].providerOrderId!);
      const { result } = await w.checkout.cancelPayment(agent.actor, fileId);
      expect(w.client.callsOf("pi.capture")).toHaveLength(0);
      const [order] = await ordersOf(fileId);
      if (result === "cancelled") expect(order.status).toBe("payment_failed");
      expect(await prisma.supplierBooking.count({ where: { orderId: order.id } })).toBe(0);
    });

    it("too late once the booking has started: nothing is revoked, and the attempt is on record", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      await take(w, fileId, await quote(w, fileId));
      await startBooking((await ordersOf(fileId))[0]);

      await expect(w.checkout.cancelPayment(agent.actor, fileId)).rejects.toMatchObject({ code: "cancel_too_late" });
      expect((await ordersOf(fileId))[0]).toMatchObject({ status: "pending_payment", staffAuthorisations: [{ revokedAt: null }] });
      expect((await auditOf(fileId)).map((r) => r.action)).toContain("desk.authorisation_revoke_refused");
      expect(expired(w)).toBe(0);
    });

    it("cancelled while the provider was still answering: the page is closed and never shown", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      w.stripe.beforeAnswer = async () => expect(await w.checkout.cancelPayment(agent.actor, fileId)).toEqual({ result: "closing" });
      await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ code: "payment_unsettled" });
      expect(expired(w)).toBeGreaterThan(0);
      expect((await ordersOf(fileId))[0].status).toBe("payment_failed");
      expect(await cancelledRows(fileId)).toHaveLength(1);
    });

    it("after payment: in progress while the booking is being made, sold once it is done", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      await take(w, fileId, quoteId);
      const [{ id: orderId }] = await ordersOf(fileId);
      const every = async (code: DeskRefusalCode) => {
        await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ code });
        await expect(take(w, fileId, await quote(w, fileId))).rejects.toMatchObject({ code });
        await expect(w.checkout.cancelPayment(agent.actor, fileId)).rejects.toMatchObject({ code });
      };
      await prisma.paymentSaga.update({ where: { orderId }, data: { state: "captured" } });
      await prisma.order.update({ where: { id: orderId }, data: { status: "paid", paidAt: new Date() } });
      await every("cancel_too_late");
      await prisma.paymentSaga.update({ where: { orderId }, data: { state: "fulfilled" } });
      for (const status of ["confirmed", "completed"] as const) {
        await prisma.order.update({ where: { id: orderId }, data: { status } });
        await every("already_sold");
      }
      expect(await ordersOf(fileId)).toHaveLength(1);
      expect(created(w)).toBe(1);
      expect(await cancelledRows(fileId)).toEqual([]);
    });

    it("an open link blocks a payment at the desk, and is cancelled as a link", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const linkId = await deskLink(agent, fileId);
      await refused(take(w, fileId, await quote(w, fileId)), "link_open", fileId);
      await expect(w.checkout.cancelPayment(agent.actor, fileId)).rejects.toMatchObject({ code: "link_open" });
      expect(await w.desk.cancelOpenDeskOrder(agent.actor, fileId)).toEqual({ result: "cancelled" });

      // Past its time it blocks nothing: the next press closes it.
      w.clock.advance(61 * MIN);
      await take(w, fileId, await quote(w, fileId));
      expect(await prisma.deskPayLink.findUniqueOrThrow({ where: { id: linkId } })).toMatchObject({ closeReason: "expired", tokenCiphertext: null, closedBy: null });
    });
  });

  describe("expired quotes and repeated clicks", () => {
    it("needs two minutes to pay, and this file's own quote", async () => {
      const w = deskWorld();
      const [a, b] = [await newFile(), await newFile()];
      await refused(take(w, a, await quote(w, a, agent, { ttlMs: 2 * MIN - 1_000 })), "quote_expired", a);
      await refused(take(w, a, await quote(w, b)), "quote_mismatch", a);
      await refused(take(w, a, await quote(w, a, colleague)), "quote_mismatch", a);
      await refused(take(w, a, uuidv7()), "quote_mismatch", a);
      const old = await quote(w, a);
      await prisma.quote.update({ where: { id: old }, data: { status: "superseded" } });
      await refused(take(w, a, old), "quote_expired", a);
    });

    it("a page the provider did not answer for: the same press finds the same order", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      w.client.fail("sessions.create", stripeError.connection());
      await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ code: "payment_page_unavailable" });
      const [order] = await ordersOf(fileId);
      expect(order.status).toBe("pending_payment");
      expect(await take(w, fileId, quoteId)).toMatchObject({ orderId: order.id, reference: order.reference });
      const keys = w.client.callsOf("sessions.create").map((c) => c.options?.idempotencyKey);
      expect(keys).toEqual([`pay:${order.id}:1`, `pay:${order.id}:1`]);
      expect(await ordersOf(fileId)).toHaveLength(1);
    });

    it("a page the provider refused ends that order, and a new check can be paid", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      w.client.fail("sessions.create", stripeError.invalid("parameter_invalid_integer"));
      await expect(take(w, fileId, await quote(w, fileId))).rejects.toMatchObject({ code: "payment_page_unavailable" });
      expect((await ordersOf(fileId))[0]).toMatchObject({ status: "payment_failed", paymentSaga: { state: "failed" }, payments: [{ status: "failed" }] });
      await take(w, fileId, await quote(w, fileId));
      expect(await ordersOf(fileId)).toHaveLength(2);
    });

    it("does not hand out a page in its last two minutes", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId);
      await take(w, fileId, quoteId);
      w.clock.advance(13 * MIN + 1_000);
      await expect(take(w, fileId, quoteId)).rejects.toMatchObject({ code: "quote_expired" });
    });
  });

  describe("a client's press on a link", () => {
    const hash = () => commitModule.draftHashOf(draftOf(product));
    const press = (w: World, fileId: string, quoteId: string, payLinkId: string, by: DeskStaff = agent) => w.desk.commit({ actor: by.actor, fileId, quoteId, approveOwn: false, payLinkId });
    /** A link of AED 2,600 on this manager's approval, which it uses up. */
    const approvedLink = async (fileId: string, quoteId: string, by: DeskStaff) => {
      const approvalId = await approve(fileId, quoteId, { approvedBy: by.id, sessionId: by.sessionId });
      const linkId = await deskLink(agent, fileId, { draftHash: hash(), totalMinor: 260_000n, totalAedMinor: 260_000n, approvalId });
      await prisma.deskSaleApproval.update({ where: { id: approvalId }, data: { usedPayLinkId: linkId } });
      return { approvalId, linkId };
    };

    it("sells in the issuer's name, once, also after a handover", async () => {
      const w = deskWorld();
      // The issuer is not the file's preparer any more: the link itself is their right to sell.
      const fileId = await newFile(colleague, { email: `zz-${run}@outlyy.test` });
      const linkId = await deskLink(agent, fileId, { draftHash: hash() });
      const quoteId = await quote(w, fileId);
      const page = await press(w, fileId, quoteId, linkId);
      expect(await press(w, fileId, quoteId, linkId)).toEqual(page);

      const orders = await ordersOf(fileId);
      expect(orders).toMatchObject([{ leadEmail: null, staffAuthorisations: [{ payLinkId: linkId, authorisedBy: agent.id, preparedBy: colleague.id, deliveryChoice: "by_staff" }] }]);
      expect((await auditOf(fileId)).at(-1)).toMatchObject({ action: "desk.payment_opened", after: { linkId, pressedBy: "client", issuedBy: agent.id } });
      const params = JSON.stringify(w.client.callsOf("sessions.create")[0].params);
      expect(params).toContain("/pay?result=success");
      expect(params).not.toContain("token");
      // The desk does not get the client's page.
      await expect(take(w, fileId, quoteId, colleague)).rejects.toMatchObject({ code: "payment_open" });
    });

    it("is refused when the link ended, its price moved, or its issuer left the pilot; the link stays as it is", async () => {
      const w = deskWorld();
      const [closed, moved, left] = [await newFile(), await newFile(), await newFile()];
      const closedLink = await deskLink(agent, closed, { draftHash: hash(), closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" });
      await refused(press(w, closed, await quote(w, closed), closedLink), "quote_mismatch", closed);

      const movedLink = await deskLink(agent, moved, { draftHash: hash() });
      await refused(press(w, moved, await quote(w, moved, agent, { total: 20_100 }), movedLink), "price_changed", moved);
      await refused(press(w, moved, await quote(w, moved, colleague), movedLink, colleague), "file_not_found", moved);

      const leftLink = await deskLink(agent, left, { draftHash: hash() });
      const quoteId = await quote(w, left);
      w.state.links = false;
      await refused(press(w, left, quoteId, leftLink), "links_off", left);
      w.state.links = true;
      w.state.limits!.pilotStaffIds = [colleague.id];
      await refused(press(w, left, quoteId, leftLink), "not_pilot_user", left);
      expect(await prisma.deskPayLink.findUniqueOrThrow({ where: { id: leftLink } })).toMatchObject({ closedAt: null });
    });

    it("on an approval: only while its approver may still approve", async () => {
      const w = deskWorld();
      const boss = await deskStaff(run, "commit-boss", ["desk_approver"]);
      const fileId = await newFile();
      const quoteId = await quote(w, fileId, agent, { total: 260_000 });
      const { approvalId, linkId } = await approvedLink(fileId, quoteId, boss);

      await prisma.adminUser.update({ where: { id: boss.id }, data: { status: "suspended" } });
      await refused(press(w, fileId, quoteId, linkId), "approval_ended", fileId);
      expect(created(w)).toBe(0);

      await prisma.adminUser.update({ where: { id: boss.id }, data: { status: "active" } });
      await press(w, fileId, quoteId, linkId);
      expect((await ordersOf(fileId))[0]).toMatchObject({ deskReview: { kind: "approved" }, staffAuthorisations: [{ approvalId, payLinkId: linkId }] });
    });

    it("an approval that a link used is spent: the desk needs a new one", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId, agent, { total: 260_000 });
      const { linkId } = await approvedLink(fileId, quoteId, manager);
      await prisma.deskPayLink.update({ where: { id: linkId }, data: { closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" } });
      await refused(take(w, fileId, quoteId), "needs_approval", fileId);
    });

    it("INR: never at the desk, on a link only when switched on, with the link's own rate and value", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const inr: QuoteOptions = { currency: "INR", total: 500_000 };
      await refused(take(w, fileId, await quote(w, fileId, agent, inr)), "currency_off", fileId);

      const linkId = await deskLink(agent, fileId, { draftHash: hash(), currency: "INR", rail: "inr_pacb", totalMinor: 500_000n, totalAedMinor: 20_000n, fxInrPerAed: FX, fxVersion: 1, fxRecordedAt: new Date() });
      const quoteId = await quote(w, fileId, agent, inr);
      await refused(press(w, fileId, quoteId, linkId), "currency_off", fileId);
      w.state.limits!.linkCurrencies = ["AED", "INR"];
      await press(w, fileId, quoteId, linkId);
      expect((await ordersOf(fileId))[0]).toMatchObject({ currency: "INR", totalInr: 500_000n, staffAuthorisations: [{ sellCurrency: "INR", orderTotalMinor: 500_000n, orderTotalAedMinor: 20_000n, fxInrPerAed: FX }] });

      const low = await newFile();
      const lowLink = await deskLink(agent, low, { draftHash: hash(), currency: "INR", rail: "inr_pacb", totalMinor: 250_000n, totalAedMinor: 20_000n, fxInrPerAed: FX, fxVersion: 1, fxRecordedAt: new Date() });
      await refused(press(w, low, await quote(w, low, agent, { currency: "INR", total: 250_000, net: 8_501 }), lowLink), "below_floor", low);
    });

    it("INR without a usable rate has no value, so there is no quote to sell", async () => {
      const w = deskWorld();
      const fileId = await newFile();
      const quoteId = await quote(w, fileId, agent, { currency: "INR", total: 500_000, line: { margin: { policyVersion: 1, floorBps: 1_500, grossMarginBps: 2_000, costLines: [], fx: null } } });
      expect(await commitModule.readDeskQuote(prisma, quoteId)).toBeNull();
    });
  });

  describe("closing a stopped order by hand", () => {
    async function stopped(w: World, over: { attention?: Date | null; refunded?: boolean } = {}) {
      const fileId = await newFile();
      await take(w, fileId, await quote(w, fileId));
      const [order] = await ordersOf(fileId);
      await prisma.paymentSaga.update({ where: { orderId: order.id }, data: { state: "attention", attentionRequiredAt: over.attention ?? null } });
      if (over.refunded) await prisma.payment.update({ where: { id: order.payments[0].id }, data: { status: "refunded", capturedMinor: 20_000n, refundedMinor: 20_000n } });
      return { fileId, orderId: order.id };
    }

    it("an admin with a code closes it, with the Desk switched off too, and the client can book again", async () => {
      const w = deskWorld();
      const { fileId, orderId } = await stopped(w);
      await expect(take(w, fileId, await quote(w, fileId))).rejects.toMatchObject({ code: "payment_unsettled" });
      w.state.enabled = false;
      await w.checkout.closeOrder(admin.actor, orderId, "zz-code");
      expect(h.code).toHaveBeenCalledWith(admin.actor, "zz-code");
      expect((await ordersOf(fileId))[0]).toMatchObject({ status: "cancelled", items: [{ status: "cancelled" }], staffAuthorisations: [{ revokeReason: "order_closed" }] });
      expect((await auditOf(fileId)).at(-1)).toMatchObject({ action: "desk.order_closed", actorId: admin.id, after: { orderId, status: "cancelled" } });
      w.state.enabled = true;
      await take(w, fileId, await quote(w, fileId));
    });

    it("writes refunded when the payment shows the full refund", async () => {
      const w = deskWorld();
      const { fileId, orderId } = await stopped(w, { refunded: true });
      await w.checkout.closeOrder(admin.actor, orderId, "zz-code");
      expect((await ordersOf(fileId))[0].status).toBe("refunded");
    });

    it("refuses while the client's money is with us", async () => {
      const w = deskWorld();
      const { fileId, orderId } = await stopped(w);
      const [{ payments }] = await ordersOf(fileId);
      await prisma.payment.update({ where: { id: payments[0].id }, data: { status: "captured", capturedMinor: 20_000n } });
      await expect(w.checkout.closeOrder(admin.actor, orderId, "zz-code")).rejects.toMatchObject({ status: 409 });
      expect((await ordersOf(fileId))[0].status).toBe("pending_payment");
      expect(h.code).not.toHaveBeenCalled();
    });

    it.each(["reserving", "awaiting_payment", "confirmed", "outcome_unknown", "manual_review"] as const)("refuses while the supplier booking is %s, and closes once it is known to have ended", async (state) => {
      const w = deskWorld();
      const { fileId, orderId } = await stopped(w);
      const bookingId = await startBooking((await ordersOf(fileId))[0], state);
      await expect(w.checkout.closeOrder(admin.actor, orderId, "zz-code")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("supplier booking") });
      expect((await ordersOf(fileId))[0]).toMatchObject({ status: "pending_payment", items: [{ status: "pending" }], staffAuthorisations: [{ revokedAt: null }] });
      expect((await auditOf(fileId)).map((r) => r.action)).not.toContain("desk.order_closed");
      // The refusal comes before the code, so none is used up.
      expect(h.code).not.toHaveBeenCalled();

      await prisma.supplierBooking.update({ where: { id: bookingId }, data: { state: "rejected" } });
      await w.checkout.closeOrder(admin.actor, orderId, "zz-code");
      expect((await ordersOf(fileId))[0].status).toBe("cancelled");
    });

    it("refuses a manager, a wrong code, an uncleared flag and a live payment, and asks for no code it does not need", async () => {
      const w = deskWorld();
      const { fileId, orderId } = await stopped(w);
      await expect(w.checkout.closeOrder(manager.actor, orderId, "zz-code")).rejects.toMatchObject({ status: 403 });
      const flagged = await stopped(w, { attention: new Date() });
      await expect(w.checkout.closeOrder(admin.actor, flagged.orderId, "zz-code")).rejects.toMatchObject({ status: 409 });
      const live = await newFile();
      const { orderId: liveOrder } = await take(w, live, await quote(w, live));
      await expect(w.checkout.closeOrder(admin.actor, liveOrder, "zz-code")).rejects.toMatchObject({ status: 409 });
      await expect(w.checkout.closeOrder(admin.actor, "not-an-id", "zz-code")).rejects.toMatchObject({ status: 404 });
      expect(h.code).not.toHaveBeenCalled();

      h.code.mockRejectedValueOnce(new Error("zz wrong code"));
      await expect(w.checkout.closeOrder(admin.actor, orderId, "zz-wrong")).rejects.toThrow("zz wrong code");
      expect((await ordersOf(fileId))[0].status).toBe("pending_payment");
    });
  });
});
