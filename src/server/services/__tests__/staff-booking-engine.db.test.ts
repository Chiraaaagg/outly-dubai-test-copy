import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { Prisma as P } from "@prisma/client";
import { createStaff, dbEnabled, runId, type StaffFixture } from "../../__tests__/helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "../../__tests__/helpers/target-guard";
import { SYSTEM_ACTOR } from "../../lib/actor";
import { isAppError } from "../../lib/errors";
import { uuidv7 } from "../../lib/ids";
import { ScriptedTravelDesk } from "../../payments/__tests__/_traveldesk-fake";
import { STAFF_DESK_LIMITS_KEY, type DeskLimits } from "../../staffdesk/contracts";
import { readLimits } from "../../suppliers/read-budget";
import { TravelDeskBookingAdapter } from "../../suppliers/traveldesk/traveldesk.booking-adapter";
import type { CreateIntentInput, EngineDeps } from "../supplier-booking.service";

/**
 * The booking engine for a Desk sale on Postgres (doc 31 §2.18: Evidence, DB
 * backstop, Price change on the engine side, authoriser disabled before
 * intake), with a scripted TravelDesk behind the real adapter. The client's
 * payment is a synthetic gateway row; the payment saga itself is not run here.
 *
 * Bookings, orders, authorisations and events stay in the disposable database
 * (append-only rows); jobs, leases and settings are removed. Synthetic names,
 * ids and amounts only. The test clock runs years ahead of the wall clock.
 */

const RUN = runId();
const CODE = `zz-desk-${RUN}`;
const OFFER = 777_101;
const NET = 24_000n;
const USD = 6_600n;
const TOTAL = 30_000n;
const HASH = "a".repeat(64);

