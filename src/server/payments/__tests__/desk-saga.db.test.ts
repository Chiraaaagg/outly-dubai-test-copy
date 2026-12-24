import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStaff, dbEnabled, runId, type StaffFixture } from "../../__tests__/helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "../../__tests__/helpers/target-guard";
import type { Actor } from "../../lib/actor";
import type { Tx } from "../../lib/db";
import { Errors } from "../../lib/errors";
import { uuidv7 } from "../../lib/ids";
import type { PaymentRail } from "../contracts";
import { createGatewayRegistry, withoutRails } from "../registry";
import { StripeGateway } from "../stripe/stripe-gateway";
import { cleanupB3, Clock, FakeEngine, OPEN_FX, OPEN_LIMITS, quoteFixture, SERVICE_DATE, startInput, TRAVELLER_PHONE, type Harness } from "./_b3-harness";
import { FakeStripe, signed, stripeError, stripeEvent, testConfig } from "./_stripe-fake";

/**
 * Staff Desk orders in the payment saga (plan 31 §2.3 steps 5 to 11, §2.5,
 * §2.26, §2.27), on Postgres with `StripeGateway` over an in-memory Stripe and
 * the fake engine. The §2.18 rows of the saga's side: Price change, One open
 * payment, INR and the website, link re-try after expiry. Each staff rule has
 * its website twin beside it, which must behave as before. No request leaves
 * the process. Synthetic amounts: AED 10_000 fils, INR 230_000 paise.
 */

type Prisma = typeof import("../../lib/db").prisma;

const MIN = 60_000;
/** The net the B3 quote lines and the fake engine's attempts carry. */
const NET = 5_000n;
const BOTH: PaymentRail[] = ["aed_card", "inr_pacb"];

/** The B3 fake engine with what part 2's engine adds for a staff item: the authorisation it consumes and the attention flag. */
class DeskEngine extends FakeEngine {
  /** Items whose attempt waits for a human (`attention_required_at`), of any origin. */
  readonly flagged = new Set<string>();

  override async startAttempt(tx: unknown, input: { orderId: string; orderItemId: string; quoteId: string }) {
    const t = tx as Tx;
    const item = await t.orderItem.findUniqueOrThrow({ where: { id: input.orderItemId }, select: { fulfilmentOrigin: true } });
    if (item.fulfilmentOrigin !== "staff_desk") return super.startAttempt(tx, input);
    const { staffAuthorisationFrom } = await import("../staff-authorisation");
    const auth = await staffAuthorisationFrom(t).validFor(input.orderItemId, null);
    if (!auth) throw Errors.conflict("No open staff authorisation", { reason: "staff_authorisation_missing" });
    const id = uuidv7();
    await t.supplierBooking.create({
      data: {
        id,
        orderId: input.orderId,
        orderItemId: input.orderItemId,
        supplierId: this.supplierId,
        environment: "test",
        idempotencyKey: `zz-b3:${input.orderItemId}:1`,
        clientRef: `ZZB3${id.replace(/-/g, "").slice(-12)}`,
        bookingKind: "live_book",
        afterReserve: "await_payment",
        commitBasis: "staff_gateway",
        tourExternalId: "zz-b3-tour",
        offerExternalId: "zz-b3-offer",
        serviceDate: new Date(`${SERVICE_DATE}T00:00:00Z`),
        adults: 2,
        guestName: "zz-b3 traveller",
        expectedNetMinor: auth.expectedNetAedMinor,
        expectedNetUsdMinor: 1_400n,
      },
    });
    await t.staffBookingAuthorisation.update({ where: { id: auth.id }, data: { consumedAt: new Date(), consumedBySupplierBookingId: id } });
    this.bookings.set(input.orderItemId, { id, orderItemId: input.orderItemId, state: "queued", reservationDeadline: null });
    this.calls.push({ op: "startAttempt", id });
    return { supplierBookingId: id };
  }

  override async current(orderItemId: string) {
    const b = await super.current(orderItemId);
    return b ? { ...b, attention: this.flagged.has(orderItemId) } : null;
  }
}

