import { createHash, randomBytes } from "node:crypto";
import type { Prisma as P } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStaff, dbEnabled, runId, type StaffFixture } from "../../__tests__/helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "../../__tests__/helpers/target-guard";
import { runBookingTick } from "../../jobs/booking-tick";
import type { Actor } from "../../lib/actor";
import { env, resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { STAFF_DESK_LIMITS_KEY, type DeskLimits } from "../../staffdesk/contracts";
import type { SagaNotifier } from "../contracts";
import { createGatewayRegistry } from "../registry";
import type { PaymentSagaService } from "../saga";
import { StripeGateway } from "../stripe/stripe-gateway";
import { cleanupB3, Clock, quoteFixture, SERVICE_DATE, TRAVELLER_PHONE, type Harness } from "./_b3-harness";
import { FakeStripe, testConfig } from "./_stripe-fake";
import { ScriptedTravelDesk } from "./_traveldesk-fake";

/**
 * A client who paid is always served (doc 31 §2.18, §2.21): with every Desk switch off, no pilot
 * person left and new payments stopped, and with the payment webhook lost, the scheduled booking
 * job alone takes a paid Desk order to confirmed.
 *
 * Everything between the job and the two providers is real: `runBookingTick`, the payment inbox and
 * saga, the engine seam, the booking engine as the scheduled run calls it (`paid_only`) and the
 * TravelDesk adapter. Stripe and TravelDesk are in memory. Synthetic amounts: AED 100 charged, net 50.
 */

type Prisma = typeof import("../../lib/db").prisma;

const MIN = 60_000;
const OFFER = 778_301;
const OFFER_HASH = "c".repeat(64);
const NET = 5_000n;

/** Valid, so the engine can read the wallet amount to keep, and closed to every new sale. */
const CLOSED: DeskLimits = {
  maxOrderSellAedMinor: 350_000,
  approvalFromTotalAedMinor: 250_000,
  maxNetPerBookingMinor: 300_000,
  maxNetPerStaffPerDayMinor: 5_000_000,
  minWalletAfterMinor: 0,
  maxItemsPerOrder: 1,
  maxDeskUncapturedHolds: 0,
  maxDeskRiskyPaymentsPer15Min: 0,
  staffReadsPerMinute: 0,
  pilotStaffIds: [],
  linkCurrencies: ["AED"],
  linkMaxHours: 24,
};

describe.skipIf(!dbEnabled)("a paid Desk order finishes from the scheduled job alone (disposable database)", () => {
  let prisma: Prisma;
  let staff: StaffFixture;
  let actor: Actor;
  let limitsBefore: P.JsonValue | undefined;
  const run = runId();
  const code = `zz-b3-td-${uuidv7().slice(-12)}`;
  let supplierId: string;
  const envBefore = { desk: process.env.STAFF_DESK_ENABLED, links: process.env.STAFF_DESK_LINKS_ENABLED };

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    await assertDisposableDbLive(prisma);
    await cleanupB3(prisma);

    process.env.STAFF_DESK_ENABLED = "false";
    process.env.STAFF_DESK_LINKS_ENABLED = "false";
    resetEnvCache();
    limitsBefore = (await prisma.setting.findUnique({ where: { key: STAFF_DESK_LIMITS_KEY } }))?.value;
    const value = CLOSED as unknown as P.InputJsonValue;
    await prisma.setting.upsert({ where: { key: STAFF_DESK_LIMITS_KEY }, create: { key: STAFF_DESK_LIMITS_KEY, value }, update: { value } });

    staff = await createStaff(run, "desk-finish", ["desk_agent"]);
    actor = { type: "agent", id: staff.id, roles: ["desk_agent"], permissions: new Set(["desk.use", "desk.commit"]) };

    supplierId = uuidv7();
    await prisma.supplier.create({ data: { id: supplierId, code, name: "zz-b3 TravelDesk (desk finish)", source: "api", adapter: "traveldesk" } });
    const { storedOffer, storedSlot } = await import("../../suppliers/__tests__/fixtures/traveldesk-terms");
    await prisma.supplierCatalogueItem.create({
      data: {
        id: uuidv7(),
        supplierId,
        environment: "test",
        kind: "offer",
        externalId: String(OFFER),
        parentExternalId: "1",
        name: "zz-b3 desk finish offer",
        bookingKind: "live_book",
        payload: storedOffer({ offerId: OFFER, tourId: 1, timeSlots: [storedSlot({ timeSlotId: 9, startMinutes: 1260, endMinutes: 1365 })] }) as never,
        payloadHash: "x",
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    for (const [key, was] of [["STAFF_DESK_ENABLED", envBefore.desk], ["STAFF_DESK_LINKS_ENABLED", envBefore.links]] as const) {
      if (was === undefined) delete process.env[key];
      else process.env[key] = was;
    }
    resetEnvCache();
    await prisma.setting.deleteMany({ where: { OR: [{ key: STAFF_DESK_LIMITS_KEY }, { key: { startsWith: `supplier_budget.${code}.` } }] } });
    if (limitsBefore !== undefined && limitsBefore !== null) await prisma.setting.create({ data: { key: STAFF_DESK_LIMITS_KEY, value: limitsBefore as P.InputJsonValue } });
    await cleanupB3(prisma);
    if (supplierId) await prisma.supplierAccountLease.deleteMany({ where: { supplierId } });
    // Links and authorisations are append-only and name this person, so the row stays, without access.
    if (staff) {
      await prisma.deskPayLink.updateMany({ where: { issuedBy: staff.id, closedAt: null }, data: { closedAt: new Date(), closeReason: "expired" } });
      await prisma.adminUser.update({ where: { id: staff.id }, data: { status: "suspended" } });
    }
  });

  /** The scheduled job over one Stripe account and one TravelDesk, wired as wiring.ts and the job do it. */
  async function world() {
    const clock = new Clock();
    const now = clock.now;
    const client = new FakeStripe(now);
    const stripe = new StripeGateway({ config: testConfig({ rails: ["aed_card"] }), client, now });
    const gateways = createGatewayRegistry([stripe], { production: false });
    const td = new ScriptedTravelDesk(now);

    const { createPaymentSaga, dbBookingStateReader } = await import("../saga");
    const { createPaymentInbox, runPaymentsTick } = await import("../inbox");
    const { dbPaymentEvidence, paymentEvidenceFrom } = await import("../evidence");
    const { cancelRequested, dbStaffAuthorisation, payLinkIdFor, staffAuthorisationFrom } = await import("../staff-authorisation");
    const { createEngineSagaApi } = await import("../../services/engine-saga.service");
    const { supplierBookingService } = await import("../../services/supplier-booking.service");
    const { TravelDeskBookingAdapter } = await import("../../suppliers/traveldesk/traveldesk.booking-adapter");
    const { readLimits } = await import("../../suppliers/read-budget");

    let saga: PaymentSagaService | null = null;
    const notifier: SagaNotifier = { bookingChanged: (item, state) => saga!.notifier.bookingChanged(item, state) };
    const engine = createEngineSagaApi({
      config: () => ({ environment: "test", agencyId: null, mutationTimeoutMs: 1_000 }),
      payments: dbPaymentEvidence,
      staff: dbStaffAuthorisation,
      saga: notifier,
      supplierCode: code,
      now,
    });
    saga = createPaymentSaga({
      gateways,
      engine,
      bookings: dbBookingStateReader,
      deskSessions: { cancelRequested: (id) => cancelRequested(prisma, id), payLinkIdFor: (id) => payLinkIdFor(prisma, id) },
      now,
    });
    const inbox = createPaymentInbox({ gateways, saga, now });

    /** One minute of the schedule: the payments step, then the supplier worker's scheduled run. */
    const tick = () =>
      runBookingTick(
        {
          payments: () => runPaymentsTick(inbox, saga!),
          supplier: (budget) =>
            supplierBookingService.runDueJobs(
              {
                adapter: new TravelDeskBookingAdapter(td, { environment: "test", now }),
                environment: "test",
                supplierCode: code,
                mutationTimeoutMs: 1_000,
                mutations: "paid_only",
                now,
                readLimits: readLimits(1_000_000),
                payments: dbPaymentEvidence,
                paymentsInTx: paymentEvidenceFrom,
                staff: dbStaffAuthorisation,
                staffInTx: staffAuthorisationFrom,
                saga: notifier,
              },
              budget,
            ),
        },
        { budgetMs: 270_000, killMs: 300_000, mutationWindowMs: 270_000, paymentsCapMs: 45_000, mutationEndBeforeKillMs: 15_000, mutationStartMarginMs: 30_000 },
      );
    return { prisma, clock, client, stripe, td, tick };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function payLink(inquiryId: string, totalMinor: bigint): Promise<string> {
    const link = await prisma.deskPayLink.create({
      data: {
        id: uuidv7(),
        inquiryId,
        idempotencyKey: uuidv7(),
        draftHash: "zz-b3-draft",
        snapshot: {},
        currency: "AED",
        rail: "aed_card",
        totalMinor,
        totalAedMinor: totalMinor,
        reservedNetAedMinor: NET,
        approvalFromMinor: 250_000n,
        issuedBy: staff.id,
        sessionId: staff.sessionId,
        tokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
        expiresAt: new Date(Date.now() + 60 * MIN),
      },
    });
    return link.id;
  }

  /** A sale as the Desk commit left it while the Desk was still on: order, payment, saga, authorisation, open Stripe page. */
  async function openSale(w: World, opts: { link: boolean }) {
    const leadId = uuidv7();
    await prisma.inquiry.create({
      data: { id: leadId, reference: `INQ-ZZ${leadId.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: "zz-b3 traveller", leadPhone: TRAVELLER_PHONE, countryCode: "AE" },
    });
    // quoteFixture needs only the database and the clock.
    const q = await quoteFixture(w as unknown as Harness, run, "AED", {
      async line(productId) {
        const mapping = await prisma.productSupplierMapping.create({
          data: {
            id: uuidv7(),
            productId,
            supplierId,
            externalRef: { tourId: 1, offerId: OFFER, bookingKind: "live_book", isExternal: false },
            supplierProductId: "1",
            supplierOfferId: String(OFFER),
            bookingKind: "live_book",
            environment: "test",
            syncStatus: "ok",
            approvedOfferHash: OFFER_HASH,
          },
        });
        return { mappingId: mapping.id, approvedOfferHash: OFFER_HASH, slotRef: "9@21:00", supplierNetUsdMinor: "1400" };
      },
    });
    const quote = await prisma.quote.update({
      where: { id: q.quoteId },
      data: { ownerKind: "staff", guestSessionId: null, staffUserId: staff.id, request: { deskFileId: leadId, draftHash: "zz-b3-draft", lines: [], currency: "AED", couponCode: null } },
    });
    const [line] = quote.lines as unknown as Array<{ productId: string; mappingId: string; chargedMinor: string; discountAllocMinor: string; taxAllocMinor: string }>;
    const charged = BigInt(line.chargedMinor);
    const payLinkId = opts.link ? await payLink(leadId, q.totalMinor) : null;
    const { orderService } = await import("../../services/order.service");
    const account = w.stripe.account();

    const made = await prisma.$transaction(async (tx) => {
      const order = await orderService.createOrder(
        {
          rail: "assisted",
          currency: "AED",
          paymentCollection: "gateway",
          sourceInquiryId: leadId,
          traveller: { fullName: "zz-b3 traveller", phoneE164: TRAVELLER_PHONE },
          items: [
            {
              productId: line.productId,
              variantCode: "v1",
              mappingId: line.mappingId,
              titleSnapshot: "zz-b3 synthetic tour",
              tierSnapshot: "A",
              slugSnapshot: "zz-b3-tour",
              kindSnapshot: "activity",
              confirmationSnapshot: "instant",
              fulfilmentModeSnapshot: "instant",
              freeCancellationHoursSnapshot: 0,
              durationMinutesSnapshot: 120,
              serviceDate: SERVICE_DATE,
              timeslot: "9@21:00",
              pax: { adult: 2, child: 0, infant: 0, senior: 0 },
              addons: [],
              unitInr: 0n,
              unitAed: charged,
              totalInr: 0n,
              totalAed: charged,
              netCostAed: NET,
              fulfilmentOrigin: "staff_desk",
              chargedCurrency: "AED",
              chargedAmountMinor: charged,
              discountAllocMinor: BigInt(line.discountAllocMinor),
              taxAllocMinor: BigInt(line.taxAllocMinor),
              quoteId: quote.id,
              quoteLineIndex: 0,
            },
          ],
        },
        actor,
        tx,
        { staffDesk: { quoteId: quote.id } },
      );
      await tx.quote.update({ where: { id: quote.id }, data: { status: "used", usedByOrderId: order.id } });
      const item = await tx.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
      const paymentId = uuidv7();
      await tx.payment.create({
        data: {
          id: paymentId,
          orderId: order.id,
          gateway: account.provider,
          source: "gateway_verified",
          rail: "aed_card",
          provider: account.provider,
          providerAccountId: account.accountId,
          environment: account.environment,
          idempotencyKey: `pay:${order.id}:1`,
          method: "card",
          amountMinor: q.totalMinor,
          currency: "AED",
          status: "created",
          quoteId: quote.id,
        },
      });
      const sagaId = uuidv7();
      await tx.paymentSaga.create({ data: { id: sagaId, orderId: order.id, orderItemId: item.id, paymentId, rail: "aed_card", state: "session_created", deadlineAt: quote.expiresAt } });
      await tx.staffBookingAuthorisation.create({
        data: {
          id: uuidv7(),
          orderId: order.id,
          orderItemId: item.id,
          quoteId: quote.id,
          quoteLineIndex: 0,
          environment: "test",
          mappingId: line.mappingId,
          approvedOfferHash: OFFER_HASH,
          expectedNetAedMinor: NET,
          sellCurrency: "AED",
          sellMinor: q.totalMinor,
          listMinor: q.totalMinor,
          floorMinor: 1n,
          marginBps: 3_000,
          marginPolicyVersion: 1,
          basis: "gateway",
          paymentId,
          payLinkId,
          preparedBy: staff.id,
          authorisedBy: staff.id,
          sessionId: staff.sessionId,
          orderTotalMinor: q.totalMinor,
          orderTotalAedMinor: q.totalMinor,
          approvalFromMinor: 250_000n,
          intakeExpiresAt: quote.expiresAt,
          requestHash: "zz-b3-request",
        },
      });
      return { orderId: order.id, itemId: item.id, paymentId, sagaId };
    }, { maxWait: 10_000, timeout: 30_000 });

    const s = await w.stripe.createSession({
      orderId: made.orderId,
      quoteId: quote.id,
      currency: "AED",
      amountMinor: q.totalMinor,
      idempotencyKey: `pay:${made.orderId}:1`,
      returnUrl: "http://localhost:3000/pay/return",
      method: "card",
      expiresAt: quote.expiresAt.toISOString(),
    });
    if (!s.ok) throw new Error(`session refused: ${s.code}`);
    const cs = s.session.providerOrderId;
    await prisma.payment.update({ where: { id: made.paymentId }, data: { providerOrderId: cs, gatewayOrderId: cs, paymentLinkUrl: s.session.redirectUrl } });
    return { ...made, leadId, cs, totalMinor: q.totalMinor };
  }

  const orderStatus = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const sagaOf = (id: string) => prisma.paymentSaga.findUniqueOrThrow({ where: { id }, include: { payment: true } });

  it.each([
    ["a QR sale", false],
    ["a payment link sale", true],
  ])("%s: paid, no webhook ever, every switch off", async (_name, link) => {
    // The Desk really is shut: no switch, no pilot person, no new payments.
    expect([env().STAFF_DESK_ENABLED, env().STAFF_DESK_LINKS_ENABLED]).toEqual([false, false]);
    const { readDeskLimits } = await import("../../staffdesk/desk-limits");
    expect(await readDeskLimits()).toMatchObject({ pilotStaffIds: [], maxDeskUncapturedHolds: 0, maxDeskRiskyPaymentsPer15Min: 0 });

    const w = await world();
    const sale = await openSale(w, { link });
    // The client pays on the hosted page. Stripe's message about it never arrives, here or later.
    const pi = w.client.pay(sale.cs);
    expect((await sagaOf(sale.sagaId)).state).toBe("session_created");
    expect(await orderStatus(sale.orderId)).toBe("pending_payment");

    // A session this old is looked up at the provider. The job may meet older rows of other suites first, so it gets a few runs.
    w.clock.advance(150_000);
    for (let i = 0; i < 10 && (await sagaOf(sale.sagaId)).state !== "fulfilled"; i++) {
      expect(await w.tick()).toMatchObject({ payments: { ok: true }, supplier: { ok: true } });
      w.clock.advance(30_000);
    }

    const s = await sagaOf(sale.sagaId);
    expect(s.state).toBe("fulfilled");
    expect(s.attentionRequiredAt).toBeNull();
    expect(s.payment).toMatchObject({ gatewayPaymentId: pi, status: "captured", capturedMinor: sale.totalMinor, refundedMinor: 0n });
    expect(await orderStatus(sale.orderId)).toBe("confirmed");
    expect(await prisma.supplierBooking.findMany({ where: { orderItemId: sale.itemId }, select: { state: true, commitBasis: true } })).toEqual([{ state: "confirmed", commitBasis: "staff_gateway" }]);
    // Booked and charged once each, the seat first.
    expect(w.td.calls.filter((c) => c === "reserve" || c === "confirm")).toEqual(["reserve", "confirm"]);
    expect(w.client.callsOf("pi.capture").map((c) => c.id)).toEqual([pi]);
    expect(await prisma.inquiry.findUniqueOrThrow({ where: { id: sale.leadId }, select: { status: true, convertedOrderId: true } })).toEqual({ status: "won", convertedOrderId: sale.orderId });
  }, 180_000);
});