describe.skipIf(!dbEnabled)("staff bookings in the engine (disposable database, scripted TravelDesk)", () => {
  let prisma: typeof import("../../lib/db").prisma;
  let engine: typeof import("../supplier-booking.service");
  let svc: typeof import("../supplier-booking.service").supplierBookingService;
  let auth: typeof import("../../payments/staff-authorisation");
  let evidence: typeof import("../../payments/evidence");
  let supplierId: string;
  let mappingId: string;
  let seller: StaffFixture;
  let previousLimits: P.JsonValue | undefined;
  let clock = Date.parse("2030-01-06T08:00:00Z");
  const now = () => new Date(clock);
  let n = 0;

  const LIMITS: DeskLimits = {
    maxOrderSellAedMinor: 1_000_000,
    approvalFromTotalAedMinor: 250_000,
    maxNetPerBookingMinor: 1_000_000,
    maxNetPerStaffPerDayMinor: 5_000_000,
    minWalletAfterMinor: 0,
    maxItemsPerOrder: 5,
    maxDeskUncapturedHolds: 10,
    maxDeskRiskyPaymentsPer15Min: 5,
    staffReadsPerMinute: 6,
    pilotStaffIds: [],
    linkCurrencies: ["AED"],
    linkMaxHours: 24,
  };

  async function setLimits(value: DeskLimits | null) {
    if (value === null) await prisma.setting.deleteMany({ where: { key: STAFF_DESK_LIMITS_KEY } });
    else {
      const json = value as unknown as P.InputJsonValue;
      await prisma.setting.upsert({ where: { key: STAFF_DESK_LIMITS_KEY }, create: { key: STAFF_DESK_LIMITS_KEY, value: json }, update: { value: json } });
    }
  }

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    await assertDisposableDbLive(prisma);
    engine = await import("../supplier-booking.service");
    svc = engine.supplierBookingService;
    auth = await import("../../payments/staff-authorisation");
    evidence = await import("../../payments/evidence");
    const { storedOffer, storedSlot } = await import("../../suppliers/__tests__/fixtures/traveldesk-terms");

    supplierId = uuidv7();
    await prisma.supplier.create({ data: { id: supplierId, code: CODE, name: "TravelDesk (desk engine test)", source: "api", adapter: "traveldesk" } });
    await prisma.supplierCatalogueItem.create({
      data: {
        id: uuidv7(),
        supplierId,
        environment: "test",
        kind: "offer",
        externalId: String(OFFER),
        parentExternalId: "1",
        name: "desk engine test offer",
        bookingKind: "live_book",
        payload: storedOffer({ offerId: OFFER, tourId: 1, timeSlots: [storedSlot({ timeSlotId: 9, startMinutes: 1260, endMinutes: 1365 })] }) as never,
        payloadHash: "x",
      },
    });
    const any = await prisma.product.findFirstOrThrow({ select: { categorySlug: true } });
    const productId = uuidv7();
    await prisma.product.create({ data: { id: productId, slug: `zz-desk-${RUN}`, title: "desk engine test", tier: "B", status: "draft", categorySlug: any.categorySlug, confirmation: "instant", content: {} } });
    mappingId = uuidv7();
    await prisma.productSupplierMapping.create({
      data: {
        id: mappingId,
        productId,
        supplierId,
        externalRef: { tourId: 1, offerId: OFFER, bookingKind: "live_book", isExternal: false },
        supplierProductId: "1",
        supplierOfferId: String(OFFER),
        bookingKind: "live_book",
        environment: "test",
        syncStatus: "ok",
        approvedOfferHash: HASH,
      },
    });
    seller = await createStaff(RUN, "desk-seller", ["desk_agent"]);
    previousLimits = (await prisma.setting.findUnique({ where: { key: STAFF_DESK_LIMITS_KEY } }))?.value;
    await setLimits(LIMITS);
  });

  async function dropJobs() {
    const ids = (await prisma.supplierBooking.findMany({ where: { supplierId }, select: { id: true } })).map((b) => b.id);
    await prisma.supplierJob.deleteMany({ where: { supplierBookingId: { in: ids } } });
    await prisma.supplierAccountLease.deleteMany({ where: { supplierId } });
  }

  afterEach(async () => {
    if (!prisma || !supplierId) return;
    await prisma.supplierBooking.updateMany({ where: { supplierId, closedAt: null }, data: { state: "manual_review", closedAt: new Date(), errorCode: "test_retired" } });
    await dropJobs();
    await setLimits(LIMITS);
  });

  afterAll(async () => {
    if (!prisma) return;
    await dropJobs();
    await setLimits(null);
    if (previousLimits !== undefined && previousLimits !== null) await prisma.setting.create({ data: { key: STAFF_DESK_LIMITS_KEY, value: previousLimits as P.InputJsonValue } });
    await prisma.setting.deleteMany({ where: { OR: [{ key: { startsWith: `supplier_budget.${CODE}.` } }, { key: { startsWith: `supplier_outage.${CODE}.` } }] } });
    // Other suites on this database expect every kept item to have the column default.
    await prisma.orderItem.updateMany({ where: { slugSnapshot: { startsWith: `zz-desk-${RUN}` } }, data: { fulfilmentOrigin: "assisted_conversion" } });
    await prisma.product.updateMany({ where: { slug: `zz-desk-${RUN}` }, data: { deletedAt: new Date() } });
    await prisma.$disconnect();
  });

  /* ---------------------------------------------------------------- rows */

  /** An order with one item, its gateway payment and its payment saga. `paid`: captured; otherwise a card hold. */
  async function order(origin: string, opts: { paid?: boolean } = {}) {
    const tag = `zz-desk-${RUN}-${++n}`;
    const guest = await prisma.guest.create({ data: { id: uuidv7(), phoneE164: "+910000000000", fullName: "test-desk-engine" } });
    const inquiry = await prisma.inquiry.create({
      data: { id: uuidv7(), reference: `INQ-TEST${Math.floor(Math.random() * 1e9)}`, source: "agent_created", leadName: "test-desk-engine", leadPhone: "+910000000000", countryCode: "IN" },
    });
    const combo = await prisma.combo.create({ data: { id: uuidv7(), slug: tag, name: "test-desk-engine", confirmation: "manual" } });
    const orderId = uuidv7();
    await prisma.order.create({
      data: {
        id: orderId,
        reference: `OUT-TEST${Math.floor(Math.random() * 1e9)}`,
        rail: "assisted",
        paymentCollection: "gateway",
        sourceInquiryId: inquiry.id,
        guestId: guest.id,
        currency: "AED",
        subtotalInr: 690_000n,
        subtotalAed: TOTAL,
        totalInr: 690_000n,
        totalAed: TOTAL,
        leadName: "test-desk-engine",
        leadPhone: "+910000000000",
      },
    });
    const orderItemId = uuidv7();
    await prisma.orderItem.create({
      data: {
        id: orderItemId,
        orderId,
        comboId: combo.id,
        titleSnapshot: "test-desk-engine",
        tierSnapshot: "C",
        slugSnapshot: tag,
        kindSnapshot: "combo",
        confirmationSnapshot: "manual",
        fulfilmentModeSnapshot: "inquiry",
        fulfilmentOrigin: origin,
        freeCancellationHoursSnapshot: 24,
        durationMinutesSnapshot: 60,
        serviceDate: new Date("2030-02-10"),
        pax: { adult: 2, child: 0, infant: 0 },
        unitInr: 690_000n,
        unitAed: TOTAL,
        totalInr: 690_000n,
        totalAed: TOTAL,
        chargedCurrency: "AED",
        chargedAmountMinor: TOTAL,
      },
    });
    const paymentId = uuidv7();
    await prisma.payment.create({
      data: {
        id: paymentId,
        orderId,
        gateway: "fake-aed-card",
        gatewayPaymentId: `fp_${paymentId}`,
        source: "gateway_verified",
        provider: "fake-aed-card",
        providerAccountId: "fake-account-1",
        environment: "test",
        rail: "aed_card",
        status: opts.paid ? "captured" : "authorized",
        currency: "AED",
        amountMinor: TOTAL,
        capturedMinor: opts.paid ? TOTAL : 0n,
        capturedAt: opts.paid ? now() : null,
        authorizedAt: now(),
        authorizationExpiresAt: new Date(clock + 86_400_000),
        threeDs: "passed",
        risk: "normal",
      },
    });
    const saga = await prisma.paymentSaga.create({ data: { id: uuidv7(), orderId, orderItemId, paymentId, rail: "aed_card", state: opts.paid ? "confirm_pending" : "reserved" } });
    return { orderId, orderItemId, paymentId, sagaId: saga.id, inquiryId: inquiry.id };
  }

  type Sale = Awaited<ReturnType<typeof order>> & { quoteId: string; authorisationId: string };

  /** A Desk sale: the order above plus its staff quote and its authorisation. */
  async function sale(opts: { paid?: boolean; seller?: string; authorisation?: Partial<P.StaffBookingAuthorisationUncheckedCreateInput> } = {}): Promise<Sale> {
    const o = await order("staff_desk", opts);
    const by = opts.seller ?? seller.id;
    const quoteId = uuidv7();
    await prisma.quote.create({
      data: {
        id: quoteId,
        fingerprint: createHash("sha256").update(quoteId).digest("hex"),
        ownerKind: "staff",
        staffUserId: by,
        currency: "AED",
        totalMinor: TOTAL,
        lines: [],
        request: {},
        status: "used",
        usedByOrderId: o.orderId,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const authorisationId = uuidv7();
    await prisma.staffBookingAuthorisation.create({
      data: {
        id: authorisationId,
        orderId: o.orderId,
        orderItemId: o.orderItemId,
        quoteId,
        quoteLineIndex: 0,
        environment: "test",
        accountId: "default",
        mappingId,
        approvedOfferHash: HASH,
        expectedNetAedMinor: NET,
        expectedNetUsdMinor: USD,
        sellCurrency: "AED",
        sellMinor: TOTAL,
        listMinor: TOTAL,
        floorMinor: 27_000n,
        marginBps: 2_000,
        marginPolicyVersion: 1,
        basis: "gateway",
        paymentId: o.paymentId,
        preparedBy: by,
        authorisedBy: by,
        sessionId: uuidv7(),
        orderTotalMinor: TOTAL,
        orderTotalAedMinor: TOTAL,
        approvalFromMinor: 250_000n,
        intakeExpiresAt: new Date(clock + 30 * 60_000),
        requestHash: HASH,
        ...opts.authorisation,
      },
    });
    return { ...o, quoteId, authorisationId };
  }

  function intent(s: Sale, over: Record<string, unknown> = {}): CreateIntentInput {
    return {
      environment: "test",
      idempotencyKey: `desk:${s.orderId}:item:${s.orderItemId}:try:1`,
      orderId: s.orderId,
      orderItemId: s.orderItemId,
      mappingId,
      bookingKind: "live_book",
      mode: "two_step",
      afterReserve: "await_payment",
      fulfilmentOrigin: "staff_desk",
      quoteId: s.quoteId,
      tourId: 1,
      offerId: OFFER,
      serviceDate: "2030-02-10",
      slot: { timeSlotId: 9, startMinutes: 1260, endMinutes: 1365 },
      adults: 2,
      guestName: "OUTLY Desk Test",
      expectedNetMinor: NET,
      expectedNetUsdMinor: USD,
      ...over,
    } as CreateIntentInput;
  }

  const book = (s: Sale, over: Record<string, unknown> = {}) => svc.createStaffIntent(null, intent(s, over), s.authorisationId, { supplierCode: CODE, now });

  async function refusal(p: Promise<unknown>): Promise<unknown> {
    const e = await p.then(
      () => "accepted",
      (x: unknown) => x,
    );
    if (!isAppError(e)) return e;
    // The payment saga gives the money back only on a 4xx.
    expect(e.status).toBeGreaterThanOrEqual(400);
    expect(e.status).toBeLessThan(500);
    return (e.details as { reason?: string } | undefined)?.reason ?? e.code;
  }

  function deps(td: ScriptedTravelDesk, over: Partial<EngineDeps> = {}): EngineDeps {
    return {
      adapter: new TravelDeskBookingAdapter(td, { environment: "test", now }),
      environment: "test",
      supplierCode: CODE,
      mutationTimeoutMs: 1_000,
      now,
      readLimits: readLimits(1_000_000),
      payments: evidence.dbPaymentEvidence,
      paymentsInTx: evidence.paymentEvidenceFrom,
      staff: auth.dbStaffAuthorisation,
      staffInTx: auth.staffAuthorisationFrom,
      ...over,
    };
  }

  /** Run what is due now, and what becomes due within `maxMs`. */
  async function drain(td: ScriptedTravelDesk, maxMs = 0, over: Partial<EngineDeps> = {}) {
    const outcomes: string[] = [];
    const end = clock + maxMs;
    while (clock <= end) {
      const r = await svc.runDueJobs(deps(td, over), { budgetMs: 60_000 });
      outcomes.push(...r.processed.map((p) => `${p.kind}:${p.outcome}`));
      if (r.processed.length === 0) clock += 31_000;
    }
    return outcomes;
  }

  const booking = (id: string) => prisma.supplierBooking.findUniqueOrThrow({ where: { id } });
  const authorisation = (s: Sale) => prisma.staffBookingAuthorisation.findUniqueOrThrow({ where: { id: s.authorisationId } });
  const confirmIfPaid = (id: string) => svc.confirmIfPaid(id, deps(new ScriptedTravelDesk(now)));

  /** The client's payment is captured, as the payment saga records it. */
  async function capture(s: Sale) {
    await prisma.payment.update({ where: { id: s.paymentId }, data: { status: "captured", capturedMinor: TOTAL, capturedAt: now() } });
    await prisma.paymentSaga.update({ where: { id: s.sagaId }, data: { state: "confirm_pending" } });
  }

  const revoke = (s: Sale, reason: string) => prisma.$transaction((tx) => auth.revokeAuthorisations(tx, { orderId: s.orderId, reason, by: { ...SYSTEM_ACTOR, id: seller.id } }));

  /* -------------------------------------------------------------- intake */

  it("createStaffIntent stores the basis, consumes the authorisation with an audit row, and a repeat returns the same booking", async () => {
    const s = await sale();
    const a = await book(s);
    expect(a).toMatchObject({ state: "queued", commitBasis: "staff_gateway", orderItemId: s.orderItemId, afterReserve: "await_payment" });
    expect(await authorisation(s)).toMatchObject({ consumedBySupplierBookingId: a.id, consumedAt: now(), revokedAt: null });
    expect(await prisma.auditLog.count({ where: { action: "desk.authorisation_consumed", entityType: "desk_file", entityId: s.inquiryId } })).toBe(1);
    // Repeated after a crash, and past the intake time: the same row, one job.
    clock += 40 * 60_000;
    expect((await book(s)).id).toBe(a.id);
    expect(await prisma.supplierJob.count({ where: { supplierBookingId: a.id } })).toBe(1);
    // The key with another request is a conflict; another key cannot use the authorisation again.
    expect(await refusal(book(s, { adults: 3 }))).toBe("CONFLICT");
    expect(await refusal(book(s, { idempotencyKey: `desk:${s.orderId}:item:${s.orderItemId}:try:2` }))).toBe("staff_authorisation_used");
  });

  it("two attempts at once make one booking", async () => {
    const s = await sale();
    const [a, b] = await Promise.all([book(s), book(s)]);
    expect(a.id).toBe(b.id);
    expect(await prisma.supplierBooking.count({ where: { orderItemId: s.orderItemId } })).toBe(1);
  });

  it("refuses with a 4xx, and writes nothing, whatever does not match the authorisation", async () => {
    const s = await sale();
    expect(await refusal(book(s, { expectedNetMinor: NET + 1n }))).toBe("staff_authorisation_mismatch");
    expect(await refusal(book(s, { expectedNetUsdMinor: USD + 1n }))).toBe("staff_authorisation_mismatch");
    expect(await refusal(book(s, { quoteId: uuidv7() }))).toBe("staff_authorisation_mismatch");
    expect(await refusal(svc.createStaffIntent(null, intent(s), s.authorisationId, { supplierCode: CODE, now, accountId: "4242" }))).toBe("staff_authorisation_mismatch");
    expect(await refusal(svc.createStaffIntent(null, intent(s), uuidv7(), { supplierCode: CODE, now }))).toBe("staff_authorisation_missing");
    expect(await refusal(book(s, { fulfilmentOrigin: "instant_checkout" }))).toBe("VALIDATION_FAILED");
    // Another sale's authorisation never covers this item.
    const other = await sale();
    expect(await refusal(svc.createStaffIntent(null, intent(s), other.authorisationId, { supplierCode: CODE, now }))).toBe("staff_authorisation_mismatch");
    const late = await sale({ authorisation: { intakeExpiresAt: new Date(clock - 1) } });
    expect(await refusal(book(late))).toBe("staff_authorisation_expired");
    for (const x of [s, other, late]) {
      expect(await prisma.supplierBooking.count({ where: { orderItemId: x.orderItemId } })).toBe(0);
      expect((await authorisation(x)).consumedAt).toBeNull();
    }
  });

  it("refuses when the person who authorised it was suspended, removed or lost the permission before intake", async () => {
    const suspended = await createStaff(RUN, "desk-suspended", ["desk_agent"], { status: "suspended" });
    const stripped = await createStaff(RUN, "desk-stripped", ["agent"]);
    const removed = await createStaff(RUN, "desk-removed", ["desk_agent"]);
    await prisma.adminUser.update({ where: { id: removed.id }, data: { deletedAt: new Date() } });
    for (const who of [suspended, stripped, removed]) {
      const s = await sale({ seller: who.id });
      expect(await refusal(book(s))).toBe("staff_authoriser_inactive");
      expect(await prisma.supplierBooking.count({ where: { orderItemId: s.orderItemId } })).toBe(0);
    }
  });

  it("origin guard: createIntent never books a staff_desk item, and a staff intent never books any other item", async () => {
    const s = await sale();
    expect(await refusal(svc.createIntent(null, intent(s), { supplierCode: CODE, now }))).toBe("VALIDATION_FAILED");
    expect(await refusal(svc.createIntent(null, intent(s, { fulfilmentOrigin: "instant_checkout" }), { supplierCode: CODE, now }))).toBe("CONFLICT");
    const web = await order("instant_checkout");
    expect(await refusal(svc.createStaffIntent(null, intent({ ...s, ...web }), s.authorisationId, { supplierCode: CODE, now }))).toBe("CONFLICT");
    expect(await prisma.supplierBooking.count({ where: { orderItemId: { in: [s.orderItemId, web.orderItemId] } } })).toBe(0);
  });

  it("DB backstop: each wrong pair of origin and basis is refused by the database, and default-origin rows still insert", async () => {
    const row = (orderId: string, orderItemId: string, over: Partial<P.SupplierBookingUncheckedCreateInput> = {}): P.SupplierBookingUncheckedCreateInput => ({
      id: uuidv7(),
      orderId,
      orderItemId,
      supplierId,
      environment: "test",
      idempotencyKey: `zz-desk-${uuidv7()}`,
      clientRef: `OUTTD-${uuidv7().slice(-12)}`,
      bookingKind: "live_book",
      afterReserve: "await_payment",
      tourExternalId: "1",
      offerExternalId: String(OFFER),
      serviceDate: new Date("2030-02-10"),
      adults: 2,
      guestName: "OUTLY Desk Test",
      expectedNetMinor: NET,
      expectedNetUsdMinor: USD,
      ...over,
    });
    const insert = (data: P.SupplierBookingUncheckedCreateInput) => prisma.supplierBooking.create({ data });
    const s = await sale();
    const web = await order("instant_checkout");
    const plain = await order("assisted_conversion");

    await expect(insert(row(s.orderId, s.orderItemId))).rejects.toThrow();
    await expect(insert(row(s.orderId, s.orderItemId, { commitBasis: "gateway_evidence" }))).rejects.toThrow();
    await expect(insert(row(s.orderId, s.orderItemId, { commitBasis: "staff_credit" }))).rejects.toThrow();
    await expect(insert(row(s.orderId, s.orderItemId, { commitBasis: "staff_gateway", expectedNetMinor: NET + 1n }))).rejects.toThrow();
    await expect(insert(row(web.orderId, web.orderItemId, { commitBasis: "staff_gateway" }))).rejects.toThrow();
    await expect(insert(row(plain.orderId, plain.orderItemId, { commitBasis: "staff_gateway" }))).rejects.toThrow();

    expect((await insert(row(web.orderId, web.orderItemId))).commitBasis).toBeNull();
    expect((await insert(row(plain.orderId, plain.orderItemId))).commitBasis).toBeNull();
    expect((await insert(row(s.orderId, s.orderItemId, { commitBasis: "staff_gateway" }))).commitBasis).toBe("staff_gateway");
  });

  /* ------------------------------------------------------------ evidence */

  it("reserves, waits for the capture, confirms on it, and then refuses a revoke", async () => {
    const s = await sale();
    const b = await book(s);
    const td = new ScriptedTravelDesk(now);
    await drain(td);
    expect((await booking(b.id)).state).toBe("awaiting_payment");
    // A card hold is not a capture, and a manual row never is one, even for the whole amount.
    expect(await confirmIfPaid(b.id)).toBe("no_payment_evidence");
    await prisma.payment.create({ data: { id: uuidv7(), orderId: s.orderId, gateway: "manual", source: "manual", status: "captured", currency: "AED", amountMinor: TOTAL, capturedMinor: TOTAL, capturedAt: now() } });
    expect(await confirmIfPaid(b.id)).toBe("no_payment_evidence");

    await capture(s);
    // The public port stays silent for a Desk item; the staff port answers.
    expect(await evidence.dbPaymentEvidence.capturedFor(s.orderItemId)).toBeNull();
    expect(await auth.dbStaffAuthorisation.gatewayEvidenceFor(s.orderItemId)).toMatchObject({ paymentId: s.paymentId, capturedMinor: TOTAL });
    expect(await svc.confirmIfPaid(b.id, { ...deps(td), staff: undefined })).toBe("no_payment_evidence");
    expect(await confirmIfPaid(b.id)).toBe("confirm_queued");
    await drain(td);
    expect(await booking(b.id)).toMatchObject({ state: "confirmed", commitBasis: "staff_gateway" });
    expect(td.calls.filter((c) => c === "confirm")).toHaveLength(1);

    // Too late: kept, counted as none revoked, and the refusal is on the file.
    expect(await revoke(s, "order_closed")).toBe(0);
    expect((await authorisation(s)).revokedAt).toBeNull();
    const refused = await prisma.auditLog.findFirstOrThrow({ where: { action: "desk.authorisation_revoke_refused", entityType: "desk_file", entityId: s.inquiryId } });
    expect(refused.after).toMatchObject({ authorisationIds: [s.authorisationId], why: "confirm_sent" });
    // The database refuses it as well, whoever writes.
    await expect(prisma.staffBookingAuthorisation.update({ where: { id: s.authorisationId }, data: { revokedAt: new Date(), revokeReason: "order_closed" } })).rejects.toThrow();
  });

  it("a revoke before the confirm stops it: queued or not, nothing is sent", async () => {
    const s = await sale();
    const b = await book(s);
    const td = new ScriptedTravelDesk(now);
    await drain(td);
    await capture(s);
    // Cancelling the payment is too late once the booking is in progress; another reason may still withdraw it.
    expect(await revoke(s, auth.PAYMENT_CANCELLED)).toBe(0);
    expect(await auth.cancelRequested(prisma, s.orderId)).toBe(false);
    expect(await confirmIfPaid(b.id)).toBe("confirm_queued");
    expect(await revoke(s, "order_closed")).toBe(1);
    expect(await authorisation(s)).toMatchObject({ revokedBy: seller.id, revokeReason: "order_closed" });
    expect(await drain(td)).toContain("confirm:awaiting_payment");
    expect(await confirmIfPaid(b.id)).toBe("no_payment_evidence");
    expect(td.calls).not.toContain("confirm");
    expect(await revoke(s, "order_closed")).toBe(0);
  });

  it("the confirm's own transaction reads the authorisation again under its lock", async () => {
    const s = await sale({ paid: true });
    const b = await book(s);
    const td = new ScriptedTravelDesk(now);
    // Valid for every read outside the send, gone for the one inside it.
    const gone = () => ({ ...auth.dbStaffAuthorisation, validFor: async () => null });
    expect(await drain(td, 0, { staffInTx: gone })).toContain("confirm:awaiting_payment");
    expect(td.calls).not.toContain("confirm");
    expect((await booking(b.id)).state).toBe("awaiting_payment");
  });

  it("a payment cancelled before the client paid: the order asks for a cancel and the intake is refused", async () => {
    const s = await sale();
    expect(await auth.cancelRequested(prisma, s.orderId)).toBe(false);
    expect(await auth.payLinkIdFor(prisma, s.orderId)).toBeNull();
    expect(await auth.currentAuthorisationId(prisma, s.orderItemId)).toBe(s.authorisationId);
    expect(await revoke(s, auth.PAYMENT_CANCELLED)).toBe(1);
    expect(await auth.cancelRequested(prisma, s.orderId)).toBe(true);
    expect(await auth.currentAuthorisationId(prisma, s.orderItemId)).toBeNull();
    expect(await refusal(book(s))).toBe("staff_authorisation_revoked");
  });

  /* ------------------------------------------------------- before a reserve */

  it("a withdrawn authorisation stops the reserve in a manual run too; without the staff port nothing is sent", async () => {
    const s = await sale();
    const b = await book(s);
    const td = new ScriptedTravelDesk(now);
    expect(await drain(td, 0, { staff: undefined, mutations: true })).toContain("reserve:staff_authorisation_unreadable");
    expect((await booking(b.id)).state).toBe("queued");
    expect(await revoke(s, "order_closed")).toBe(1);
    clock += 61_000;
    expect(await drain(td, 0, { mutations: true })).toContain("reserve:not_created:staff_authorisation_invalid");
    expect(await booking(b.id)).toMatchObject({ state: "not_created", errorCode: "staff_authorisation_invalid" });
    expect(td.calls).toEqual([]);
  });

  it("keeps the Desk's own wallet amount, and sells nothing without a limits row", async () => {
    const td = new ScriptedTravelDesk(now);
    td.fundsMinor = NET + 5_000n;
    await setLimits({ ...LIMITS, minWalletAfterMinor: 5_001 });
    const low = await book(await sale());
    expect(await drain(td)).toContain("reserve:not_created:balance_floor");
    expect((await booking(low.id)).errorCode).toBe("balance_floor");
    await setLimits(null);
    const none = await book(await sale());
    expect(await drain(td)).toContain("reserve:not_created:desk_limits_missing");
    expect((await booking(none.id)).state).toBe("not_created");
    expect(td.calls).toEqual([]);
    await setLimits({ ...LIMITS, minWalletAfterMinor: 5_000 });
    const enough = await book(await sale());
    await drain(td);
    expect((await booking(enough.id)).state).toBe("awaiting_payment");
  });

  /* -------------------------------------------------------- price change */

  it("a reservation at another cost is never confirmed, even when paid, and its hold is released", async () => {
    const s = await sale({ paid: true });
    const b = await book(s);
    const td = new ScriptedTravelDesk(now);
    td.chargeOffsets.push(40n);
    await drain(td);
    const held = await booking(b.id);
    expect(held).toMatchObject({ state: "awaiting_payment", errorCode: "charged_amount_mismatch" });
    expect(held.attentionRequiredAt).not.toBeNull();
    expect(await confirmIfPaid(b.id)).toBe("attention_required");
    expect(await svc.releaseHold(b.id, "price_changed", { now })).toBe("queued");
    await drain(td, 120_000);
    expect(td.calls).toContain("cancel");
    expect(td.calls).not.toContain("confirm");
    expect((await booking(b.id)).state).toBe("cancelled");
  });

  it("a reservation for another time is held in the same way, whatever the kind of offer", async () => {
    const td = new (class extends ScriptedTravelDesk {
      override async reserve(body: Record<string, unknown>) {
        const b = await super.reserve(body);
        const other = { ...b, timeSlotId: (b.timeSlotId ?? 0) + 1 };
        this.store.set(b.supplierBookingId, other);
        return other;
      }
    })(now);
    const b = await book(await sale({ paid: true }));
    await drain(td);
    const held = await booking(b.id);
    expect(held).toMatchObject({ state: "awaiting_payment", errorCode: "reservation_slot_mismatch" });
    expect(held.attentionRequiredAt).not.toBeNull();
    expect(await confirmIfPaid(b.id)).toBe("attention_required");
    expect(td.calls).not.toContain("confirm");
  });

  /* --------------------------------------------------------- read budget */

  it("staff reads stop at their own cap inside the browse share, and browse counts them", async () => {
    const account = `desk-${RUN}`;
    const key = engine.requestBudgetKey(CODE, "test", account);
    // 40 a minute: quotes 10, browse 4 (staff 3 of them), the engine at least 26.
    const limits = { ...readLimits(40, 0.35, 0.1), staffCap: 3 };
    expect(limits).toMatchObject({ quoteCap: 10, browseCap: 4 });
    const staff = () => engine.takeStaffReadToken(CODE, "test", account, { limits });
    const browse = () => engine.takeBrowseReadToken(CODE, "test", account, { limits });
    expect([await staff(), await staff(), await staff(), await staff()]).toEqual([true, true, true, false]);
    expect([await browse(), await browse()]).toEqual([true, false]);
    expect((await prisma.setting.findUniqueOrThrow({ where: { key } })).value).toMatchObject({ used: 4, browseUsed: 1, staffUsed: 3 });
    // Quotes keep their whole share.
    for (let i = 0; i < 10; i++) expect(await engine.takeQuoteReadToken(CODE, "test", account, { limits })).toBe(true);
    // No staff cap: no staff read. A new window starts the count afresh.
    await prisma.setting.deleteMany({ where: { key } });
    expect(await engine.takeStaffReadToken(CODE, "test", account, { limits: readLimits(40, 0.35, 0.1) })).toBe(false);
    await prisma.setting.update({ where: { key }, data: { value: { windowStart: new Date(Date.now() - 120_000).toISOString(), used: 30, quoteUsed: 0, browseUsed: 4, startTimesUsed: 0, staffUsed: 3 } } });
    expect(await staff()).toBe(true);
    expect((await prisma.setting.findUniqueOrThrow({ where: { key } })).value).toMatchObject({ used: 1, browseUsed: 0, staffUsed: 1 });
  });
});