describe.skipIf(!dbEnabled)("Staff Desk orders in the payment saga (disposable database)", () => {
  let prisma: Prisma;
  let SESSION_GRACE_MS: number;
  let staff: StaffFixture;
  let actor: Actor;
  const run = runId();

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    await assertDisposableDbLive(prisma);
    await cleanupB3(prisma);
    ({ SESSION_GRACE_MS } = await import("../saga"));
    staff = await createStaff(run, "desk-saga", ["desk_agent"]);
    actor = { type: "agent", id: staff.id, roles: ["desk_agent"], permissions: new Set(["desk.use", "desk.commit"]) };
  });

  afterAll(async () => {
    if (!prisma) return;
    await cleanupB3(prisma);
    await prisma.$executeRawUnsafe(`DELETE FROM payment_events WHERE provider = 'stripe' AND provider_event_id LIKE 'evt\\_%'`);
    // The authorisations are append-only and name this person, so the row stays, without access.
    if (staff) await prisma.adminUser.update({ where: { id: staff.id }, data: { status: "suspended" } });
  });

  /** One Stripe account behind the saga and the inbox; the website's checkout sees it without the Desk-only rails. */
  async function deskHarness(opts: { deskOnlyRails?: PaymentRail[] } = {}) {
    const clock = new Clock();
    const client = new FakeStripe(clock.now);
    const stripe = new StripeGateway({ config: testConfig({ rails: BOTH }), client, now: clock.now });
    const gateways = createGatewayRegistry([stripe], { production: false });
    const { paymentEvidenceFrom } = await import("../evidence");
    const { cancelRequested, payLinkIdFor, staffAuthorisationFrom } = await import("../staff-authorisation");
    const engine = new DeskEngine(clock, async () => ({
      capturedFor: async (id: string) => (await paymentEvidenceFrom(prisma).capturedFor(id)) ?? (await staffAuthorisationFrom(prisma).gatewayEvidenceFor(id)),
    }));
    const supplier = await prisma.supplier.upsert({
      where: { code: "zz-b3-supplier" },
      create: { id: uuidv7(), code: "zz-b3-supplier", name: "zz-b3 synthetic supplier", source: "api", adapter: "manual" },
      update: {},
    });
    engine.supplierId = supplier.id;
    const { createPaymentSaga } = await import("../saga");
    const { createPaymentInbox } = await import("../inbox");
    const { createCheckoutService } = await import("../checkout.service");
    /** The order id of every read of staff authorisations the saga makes. */
    const deskReads: string[] = [];
    const deskSessions = {
      cancelRequested: async (orderId: string) => {
        deskReads.push(orderId);
        return cancelRequested(prisma, orderId);
      },
      payLinkIdFor: async (orderId: string) => {
        deskReads.push(orderId);
        return payLinkIdFor(prisma, orderId);
      },
    };
    const saga = createPaymentSaga({ gateways, engine, bookings: engine, deskSessions, now: clock.now });
    const inbox = createPaymentInbox({ gateways, saga, now: clock.now });
    const checkout = createCheckoutService({
      gateways: withoutRails(gateways, opts.deskOnlyRails ?? []),
      releaseEnabled: () => true,
      readiness: {
        async evaluate(productId) {
          return { productId, requested: "instant", effective: "instant", reasons: [], readinessVersion: 3, evaluatedAt: clock.now().toISOString() };
        },
      },
      salesOpen: async () => true,
      admission: async () => true,
      exposureLimits: async () => OPEN_LIMITS,
      fxInrPerAed: async () => OPEN_FX,
      now: clock.now,
    });
    return { prisma, clock, client, stripe, engine, saga, inbox, checkout, deskReads };
  }
  type X = Awaited<ReturnType<typeof deskHarness>>;

  /** quoteFixture needs only the database and the clock. */
  const asHarness = (x: X) => x as unknown as Harness;

  async function newLead(): Promise<string> {
    const id = uuidv7();
    await prisma.inquiry.create({
      data: { id, reference: `INQ-ZZ${id.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: "zz-b3 traveller", leadPhone: TRAVELLER_PHONE, countryCode: "AE" },
    });
    return id;
  }

  async function payLink(inquiryId: string, currency: "AED" | "INR", totalMinor: bigint, totalAedMinor: bigint) {
    const link = await prisma.deskPayLink.create({
      data: {
        id: uuidv7(),
        inquiryId,
        idempotencyKey: uuidv7(),
        draftHash: "zz-b3-draft",
        snapshot: {},
        currency,
        rail: currency === "AED" ? "aed_card" : "inr_pacb",
        totalMinor,
        totalAedMinor,
        ...(currency === "INR" ? { fxInrPerAed: OPEN_FX, fxVersion: 1, fxRecordedAt: new Date() } : {}),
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

  /**
   * A staff sale as the Desk commit writes it (§2.3 steps 5 to 7): the order
   * through `createOrder`, its payment, saga and one authorisation per item in
   * one transaction, then the Stripe session. `link` opens it from a payment link.
   */
  async function deskSale(x: X, opts: { currency?: "AED" | "INR"; items?: number; leadId?: string; link?: boolean } = {}) {
    const currency = opts.currency ?? "AED";
    const rail: PaymentRail = currency === "AED" ? "aed_card" : "inr_pacb";
    const leadId = opts.leadId ?? (await newLead());
    const q = await quoteFixture(asHarness(x), run, currency, { items: opts.items });
    // The website fixture's quote, handed to a person on the Desk.
    const quote = await prisma.quote.update({
      where: { id: q.quoteId },
      data: { ownerKind: "staff", guestSessionId: null, staffUserId: staff.id, request: { deskFileId: leadId, draftHash: "zz-b3-draft", lines: [], currency, couponCode: null } },
    });
    const lines = quote.lines as unknown as Array<{ productId: string; mappingId: string; chargedMinor: string; discountAllocMinor: string; taxAllocMinor: string }>;
    // INR at the synthetic 25.00 per dirham.
    const totalAed = currency === "AED" ? q.totalMinor : q.totalMinor / 25n;
    const linkId = opts.link ? await payLink(leadId, currency, q.totalMinor, totalAed) : null;
    const { orderService } = await import("../../services/order.service");
    const account = x.stripe.account();

    const made = await prisma.$transaction(async (tx) => {
      const order = await orderService.createOrder(
        {
          rail: "assisted",
          currency,
          paymentCollection: "gateway",
          sourceInquiryId: leadId,
          traveller: { fullName: "zz-b3 traveller", phoneE164: TRAVELLER_PHONE },
          items: lines.map((l, index) => {
            const charged = BigInt(l.chargedMinor);
            const aed = currency === "AED";
            return {
              productId: l.productId,
              variantCode: "v1",
              mappingId: l.mappingId,
              titleSnapshot: "zz-b3 synthetic tour",
              tierSnapshot: "A",
              slugSnapshot: "zz-b3-tour",
              kindSnapshot: "activity" as const,
              confirmationSnapshot: "instant" as const,
              fulfilmentModeSnapshot: "instant" as const,
              freeCancellationHoursSnapshot: 0,
              durationMinutesSnapshot: 120,
              serviceDate: SERVICE_DATE,
              pax: { adult: 2, child: 0, infant: 0, senior: 0 },
              addons: [],
              unitInr: aed ? 0n : charged,
              unitAed: aed ? charged : 0n,
              totalInr: aed ? 0n : charged,
              totalAed: aed ? charged : 0n,
              netCostAed: NET,
              fulfilmentOrigin: "staff_desk" as const,
              chargedCurrency: currency,
              chargedAmountMinor: charged,
              discountAllocMinor: BigInt(l.discountAllocMinor),
              taxAllocMinor: BigInt(l.taxAllocMinor),
              quoteId: quote.id,
              quoteLineIndex: index,
            };
          }),
        },
        actor,
        tx,
        { staffDesk: { quoteId: quote.id } },
      );
      await tx.quote.update({ where: { id: quote.id }, data: { status: "used", usedByOrderId: order.id } });
      const items = await tx.orderItem.findMany({ where: { orderId: order.id }, orderBy: { quoteLineIndex: "asc" } });
      const paymentId = uuidv7();
      await tx.payment.create({
        data: {
          id: paymentId,
          orderId: order.id,
          gateway: account.provider,
          source: "gateway_verified",
          rail,
          provider: account.provider,
          providerAccountId: account.accountId,
          environment: account.environment,
          idempotencyKey: `pay:${order.id}:1`,
          method: "card",
          amountMinor: q.totalMinor,
          currency,
          status: "created",
          quoteId: quote.id,
        },
      });
      const sagaId = uuidv7();
      await tx.paymentSaga.create({ data: { id: sagaId, orderId: order.id, orderItemId: items[0].id, paymentId, rail, state: "session_created", deadlineAt: quote.expiresAt } });
      for (const [index, item] of items.entries()) {
        const sell = item.chargedAmountMinor! - item.discountAllocMinor! + item.taxAllocMinor!;
        await tx.staffBookingAuthorisation.create({
          data: {
            id: uuidv7(),
            orderId: order.id,
            orderItemId: item.id,
            quoteId: quote.id,
            quoteLineIndex: index,
            environment: "test",
            mappingId: lines[index].mappingId,
            approvedOfferHash: "zz-b3-hash",
            expectedNetAedMinor: NET,
            sellCurrency: currency,
            sellMinor: sell,
            listMinor: sell,
            floorMinor: 1n,
            marginBps: 3_000,
            marginPolicyVersion: 1,
            basis: "gateway",
            paymentId,
            payLinkId: linkId,
            preparedBy: staff.id,
            authorisedBy: staff.id,
            sessionId: staff.sessionId,
            orderTotalMinor: q.totalMinor,
            orderTotalAedMinor: totalAed,
            ...(currency === "INR" ? { fxInrPerAed: OPEN_FX, fxVersion: 1 } : {}),
            approvalFromMinor: 250_000n,
            intakeExpiresAt: quote.expiresAt,
            requestHash: "zz-b3-request",
          },
        });
      }
      return { orderId: order.id, paymentId, sagaId, itemIds: items.map((i) => i.id) };
    }, { maxWait: 10_000, timeout: 30_000 });

    const s = await x.stripe.createSession({
      orderId: made.orderId,
      quoteId: quote.id,
      currency,
      amountMinor: q.totalMinor,
      idempotencyKey: `pay:${made.orderId}:1`,
      returnUrl: "http://localhost:3000/pay/return",
      method: "card",
      expiresAt: quote.expiresAt.toISOString(),
    });
    if (!s.ok) throw new Error(`session refused: ${s.code}`);
    const cs = s.session.providerOrderId;
    await prisma.payment.update({ where: { id: made.paymentId }, data: { providerOrderId: cs, gatewayOrderId: cs, paymentLinkUrl: s.session.redirectUrl } });
    return { ...made, leadId, linkId, cs, quoteExpiry: quote.expiresAt, totalMinor: q.totalMinor };
  }

  /** The website twin: a guest order through the public checkout, on the same Stripe, saga and engine. */
  async function websiteSale(x: X) {
    const q = await quoteFixture(asHarness(x), run, "AED");
    const r = await x.checkout.start(startInput(q, "card"));
    if (!r.ok) throw new Error(`checkout refused: ${r.reason}`);
    const saga = await prisma.paymentSaga.findUniqueOrThrow({ where: { orderId: r.orderId }, include: { payment: true } });
    const quoteExpiry = (await prisma.quote.findUniqueOrThrow({ where: { id: q.quoteId } })).expiresAt;
    return { orderId: r.orderId, sagaId: saga.id, paymentId: saga.paymentId!, itemIds: [saga.orderItemId], cs: saga.payment!.providerOrderId!, quoteExpiry };
  }

  async function deliver(x: X, type: string, object: Record<string, unknown>) {
    const at = Math.floor(x.clock.now().getTime() / 1000);
    const w = signed(stripeEvent(type, object, { created: at }), { timestamp: at });
    const r = await x.inbox.receive("stripe", w.raw, w.headers);
    if (r.result !== "stored") throw new Error(`event not stored: ${r.result}`);
    expect(await x.inbox.processOne(r.id)).toBe("processed");
  }

  /** The client pays on the hosted page and Stripe tells us. */
  async function pay(x: X, cs: string) {
    const pi = x.client.pay(cs);
    await deliver(x, "checkout.session.completed", { id: cs, object: "checkout.session", payment_intent: pi, status: "complete" });
    return pi;
  }

  /** The supplier holds the seats; `flag` also marks the attempt for a human, as the engine does on a changed net or slot. */
  async function reserved(x: X, itemId: string, opts: { flag?: boolean } = {}) {
    x.engine.reserve(itemId);
    if (opts.flag) {
      x.engine.flagged.add(itemId);
      x.engine.heldForHuman.add(itemId);
    }
    await x.saga.notifier.bookingChanged(itemId, "awaiting_payment");
  }

  const answered = (x: X, itemId: string) => x.saga.notifier.bookingChanged(itemId, x.engine.bookings.get(itemId)!.state);

  const state = (sagaId: string) => prisma.paymentSaga.findUniqueOrThrow({ where: { id: sagaId }, include: { payment: true } });
  const orderStatus = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const lead = (id: string) => prisma.inquiry.findUniqueOrThrow({ where: { id }, select: { status: true, convertedOrderId: true } });

  /** "Cancel this payment", as the Desk does it. */
  async function cancel(orderId: string): Promise<number> {
    const { PAYMENT_CANCELLED, revokeAuthorisations } = await import("../staff-authorisation");
    return prisma.$transaction((tx) => revokeAuthorisations(tx, { orderId, reason: PAYMENT_CANCELLED, by: actor }));
  }

  /** The clock one second past the quote's end. */
  const lapse = (x: X, quoteExpiry: Date) => x.clock.advance(quoteExpiry.getTime() - x.clock.now().getTime() + 1_000);

  describe("a staff sale through the same saga", () => {
    it("hold, reserve, capture, confirm; the order moves as a website one and the lead is won at the confirmation, not at payment", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      expect(await orderStatus(c.orderId)).toBe("pending_payment");
      const pi = await pay(x, c.cs);
      expect((await state(c.sagaId)).state).toBe("reserve_pending");
      expect(x.client.callsOf("pi.capture")).toHaveLength(0);

      await reserved(x, c.itemIds[0]);
      expect(x.client.callsOf("pi.capture").map((k) => [k.id, k.options?.idempotencyKey])).toEqual([[pi, `capture:${c.paymentId}`]]);
      expect(await orderStatus(c.orderId)).toBe("paid");
      expect(await lead(c.leadId)).toEqual({ status: "contacted", convertedOrderId: null });

      await answered(x, c.itemIds[0]);
      expect((await state(c.sagaId)).state).toBe("fulfilled");
      expect(await orderStatus(c.orderId)).toBe("confirmed");
      expect(await lead(c.leadId)).toEqual({ status: "won", convertedOrderId: c.orderId });
      expect(await prisma.inquiryEvent.count({ where: { inquiryId: c.leadId, kind: "status", toStatus: "won" } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { entityType: "desk_file", entityId: c.leadId, action: "desk.lead_won" } })).toBe(1);
      expect(x.engine.confirmsSent).toBe(1);
    });

    it("one analytics row per paid sale, by QR and by link, however often Stripe and the jobs report the payment; none before the capture", async () => {
      const x = await deskHarness();
      for (const [sale, wayToPay] of [[{ currency: "AED" }, "qr"], [{ currency: "INR", link: true }, "link"]] as const) {
        const c = await deskSale(x, sale);
        const events = () => prisma.analyticsEvent.findMany({ where: { orderId: c.orderId } });
        const pi = await pay(x, c.cs);
        expect(await events()).toHaveLength(0);
        await reserved(x, c.itemIds[0]);
        await answered(x, c.itemIds[0]);
        await deliver(x, "checkout.session.completed", { id: c.cs, object: "checkout.session", payment_intent: pi, status: "complete" });
        await x.saga.advance(c.sagaId);
        const rows = await events();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          name: "desk_sale_paid",
          rail: "assisted",
          valueMinor: c.totalMinor,
          currency: sale.currency,
          props: { sale_channel: "staff_desk", way_to_pay: wayToPay },
          forwardedGa4: false,
          forwardedPosthog: false,
          forwardedMeta: false,
        });
      }
    });

    it("a second order of the same lead confirms too and leaves the lead on its first order", async () => {
      const x = await deskHarness();
      const first = await deskSale(x);
      await pay(x, first.cs);
      await reserved(x, first.itemIds[0]);
      await answered(x, first.itemIds[0]);
      const second = await deskSale(x, { leadId: first.leadId });
      await pay(x, second.cs);
      await reserved(x, second.itemIds[0]);
      await answered(x, second.itemIds[0]);
      expect(await orderStatus(second.orderId)).toBe("confirmed");
      expect(await lead(first.leadId)).toEqual({ status: "won", convertedOrderId: first.orderId });
      expect(await prisma.inquiryEvent.count({ where: { inquiryId: first.leadId, toStatus: "won" } })).toBe(1);
    });

    it("two items: both are the saga's, reserved one by one, one capture for the sum, both confirmed", async () => {
      const x = await deskHarness();
      const c = await deskSale(x, { items: 2 });
      const pi = await pay(x, c.cs);
      expect(x.engine.count("startAttempt")).toBe(1);
      await reserved(x, c.itemIds[0]);
      expect(x.engine.count("startAttempt")).toBe(2);
      expect(x.client.callsOf("pi.capture")).toHaveLength(0);
      await reserved(x, c.itemIds[1]);
      expect(x.client.callsOf("pi.capture").map((k) => [k.id, k.params?.amount_to_capture])).toEqual([[pi, Number(c.totalMinor)]]);
      for (const id of c.itemIds) await answered(x, id);
      expect((await state(c.sagaId)).state).toBe("fulfilled");
      expect((await prisma.orderItem.findMany({ where: { orderId: c.orderId } })).map((i) => i.status)).toEqual(["confirmed", "confirmed"]);
      expect((await lead(c.leadId)).convertedOrderId).toBe(c.orderId);
    });
  });

  describe("price change: an attempt waiting for a human", () => {
    it("staff item: never captured, the hold released and the card voided, a human told, the order closed as unpaid", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      const pi = await pay(x, c.cs);
      await reserved(x, c.itemIds[0], { flag: true });
      const s = await state(c.sagaId);
      expect(s.state).toBe("released");
      expect(s.attentionRequiredAt).not.toBeNull();
      expect(s.payment).toMatchObject({ status: "voided", capturedMinor: 0n, refundedMinor: 0n });
      expect(x.client.callsOf("pi.capture")).toHaveLength(0);
      expect(x.client.callsOf("pi.cancel").map((k) => [k.id, k.options?.idempotencyKey])).toEqual([[pi, `void:${c.paymentId}`]]);
      expect(x.engine.calls.filter((k) => k.op === "releaseHold").map((k) => k.reason)).toContain("desk_reserve_attention");
      expect(x.engine.confirmsSent).toBe(0);
      expect(await orderStatus(c.orderId)).toBe("payment_failed");
      expect((await lead(c.leadId)).status).toBe("contacted");
    });

    it("two staff items, the first flagged: the second is never reserved and everything is released", async () => {
      const x = await deskHarness();
      const c = await deskSale(x, { items: 2 });
      await pay(x, c.cs);
      await reserved(x, c.itemIds[0], { flag: true });
      expect(x.engine.count("startAttempt")).toBe(1);
      expect(x.engine.bookings.get(c.itemIds[0])!.state).toBe("cancelled");
      const s = await state(c.sagaId);
      expect(s.state).toBe("released");
      expect(s.payment).toMatchObject({ status: "voided", capturedMinor: 0n });
      expect(x.client.callsOf("pi.capture")).toHaveLength(0);
    });

    it("the same flag on a website item changes nothing: it is captured and waits for the engine, as before", async () => {
      const x = await deskHarness();
      const c = await websiteSale(x);
      await pay(x, c.cs);
      await reserved(x, c.itemIds[0], { flag: true });
      const s = await state(c.sagaId);
      expect(s.state).toBe("confirm_pending");
      expect(s.payment).toMatchObject({ status: "captured", capturedMinor: 10_000n });
      expect(x.client.callsOf("pi.cancel")).toHaveLength(0);
      expect(x.engine.count("releaseHold")).toBe(0);
    });
  });

  describe("one open payment: cancel this payment", () => {
    it("closes the open page at once and frees the lead for the next payment", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      // While it is open the lead can take no second payment.
      await expect(deskSale(x, { leadId: c.leadId })).rejects.toThrow();
      expect(await cancel(c.orderId)).toBe(1);
      expect(await x.saga.advance(c.sagaId)).toBe("failed");
      expect(x.client.sessions.get(c.cs)!.status).toBe("expired");
      expect(x.client.callsOf("sessions.expire").map((k) => [k.id, k.options?.idempotencyKey])).toEqual([[c.cs, `expire:${c.paymentId}`]]);
      // The list was read before the close: nothing was paid.
      expect(x.client.callsOf("sessions.retrieve")).toHaveLength(1);
      expect((await state(c.sagaId)).attentionRequiredAt).toBeNull();
      expect(await orderStatus(c.orderId)).toBe("payment_failed");
      const next = await deskSale(x, { leadId: c.leadId });
      expect(await orderStatus(next.orderId)).toBe("pending_payment");
    });

    it("stays open while Stripe's answer is unknown or a refusal, then closes with the same key", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      await cancel(c.orderId);
      x.client.fail("sessions.expire", stripeError.connection("ETIMEDOUT"));
      expect(await x.saga.advance(c.sagaId)).toBe("session_created");
      // A definite refusal while the page is still open (the gateway reads it back).
      x.client.fail("sessions.expire", stripeError.invalid("invalid_request", 400));
      expect(await x.saga.advance(c.sagaId)).toBe("session_created");
      expect(await orderStatus(c.orderId)).toBe("pending_payment");
      expect(await x.saga.advance(c.sagaId)).toBe("failed");
      expect(new Set(x.client.callsOf("sessions.expire").map((k) => k.options?.idempotencyKey))).toEqual(new Set([`expire:${c.paymentId}`]));
    });

    it("expired but the list cannot be read: stays open until the read shows no payment", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      await cancel(c.orderId);
      x.client.fail("sessions.retrieve", stripeError.connection("ECONNRESET"));
      expect(await x.saga.advance(c.sagaId)).toBe("session_created");
      expect(await x.saga.advance(c.sagaId)).toBe("failed");
    });

    it("the client paid first and the webhook is not here yet: nothing is booked and the hold is voided, never captured", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      const pi = x.client.pay(c.cs);
      expect(await cancel(c.orderId)).toBe(1);
      expect(await x.saga.advance(c.sagaId)).toBe("released");
      expect((await state(c.sagaId)).payment).toMatchObject({ gatewayPaymentId: pi, status: "voided", capturedMinor: 0n });
      expect(x.client.callsOf("pi.capture")).toHaveLength(0);
      expect(x.engine.count("startAttempt")).toBe(0);
      expect(await orderStatus(c.orderId)).toBe("payment_failed");
    });

    it("the booking already started: the cancel answers too late and the sale goes on", async () => {
      const x = await deskHarness();
      const c = await deskSale(x);
      await pay(x, c.cs);
      expect(await cancel(c.orderId)).toBe(0);
      await reserved(x, c.itemIds[0]);
      await answered(x, c.itemIds[0]);
      expect((await state(c.sagaId)).state).toBe("fulfilled");
    });
  });

  describe("link re-try after expiry", () => {
    it("closes as soon as the quote has lapsed and Stripe says expired; the same lead can then pay on a new order", async () => {
      const x = await deskHarness();
      const c = await deskSale(x, { link: true });
      x.clock.advance(5 * MIN);
      expect(await x.saga.advance(c.sagaId)).toBe("session_created");
      expect(x.client.callsOf("sessions.expire")).toHaveLength(0);
      lapse(x, c.quoteExpiry);
      expect(await x.saga.advance(c.sagaId)).toBe("failed");
      expect(x.client.callsOf("sessions.expire").map((k) => k.options?.idempotencyKey)).toEqual([`expire:${c.paymentId}`]);
      expect(await orderStatus(c.orderId)).toBe("payment_failed");
      const next = await deskSale(x, { leadId: c.leadId });
      await pay(x, next.cs);
      await reserved(x, next.itemIds[0]);
      await answered(x, next.itemIds[0]);
      expect(await orderStatus(next.orderId)).toBe("confirmed");
      expect((await lead(c.leadId)).convertedOrderId).toBe(next.orderId);
    });

    it("unknown or refused: not closed before the provider says expired", async () => {
      const x = await deskHarness();
      const c = await deskSale(x, { link: true });
      lapse(x, c.quoteExpiry);
      x.client.fail("sessions.expire", stripeError.connection());
      expect(await x.saga.advance(c.sagaId)).toBe("session_created");
      // A definite refusal while the page is still open (the gateway reads it back).
      x.client.fail("sessions.expire", stripeError.invalid("invalid_request", 400));
      expect(await x.saga.advance(c.sagaId)).toBe("session_created");
      expect((await state(c.sagaId)).attentionRequiredAt).toBeNull();
      expect(await x.saga.advance(c.sagaId)).toBe("failed");
    });

    it("the client pays on the open page after the quote lapsed: the hold is voided, nothing is booked", async () => {
      const x = await deskHarness();
      const c = await deskSale(x, { link: true });
      lapse(x, c.quoteExpiry);
      x.client.pay(c.cs);
      expect(await x.saga.advance(c.sagaId)).toBe("released");
      expect((await state(c.sagaId)).payment).toMatchObject({ status: "voided", capturedMinor: 0n, refundedMinor: 0n });
      expect(x.engine.count("startAttempt")).toBe(0);
    });

    it("a staff order without a link and a website order keep the 30 minutes; the website one asks nothing about staff", async () => {
      const x = await deskHarness();
      for (const sale of [deskSale, websiteSale]) {
        const c = await sale(x);
        lapse(x, c.quoteExpiry);
        expect(await x.saga.advance(c.sagaId)).toBe("session_created");
        expect(x.client.sessions.get(c.cs)!.status).toBe("expired");
        x.clock.advance(SESSION_GRACE_MS);
        expect(await x.saga.advance(c.sagaId)).toBe("failed");
      }
      const websiteOrders = await prisma.order.findMany({ where: { id: { in: x.deskReads }, rail: "self_serve" } });
      expect(x.deskReads.length).toBeGreaterThan(0);
      expect(websiteOrders).toHaveLength(0);
    });
  });

  describe("INR for the Desk only", () => {
    it("the website is refused before any order, while a staff order on the same rail is held, captured and confirmed", async () => {
      const x = await deskHarness({ deskOnlyRails: ["inr_pacb"] });
      const q = await quoteFixture(asHarness(x), run, "INR");
      expect(await x.checkout.start(startInput(q, "card"))).toEqual({ ok: false, reason: "payments_not_configured" });
      expect(await prisma.payment.count({ where: { quoteId: q.quoteId } })).toBe(0);
      expect(x.client.calls).toHaveLength(0);

      const c = await deskSale(x, { currency: "INR" });
      await pay(x, c.cs);
      await reserved(x, c.itemIds[0]);
      await answered(x, c.itemIds[0]);
      const s = await state(c.sagaId);
      expect(s.state).toBe("fulfilled");
      expect(s.payment).toMatchObject({ currency: "INR", rail: "inr_pacb", status: "captured", capturedMinor: 230_000n });
    });

    it("releases and refunds still work on the restricted rail", async () => {
      const x = await deskHarness({ deskOnlyRails: ["inr_pacb"] });
      const rejected = await deskSale(x, { currency: "INR" });
      const held = await pay(x, rejected.cs);
      x.engine.reserve(rejected.itemIds[0], "rejected");
      await x.saga.notifier.bookingChanged(rejected.itemIds[0], "rejected");
      expect((await state(rejected.sagaId)).payment).toMatchObject({ status: "voided", capturedMinor: 0n });
      expect(x.client.callsOf("pi.cancel").map((k) => k.id)).toEqual([held]);

      const late = await deskSale(x, { currency: "INR" });
      await pay(x, late.cs);
      x.engine.confirmOutcome = "rejected";
      await reserved(x, late.itemIds[0]);
      await answered(x, late.itemIds[0]);
      const s = await state(late.sagaId);
      expect(s.state).toBe("refunded");
      expect(s.payment).toMatchObject({ capturedMinor: 230_000n, refundedMinor: 230_000n });
      expect(await orderStatus(late.orderId)).toBe("refunded");
      expect((await lead(late.leadId)).status).toBe("contacted");
    });
  });
});
