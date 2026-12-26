import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { apiRequest, assertDisposableDb, cleanupPeople, createCustomer, createStaff, dbEnabled, params, runId, syntheticPhone, type CustomerFixture, type StaffFixture } from "../helpers/fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "../security/_mercury-fixtures";
import { cleanupCustomerRows, forbiddenKeys, instantOrder, setupCustomerFixtures, type CustomerFixtures, type InstantOrder, type InstantOrderOptions } from "./customer-fixtures";
import { SYSTEM_ACTOR, type Actor } from "@/server/lib/actor";
import { resetEnvCache } from "@/server/lib/env";
import { ROLE_PERMISSIONS, type RoleCode } from "@/server/lib/permissions";
import { cancelMayHaveLanded, manualLockSnapshot } from "@/server/services/manual-cancellation";
import type { HandCancelDeps } from "@/server/services/supplier-booking.service";
import type { ReadOutcome, SupplierSnapshot } from "@/server/suppliers/booking-port";
import { readLimits } from "@/server/suppliers/read-budget";
import type { GatewayOutcome, GatewayPaymentSnapshot } from "@/server/payments/contracts";

/**
 * Partial refund steps (doc 32) on the disposable database: a cancellation
 * inside a 75% or 50% step is made by hand by TravelDesk operations, never
 * through the API. It pays back the percent TravelDesk returns, at most the one
 * that was open when it was asked, only after TravelDesk shows the booking
 * cancelled and a named staff member recorded that percent.
 *
 * The payment provider is a fake too. Unless a test says otherwise it shows
 * the refunded total Outly has recorded already.
 *
 * The TravelDesk side is a fake that answers one status read. Orders come
 * from customer-fixtures.ts (payable AED 450.00, start 2030-01-15 10:00
 * Dubai); each one gets a finished free window and two steps on its quote
 * line. Synthetic amounts and contacts only.
 */

const run = runId();
const CODE = `zz-b5c-${run}`;
const PAYABLE = 45_000n;
const P75 = 33_750n;
const UNTIL_75 = "2030-01-12T06:00:00.000Z";
const UNTIL_50 = "2030-01-14T06:00:00.000Z";
const STEPS = {
  v: 1,
  basis: "slot_start",
  startUtc: "2030-01-15T06:00:00.000Z",
  steps: [
    { percent: 75, moreThanHours: 72, untilUtc: UNTIL_75 },
    { percent: 50, moreThanHours: 24, untilUtc: UNTIL_50 },
  ],
};
const IN_50 = () => new Date("2030-01-13T06:00:00.000Z");

let ipN = Number.parseInt(run.slice(-4), 16) % 50_000;
const nextIp = () => `198.19.${Math.floor(ipN / 250) % 250}.${(ipN++ % 250) + 1}`;
const savedEnv = { ...process.env };

type Prisma = Awaited<ReturnType<typeof db>>;
type Overrides = Parameters<typeof import("@/server/services/cancellation.service").createCancellationService>[0];
let prisma: Prisma;
let fx: CustomerFixtures;
let A: CustomerFixture;
let ops: StaffFixture;
let svc: typeof import("@/server/services/cancellation.service");
let engine: typeof import("@/server/services/supplier-booking.service").supplierBookingService;
let queue: typeof import("@/server/services/ops-queue.service").opsQueueService;
/** The real list of an order's tickets; the suite puts an empty one in its place. */
let ticketsOf: typeof import("@/server/services/document.service").documentService.listForOrder;

const as = (role: RoleCode): Actor => ({ type: "admin", id: ops.id, roles: [role], permissions: new Set(ROLE_PERMISSIONS[role]) });

/** One run that reaches every open request, manual ones too: their own budget is small by default. */
const EVERY = { max: 500, manual: { max: 500, ms: 60_000 } };
const providerOrder = (o: Pick<InstantOrder, "paymentId">) => `zz-po-${o.paymentId}`;

/**
 * The payment provider a manual refund reads first. `answer` changes what one
 * read says; `after` runs once that answer is made, before Outly gets it.
 */
function provider(opts: { over?: Partial<GatewayPaymentSnapshot>; answer?: () => Promise<GatewayOutcome>; after?: () => Promise<unknown> } = {}) {
  const getPayment = vi.fn(async (gatewayPaymentId: string): Promise<GatewayOutcome> => {
    if (opts.answer) return opts.answer();
    const p = await prisma.payment.findFirstOrThrow({ where: { gatewayPaymentId } });
    const payment: GatewayPaymentSnapshot = {
      providerPaymentId: gatewayPaymentId,
      providerOrderId: p.providerOrderId,
      accountId: p.providerAccountId!,
      status: "captured",
      currency: "AED",
      amountMinor: p.amountMinor,
      capturedMinor: p.capturedMinor,
      refundedMinor: p.refundedMinor,
      method: "card",
      threeDs: "passed",
      risk: "normal",
      authorizedAt: null,
      authorizationExpiresAt: null,
      ...opts.over,
    };
    await opts.after?.();
    return { kind: "ok", payment };
  });
  const gateway = { account: () => ({ provider: "fake_aed_card", environment: "test", accountId: "zz-acct", rail: "aed_card" }), getPayment };
  return { getPayment, overrides: { gateways: { forProvider: () => gateway } as never } satisfies Overrides };
}

/**
 * A payment provider with its own list of refunds, and Outly's real refund
 * driver on it. `answers` says what happens to the next refunds Outly sends
 * (then `ok`): `down` never left, `lost` was made but its answer never came,
 * `never` was sent and not made. Refunds stay pending, so none settles here.
 */
async function bank(o: InstantOrder, answers: Array<"ok" | "down" | "lost" | "never"> = [], now = () => new Date()) {
  const { createRefundDriver } = await import("@/server/payments/refunds");
  const made: Array<{ providerRefundId: string; reference: string | null; amountMinor: bigint; status: "pending" | "succeeded" }> = [];
  const add = (reference: string | null, amountMinor: bigint, status: "pending" | "succeeded") => {
    const r = { providerRefundId: `zz_re_${o.id}_${made.length}`, reference, amountMinor, status };
    made.push(r);
    return r;
  };
  const read = provider();
  const state = { listed: true };
  const getPayment = vi.fn(async (id: string) => {
    const a = await read.getPayment(id);
    return a.kind === "ok" ? { ...a, payment: { ...a.payment, refundedMinor: made.reduce((sum, r) => sum + r.amountMinor, 0n) } } : a;
  });
  const refund = vi.fn(async (_payment: string, amountMinor: bigint, key: string) => {
    const answer = answers.shift() ?? "ok";
    if (answer === "down") return { kind: "unknown" as const, sent: false, reason: "zz_down" };
    if (answer === "never") return { kind: "unknown" as const, sent: true, reason: "timeout" };
    // No memory of keys: whatever arrives is made, as after a key has expired.
    const r = add(key, amountMinor, "pending");
    return answer === "lost" ? { kind: "unknown" as const, sent: true, reason: "timeout" } : { kind: "accepted" as const, providerRefundId: r.providerRefundId };
  });
  const listRefunds = vi.fn(async () => (state.listed ? { ok: true as const, refunds: [...made] } : { ok: false as const, reason: "timeout" }));
  const gateway = { account: () => ({ provider: "fake_aed_card", environment: "test", accountId: "zz-acct", rail: "aed_card" }), getPayment, refund, listRefunds, getRefund: async () => ({ status: "pending" }) };
  const gateways = { forProvider: () => gateway } as never;
  const driver = createRefundDriver({ gateways, now });
  const run = async (id: string, overrides: Overrides = {}) => service({ gateways, driveRefund: driver.drive, now, ...overrides }).advance((await row(id)) as never);
  return { made, refund, getPayment, listRefunds, state, gateways, driver, run, dashboard: (amountMinor: bigint) => add(null, amountMinor, "succeeded"), own: add };
}

const service = (overrides: Overrides = {}) => svc.createCancellationService({ ...provider().overrides, ...overrides });

async function stepped(label: string, over: Partial<InstantOrderOptions> = {}): Promise<InstantOrder> {
  const o = await instantOrder(prisma, run, fx, {
    label,
    owner: { kind: "customer", customerId: A.id },
    sagaState: "fulfilled",
    capturedMinor: PAYABLE,
    bookingState: "confirmed",
    issuesTicketsAtConfirm: "no",
    freeCancellationUntilUtc: "2020-01-01T00:00:00.000Z",
    ...over,
  });
  const quote = await prisma.quote.findUniqueOrThrow({ where: { id: o.quoteId } });
  const [line] = quote.lines as Record<string, unknown>[];
  await prisma.quote.update({ where: { id: o.quoteId }, data: { lines: [{ ...line, refundSteps: STEPS }] as never } });
  await prisma.payment.update({ where: { id: o.paymentId }, data: { providerOrderId: providerOrder(o) } });
  return o;
}

async function desk(label: string, over: Partial<InstantOrderOptions> = {}): Promise<InstantOrder> {
  const o = await stepped(label, over);
  await prisma.order.update({ where: { id: o.id }, data: { rail: "assisted" } });
  await prisma.orderItem.update({ where: { id: o.itemId }, data: { fulfilmentOrigin: "staff_desk" } });
  return o;
}

const cancel = (o: InstantOrder, expectedPercent?: number, overrides: Overrides = {}) =>
  service(overrides).request({ orderId: o.id, orderItemId: o.itemId, kind: "cancel", via: "customer", expectedPercent });

/** A manual request at 75% on a fresh order. */
async function asked(label: string, over: Partial<InstantOrderOptions> = {}) {
  const o = await stepped(label, over);
  const r = await cancel(o, 75);
  expect(r).toMatchObject({ ok: true, status: "requested" });
  return { o, id: (r as { requestId: string }).requestId };
}

const row = (id: string) => prisma.cancellationRequest.findUniqueOrThrow({ where: { id } });
const rows = (o: InstantOrder) => prisma.cancellationRequest.findMany({ where: { orderItemId: o.itemId } });
const refunds = (o: InstantOrder) => prisma.refund.findMany({ where: { orderItemId: o.itemId } });
const booking = (o: InstantOrder) => prisma.supplierBooking.findUniqueOrThrow({ where: { id: o.bookingId! } });
const wallet = (o: InstantOrder) => prisma.ledgerEntry.findMany({ where: { supplierBookingId: o.bookingId!, book: "supplier_wallet" }, select: { kind: true, amountMinor: true } });

async function snapshot(o: InstantOrder, over: Partial<SupplierSnapshot> & Record<string, unknown> = {}): Promise<SupplierSnapshot> {
  const b = await booking(o);
  return {
    ref: b.supplierBookingId!,
    status: "CANCELLED",
    rawStatus: 4,
    bookingReference: b.clientRef,
    offerExternalId: "2",
    tourExternalId: "1",
    serviceDate: "2030-01-15",
    timeSlotId: null,
    startMinutes: 600,
    adults: 2,
    children: 0,
    infants: 0,
    chargedNetMinor: null,
    externalInProgress: null,
    externalFailed: null,
    holdExpiresAtUtc: null,
    ticketsIssued: null,
    ...over,
  } as SupplierSnapshot;
}

/** A TravelDesk connection that answers one status read, and fails the test if a cancel is ever sent. */
function travelDesk(answer: ReadOutcome | (() => Promise<ReadOutcome>), over: Partial<HandCancelDeps> = {}) {
  const readStatus = vi.fn(async () => (typeof answer === "function" ? answer() : answer));
  const cancelCall = vi.fn(async () => {
    throw new Error("no API cancel may be sent");
  });
  const adapter = { readStatus, cancel: cancelCall, account: async () => ({ accountId: null }) } as unknown as HandCancelDeps["adapter"];
  return { readStatus, cancelCall, adapter, overrides: { handCancelDeps: () => ({ adapter, environment: "test" as const, supplierCode: CODE, readLimits: readLimits(1_000), ...over }) } };
}

const check = (o: InstantOrder, id: string, overrides: Overrides, actor: Actor = as("ops")) => service(overrides).checkManual(actor, { orderId: o.id, requestId: id });
/** "TravelDesk refused". Without `overrides` TravelDesk clearly shows the booking still confirmed. */
const refuse = async (o: InstantOrder, id: string, actor: Actor = as("ops"), overrides?: Overrides) =>
  service(overrides ?? travelDesk({ kind: "found", snapshot: await snapshot(o, { status: "CONFIRMED", rawStatus: 2 }) }).overrides)
    .refuseManual(actor, { orderId: o.id, requestId: id });
const REFUSED = { ok: true, outcome: "refused", created: true };
/** TravelDesk shows it cancelled. `returned`: what was recorded before, or null. */
const cancelledThere = (maxPercent: number, returned: number | null = null) => ({ ok: true, outcome: "cancelled", maxPercent, returnedPercent: returned, refundMinor: returned === null ? null : String((PAYABLE * BigInt(returned)) / 100n), currency: "AED" });
const GOES_AHEAD = cancelledThere(75);
const EVIDENCE = "zz call note 7731";
/** "TravelDesk returns N%", as staff record it. */
const record = (o: Pick<InstantOrder, "id">, id: string, percent: number, over: { actor?: Actor; overrides?: Overrides; evidence?: string } = {}) =>
  service(over.overrides).recordReturned(over.actor ?? as("ops"), { orderId: o.id, requestId: id, percent, evidence: over.evidence ?? EVIDENCE });
const RECORDED = (percent: number) => ({ ok: true, returnedPercent: percent, refundMinor: String((PAYABLE * BigInt(percent)) / 100n), currency: "AED" });

/** The real payment saga, on a payment provider that shows this order's payment captured. No refund is sent on. */
async function sagaOn(o: InstantOrder) {
  const { createPaymentSaga, dbBookingStateReader } = await import("@/server/payments/saga");
  const providerOrderId = providerOrder(o);
  const p = await prisma.payment.findUniqueOrThrow({ where: { id: o.paymentId } });
  const voided = vi.fn(async () => ({ kind: "failed", definite: true, code: "zz" }));
  const gateway = {
    account: () => ({ provider: p.provider, environment: p.environment, accountId: p.providerAccountId }),
    capabilities: () => ({ authorization: "hold", release: "void", authorizationLifetimeMs: null, partialCapture: false, multipleCapture: false, webhookSignedTimestamp: true, webhookSigned: true }),
    getPayment: async () => ({
      kind: "ok",
      payment: { providerPaymentId: p.gatewayPaymentId, providerOrderId, accountId: p.providerAccountId, status: "captured", currency: p.currency, amountMinor: p.amountMinor, capturedMinor: p.amountMinor, refundedMinor: 0n, method: "card", threeDs: "passed", risk: "normal", authorizedAt: null, authorizationExpiresAt: null },
    }),
    void: voided,
  };
  const releaseHold = vi.fn();
  const saga = createPaymentSaga({
    gateways: { forRail: () => gateway, forProvider: () => gateway } as never,
    engine: { startAttempt: vi.fn(), confirmIfPaid: vi.fn(), releaseHold, confirmSendBy: vi.fn() } as never,
    bookings: dbBookingStateReader,
    refunds: { drive: async () => "requested", driveOpen: async () => 0 } as never,
    now: () => new Date(),
  });
  return { saga, gateway, voided, releaseHold, providerPaymentId: p.gatewayPaymentId! };
}
const audits = (entityId: string, action: string) => prisma.auditLog.count({ where: { entityId, action } });

describe.skipIf(!dbEnabled)("partial refund steps: cancelled by hand (doc 32)", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    process.env.TRUST_PROXY_IP_HEADERS = "true";
    resetEnvCache();
    prisma = await db();
    svc = await import("@/server/services/cancellation.service");
    engine = (await import("@/server/services/supplier-booking.service")).supplierBookingService;
    queue = (await import("@/server/services/ops-queue.service")).opsQueueService;
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    A = await createCustomer(run, syntheticPhone(run, 95));
    ops = await createStaff(run, "ops", ["ops"]);
    const { documentService } = await import("@/server/services/document.service");
    ticketsOf = documentService.listForOrder.bind(documentService);
    vi.spyOn(documentService, "listForOrder").mockImplementation(async () => []);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = { ...savedEnv };
    resetEnvCache();
    if (!prisma || !fx) return;
    assertDisposableDb();
    const bookingIds = (await prisma.supplierBooking.findMany({ where: { supplierId: fx.supplierId }, select: { id: true } })).map((b) => b.id);
    // The two append-only tables only, triggers off for this transaction (as in group-c-documents.db.test.ts).
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRaw`DELETE FROM ledger_entries WHERE supplier_booking_id = ANY(${bookingIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM supplier_booking_events WHERE supplier_booking_id = ANY(${bookingIds}::uuid[])`;
    });
    await prisma.$executeRaw`DELETE FROM supplier_account_leases WHERE supplier_id = ${fx.supplierId}::uuid`;
    await prisma.setting.deleteMany({ where: { OR: [{ key: { startsWith: `supplier_budget.${CODE}.` } }, { key: "cancellation.manual_cursor" }, { key: `supplier_reconcile.${CODE}.test` }] } });
    // Also the refunds of the second items made here, which the fixtures do not know.
    await prisma.cancellationRequest.deleteMany({ where: { orderId: { in: fx.orders.map((o) => o.id) } } });
    await prisma.customerRemedy.deleteMany({ where: { orderId: { in: fx.orders.map((o) => o.id) } } });
    await prisma.refund.deleteMany({ where: { orderItem: { orderId: { in: fx.orders.map((o) => o.id) } } } });
    await cleanupCustomerRows(prisma, fx);
    await cleanupBusinessRows(run);
    await cleanupPeople(run);
  });

  describe("asking", () => {
    it("through the route: the page's percent must be the one due now, and the row says who must act", async () => {
      const { POST } = await import("@/app/api/orders/[reference]/cancellation/route");
      const { GET } = await import("@/app/api/orders/[reference]/status/route");
      const o = await stepped("route");
      const post = (body: object) =>
        POST(apiRequest(`/api/orders/${o.reference}/cancellation`, { body: { orderItemId: o.itemId, kind: "cancel", ...body }, cookie: A.cookie, headers: { "x-real-ip": nextIp() } }), params({ reference: o.reference }));
      const view = async () => {
        const body = await (await GET(apiRequest(`/api/orders/${o.reference}/status`, { cookie: A.cookie, headers: { "x-real-ip": nextIp() } }), params({ reference: o.reference }))).json();
        expect(forbiddenKeys(body)).toEqual([]);
        return body.items[0];
      };
      expect((await view()).cancellation).toEqual({ kind: "partial", percent: 75, refundMinor: "33750", currency: "AED", untilUtc: UNTIL_75 });

      // 100: the full window closed while the page was open. None: a page from before the steps. 50: not open yet.
      for (const body of [{ expectedPercent: 100 }, {}, { expectedPercent: 50 }]) {
        const res = await post(body);
        expect(res.status, JSON.stringify(body)).toBe(409);
        expect((await res.json()).error).toMatchObject({ code: "NOT_ELIGIBLE", reason: "step_passed" });
      }
      for (const bad of [0, 101, 74.5, "75"]) expect((await post({ expectedPercent: bad })).status).toBeGreaterThanOrEqual(400);
      expect(await rows(o)).toHaveLength(0);

      const res = await post({ expectedPercent: 75 });
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ status: "requested" });
      const [r] = await rows(o);
      expect(r).toMatchObject({ kind: "supported", status: "requested", requestedVia: "customer", reasonCode: "manual_supplier_cancel", supplierBookingId: o.bookingId, refundId: null, closedAt: null });
      expect(r.attentionRequiredAt).not.toBeNull();
      expect(r.eligibility).toMatchObject({ outcome: "partial", mode: "manual", lockedPercent: 75, lockedStepUntilUtc: UNTIL_75 });
      expect(JSON.stringify(r.eligibility)).not.toMatch(/45000|33750|Minor/);
      expect((await view()).cancellation).toMatchObject({ kind: "requested", status: "requested", partial: { percent: 75, refundMinor: "33750", currency: "AED", upTo: true } });
    });

    it("a double press makes one request", async () => {
      const o = await stepped("double");
      const both = await Promise.all([cancel(o, 75), cancel(o, 75)]);
      expect(both.every((r) => r.ok)).toBe(true);
      expect(await rows(o)).toHaveLength(1);
      expect(await cancel(o, 75)).toMatchObject({ ok: true, status: "requested" });
      expect(await rows(o)).toHaveLength(1);
    });

    it("the step that is open when asked decides; past the last one nothing can be asked", async () => {
      const o = await stepped("later");
      expect(await cancel(o, 75, { now: IN_50 })).toEqual({ ok: false, reason: "not_eligible", ineligible: "step_passed" });
      expect(await cancel(o, 50, { now: () => new Date(UNTIL_50) })).toEqual({ ok: false, reason: "not_eligible", ineligible: "past_deadline" });
      expect(await rows(o)).toHaveLength(0);
      expect(await cancel(o, 50, { now: IN_50 })).toMatchObject({ ok: true });
      expect((await rows(o))[0].eligibility).toMatchObject({ lockedPercent: 50 });
    });

    it("in the free window the full cancel works as before, with or without the percent", async () => {
      for (const expected of [undefined, 100]) {
        const o = await stepped(`free-${expected ?? "none"}`, { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z" });
        expect(await cancel(o, expected)).toMatchObject({ ok: true, status: "cancelling" });
        const [r] = await rows(o);
        expect(r).toMatchObject({ reasonCode: null, attentionRequiredAt: null });
        expect(r.eligibility).not.toHaveProperty("mode");
        expect(await prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId!, kind: "cancel" } })).toBe(1);
        // Not left for the runs below: without its job the request would go to our team.
        await prisma.supplierJob.deleteMany({ where: { supplierBookingId: o.bookingId! } });
        await prisma.cancellationRequest.update({ where: { id: r.id }, data: { status: "refused", closedAt: new Date() } });
      }
    });

    it("the Desk: staff with both permissions, audited on the request and the file; the client asks our team", async () => {
      const o = await desk("desk");
      const s = service();
      const ask = (actor: Actor, expectedPercent?: number) => s.staffRequest(actor, { orderId: o.id, orderItemId: o.itemId, kind: "cancel", expectedPercent });
      await expect(ask(as("agent"), 75)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(ask({ ...as("ops"), permissions: new Set(["orders.cancel"]) }, 75)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await cancel(o, 75)).toEqual({ ok: false, reason: "not_eligible", ineligible: "not_supported" });
      expect(await ask(as("ops"))).toMatchObject({ ok: false, refusal: "step_passed" });
      expect(await rows(o)).toHaveLength(0);

      const shown = (await queue.orderDetail(as("ops"), o.reference))!;
      expect(shown.items[0]).toMatchObject({ staffCancellation: { allowed: true, percent: 75, refundMinor: "33750", untilUtc: UNTIL_75 }, manualCancellation: null });

      const r = await ask(as("ops"), 75);
      expect(r).toMatchObject({ ok: true, status: "requested", created: true, manual: true, refundMinor: "33750" });
      expect(await ask(as("ops"), 75)).toMatchObject({ ok: true, created: false, manual: true, refundMinor: "33750" });
      const id = (r as { requestId: string }).requestId;
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "order.cancel_requested" } });
      expect(audit).toMatchObject({ actorId: ops.id, after: { codes: { via: "staff", outcome: "partial" }, counts: { refundPercent: 75 } } });

      const after = (await queue.orderDetail(as("readonly"), o.reference))!;
      expect(after.items[0]).toMatchObject({ staffCancellation: null, manualCancellation: { requestId: id, percent: 75, maxMinor: "33750", payableMinor: "45000", returnedPercent: null, returnedMinor: null, currency: "AED", stepUntilUtc: UNTIL_75, supplierCancelled: false } });
      expect(after.cancellations).toMatchObject([{ id, reason: "Ask TravelDesk to cancel it by hand" }]);
      expect(JSON.stringify(after.cancellations)).not.toContain("eligibility");
    });

    describe("a Desk client who asked our team keeps the step they asked in, once and while they still wait", () => {
      const asksOurTeam = async (o: InstantOrder, now?: Date) => {
        const r = await service(now ? { now: () => now } : {}).request({ orderId: o.id, orderItemId: o.itemId, kind: "exception", via: "customer" });
        expect(r).toMatchObject({ ok: true, status: "exception_open", created: true });
        return (r as { requestId: string }).requestId;
      };
      const close = (id: string, reasonCode = "declined") => prisma.cancellationRequest.update({ where: { id }, data: { status: "exception_closed", reasonCode, closedAt: new Date(), attentionRequiredAt: null } });
      const staffAsk = (o: InstantOrder, expectedPercent: number, now = IN_50) => service({ now }).staffRequest(as("ops"), { orderId: o.id, orderItemId: o.itemId, kind: "cancel", expectedPercent });
      const offer = async (o: InstantOrder, now = IN_50) => (await queue.orderDetail(as("ops"), o.reference, { now: now() }))!.items[0].staffCancellation;

      it("asked at 75%, handled at 50%: 75% is offered, accepted, locked and refunded, and the client's request is closed with it", async () => {
        const o = await desk("desk-asked");
        const exception = await asksOurTeam(o);
        expect(await offer(o)).toEqual({ allowed: true, percent: 75, byHand: true, refundMinor: "33750", currency: "AED", untilUtc: UNTIL_75, fixedByClient: true });
        // A refused press leaves the client's request open.
        expect(await staffAsk(o, 50)).toMatchObject({ ok: false, refusal: "step_passed" });
        expect(await row(exception)).toMatchObject({ status: "exception_open", closedAt: null });

        const r = await staffAsk(o, 75);
        expect(r).toMatchObject({ ok: true, created: true, manual: true, refundMinor: "33750" });
        const id = (r as { requestId: string }).requestId;
        expect((await row(id)).eligibility).toMatchObject({ lockedPercent: 75, lockedStepUntilUtc: UNTIL_75, clientAskedAt: expect.any(String) });
        expect(await row(exception)).toMatchObject({ status: "exception_closed", reasonCode: "handled_by_staff_cancel", closedAt: expect.any(Date), attentionRequiredAt: null });
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: exception, action: "order.cancel_exception_handled" } });
        expect(audit).toMatchObject({ actorId: ops.id, after: { ids: { handledByRequestId: id } } });
        expect(await staffAsk(o, 75)).toMatchObject({ ok: true, created: false, requestId: id });
        // That step was already over, so once staff clear the first flag it is no deadline to warn about.
        await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
        await service({ now: IN_50 }).advanceOpen(EVERY);
        expect(await row(id)).toMatchObject({ reasonCode: "manual_supplier_cancel", attentionRequiredAt: null });

        await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
        expect(await record(o, id, 75)).toEqual(RECORDED(75));
        await service({ now: IN_50 }).advanceOpen(EVERY);
        expect(await refunds(o)).toMatchObject([{ amountMinor: P75 }]);
      });

      it("a request that was declined or handled counts no more", async () => {
        for (const reasonCode of ["declined", "handled_offline"]) {
          const o = await desk(`desk-${reasonCode}`);
          await close(await asksOurTeam(o), reasonCode);
          expect(await offer(o)).toMatchObject({ allowed: true, percent: 50, untilUtc: UNTIL_50, fixedByClient: false });
          expect(await staffAsk(o, 75)).toMatchObject({ ok: false, refusal: "step_passed" });
          const near = () => new Date("2030-01-14T12:00:00.000Z");
          expect(await offer(o, near)).toMatchObject({ allowed: false });
          expect(await staffAsk(o, 75, near)).toMatchObject({ ok: false, refusal: "past_deadline" });
        }
      });

      it("used once: after TravelDesk refused, the same ask gives nothing near the start; a new one counts from its own time", async () => {
        const o = await desk("desk-once");
        await asksOurTeam(o);
        const r = await staffAsk(o, 75);
        expect(await refuse(o, (r as { requestId: string }).requestId)).toEqual(REFUSED);
        const near = () => new Date("2030-01-14T12:00:00.000Z");
        expect(await offer(o, near)).toMatchObject({ allowed: false });
        expect(await staffAsk(o, 75, near)).toMatchObject({ ok: false, refusal: "past_deadline" });
        await asksOurTeam(o, IN_50());
        expect(await offer(o, near)).toMatchObject({ allowed: true, percent: 50, fixedByClient: true });
        expect(await staffAsk(o, 50, () => new Date("2030-01-15T07:00:00.000Z"))).toMatchObject({ ok: false, refusal: "activity_started" });
        expect(await staffAsk(o, 50, near)).toMatchObject({ ok: true, refundMinor: "22500" });
      });

      it("a request about another booking of the item fixes nothing and is not closed", async () => {
        const o = await desk("desk-other-booking");
        const exception = await asksOurTeam(o);
        await prisma.cancellationRequest.update({ where: { id: exception }, data: { supplierBookingId: null } });
        expect(await offer(o)).toBeNull();
        expect(await staffAsk(o, 75)).toMatchObject({ ok: false, refusal: "client_request_open" });
        expect(await staffAsk(o, 50)).toMatchObject({ ok: false, refusal: "client_request_open" });
        expect((await row(exception)).closedAt).toBeNull();
      });

      it("pressed twice at once, or while the request is being declined: one request at most, and never a closed ask's step", async () => {
        const o = await desk("desk-race");
        await asksOurTeam(o);
        const both = await Promise.all([staffAsk(o, 75), staffAsk(o, 75)]);
        expect(both.filter((r) => r.ok && r.created)).toHaveLength(1);
        expect(await rows(o)).toHaveLength(2);

        for (let i = 0; i < 5; i++) {
          const d = await desk(`desk-race-${i}`);
          const exception = await asksOurTeam(d);
          const declined = () => prisma.cancellationRequest.updateMany({ where: { id: exception, closedAt: null }, data: { status: "exception_closed", reasonCode: "declined", closedAt: new Date() } });
          const [asked, closed] = await Promise.all([staffAsk(d, 75), declined()]);
          if (closed.count) expect(asked).toMatchObject({ ok: false, refusal: "step_passed" });
          else expect(asked).toMatchObject({ ok: true, created: true });
          expect(await rows(d)).toHaveLength(closed.count ? 1 : 2);
        }
      });

      describe("asked while it was free, and our team acts late: up to 100%, by hand", () => {
        const FREE_UNTIL = "2030-01-11T06:00:00.000Z";
        const askedFree = async (label: string) => {
          const o = await desk(label, { freeCancellationUntilUtc: FREE_UNTIL });
          return { o, exception: await asksOurTeam(o) };
        };
        const late = async (label: string) => {
          const { o, exception } = await askedFree(label);
          const r = await staffAsk(o, 100);
          expect(r).toMatchObject({ ok: true, created: true, manual: true, refundMinor: "45000", status: "requested" });
          return { o, exception, id: (r as { requestId: string }).requestId };
        };
        const jobs = (o: InstantOrder) => prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId!, kind: "cancel" } });

        it("offered and locked at 100%; no cancel is sent, the ticket is not held back, and what TravelDesk returns is refunded", async () => {
          const { o, exception } = await askedFree("desk-asked-free");
          expect(await offer(o)).toEqual({ allowed: true, percent: 100, byHand: true, refundMinor: "45000", currency: "AED", untilUtc: FREE_UNTIL, fixedByClient: true });
          // The lower step of the day is not accepted by mistake.
          expect(await staffAsk(o, 50)).toMatchObject({ ok: false, refusal: "step_passed" });
          const r = await staffAsk(o, 100);
          const id = (r as { requestId: string }).requestId;
          expect((await row(id)).eligibility).toMatchObject({ mode: "manual", lockedPercent: 100, askedInTime: true, clientAskedAt: expect.any(String) });
          expect(await row(exception)).toMatchObject({ status: "exception_closed", reasonCode: "handled_by_staff_cancel" });
          const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "order.cancel_requested" } });
          expect(audit).toMatchObject({ after: { codes: { basis: "client_asked_in_time" }, counts: { refundPercent: 100 } } });

          await service({ now: IN_50 }).advanceOpen(EVERY);
          expect(await jobs(o)).toBe(0);
          expect(await row(id)).toMatchObject({ status: "requested", refundId: null });
          const shown = (await queue.orderDetail(as("ops"), o.reference))!.items[0].manualCancellation;
          expect(shown).toMatchObject({ requestId: id, percent: 100, maxMinor: "45000", returnedPercent: null, late: false });
          expect(cancelMayHaveLanded((await row(id)).eligibility)).toBe(false);

          await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
          // Asked in time or not: the client gets what TravelDesk returns.
          await service({ now: IN_50 }).advanceOpen(EVERY);
          expect(await refunds(o)).toEqual([]);
          expect(await record(o, id, 60)).toEqual(RECORDED(60));
          await service({ now: IN_50 }).advanceOpen(EVERY);
          expect(await refunds(o)).toMatchObject([{ amountMinor: 27_000n }]);
          expect(await jobs(o)).toBe(0);
        });

        it("TravelDesk does not cancel it: nothing is refunded, and nothing is left open", async () => {
          const { o, id } = await late("desk-late-refused");
          expect(await refuse(o, id)).toEqual(REFUSED);
          expect(await row(id)).toMatchObject({ status: "refused", reasonCode: "supplier_refused_manual", closedAt: expect.any(Date) });
          expect((await rows(o)).filter((r) => r.closedAt === null)).toEqual([]);
          await service({ now: IN_50 }).advanceOpen(EVERY);
          expect(await refunds(o)).toHaveLength(0);
          expect((await booking(o)).state).toBe("confirmed");
          // Pressed again: the same answer. Nothing can be recorded on it any more.
          expect(await refuse(o, id)).toEqual({ ok: true, outcome: "refused", created: false });
          expect(await record(o, id, 100)).toEqual({ ok: false, reason: "ended" });
          expect(await rows(o)).toHaveLength(2);
        });

        /** Staff press while it is still free, so an ordinary cancel is sent. */
        const inTime = async (label: string) => {
          const { o } = await askedFree(label);
          const r = await staffAsk(o, 100, () => new Date());
          expect(r).toMatchObject({ ok: true, created: true, manual: false, status: "cancelling" });
          return { o, id: (r as { requestId: string }).requestId };
        };
        const stillOpen = async (o: InstantOrder) => (await rows(o)).filter((r) => r.closedAt === null);

        it("staff pressed in time, and TravelDesk refused the cancel: it ends, and nothing is left open", async () => {
          const { o, id } = await inTime("desk-in-time-refused");
          await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancel_refused", closedAt: new Date() } });
          // Two runs reach it at once: it ends once.
          const waiting = (await row(id)) as never;
          expect(await Promise.all([service().advance(waiting), service().advance(waiting)])).toEqual(["refused", "refused"]);
          expect(await row(id)).toMatchObject({ status: "refused", reasonCode: "cancel_refused", closedAt: expect.any(Date) });
          expect(await stillOpen(o)).toEqual([]);
          expect(await rows(o)).toHaveLength(2);
          // The staff page says that TravelDesk refused it, once the booking is known to have been confirmed.
          const { uuidv7 } = await import("@/server/lib/ids");
          await prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: o.bookingId!, kind: "state_change", fromState: "awaiting_payment", toState: "confirmed" } });
          expect(await offer(o)).toEqual({ allowed: false, canAskManager: false, message: "TravelDesk refused to cancel it. The booking and its ticket stand." });
          // A later run changes nothing.
          await service().advanceOpen(EVERY);
          expect(await rows(o)).toHaveLength(2);
          expect(await refunds(o)).toEqual([]);
        });

        it("staff pressed in time, and the call failed: by hand; a cancel that lands after the refusal opens a new request", async () => {
          const { o, id } = await inTime("desk-in-time-failed");
          await prisma.supplierJob.updateMany({ where: { supplierBookingId: o.bookingId! }, data: { status: "succeeded" } });
          await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "outcome_unknown" } });
          await service().advance((await row(id)) as never);
          await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "confirmed", errorCode: "cancel_unknown_not_cancelled" } });
          const later = (ms: number) => () => new Date(Date.now() + ms);
          expect(await service({ now: later(60_000) }).advance((await row(id)) as never)).toBe("requested");
          // Sent before, so its ticket stays hidden.
          expect(cancelMayHaveLanded((await row(id)).eligibility)).toBe(true);
          expect((await queue.orderDetail(as("ops"), o.reference))!.items[0].manualCancellation).toMatchObject({ percent: 100, returnedPercent: null });

          expect(await refuse(o, id)).toEqual(REFUSED);
          expect(await stillOpen(o)).toEqual([]);
          const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
          await service({ ...td.overrides, now: later(1.1 * 3_600_000) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
          expect(await stillOpen(o)).toMatchObject([{ kind: "supported", status: "requested", reasonCode: "cancelled_after_end" }]);
          expect(await refunds(o)).toEqual([]);
        });

        describe("staff are warned before the free time ends, and once it has ended", () => {
          const H = 3_600_000;
          /** One run, so many hours after the free time ends (less than 0: before). Only the warnings matter here. */
          const run = (hours: number) => service({ now: () => new Date(Date.parse(FREE_UNTIL) + hours * H) }).advanceOpen({ max: 0, manual: { max: 0, ms: 0 } });
          const flags = async (id: string) => {
            const { attentionRequiredAt, reasonCode, status } = await row(id);
            return { flaggedAt: attentionRequiredAt?.toISOString() ?? null, reasonCode, status };
          };
          const cleared = (id: string) => prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
          const NEAR = "client_ask_near_deadline";
          const PASSED = "client_ask_deadline_passed";

          it("not earlier than 2 hours before, then once, and once more after it, although nobody cleared the first", async () => {
            const { o, exception } = await askedFree("warn");
            const before = await flags(exception);
            const asked = (await row(exception)).updatedAt;
            const stamp = () => queue.pageStamp(as("ops"), o.reference);
            const page = await stamp();
            // The Desk names the same time, read from the facts this request stored.
            const { DESK_ORDER_SELECT, orderFactsOf } = await import("@/server/staffdesk/desk-status.service");
            const onDesk = orderFactsOf(await prisma.order.findUniqueOrThrow({ where: { id: o.id }, select: DESK_ORDER_SELECT })).items[0]!.cancel;
            expect(onDesk).toMatchObject({ kind: "asked", free: { until: FREE_UNTIL, start: expect.stringMatching(/^2030-01-1\dT/) } });
            await run(-2.1);
            expect(await flags(exception)).toEqual({ ...before, flaggedAt: null });
            await run(-2);
            const near = { flaggedAt: "2030-01-11T04:00:00.000Z", reasonCode: NEAR, status: "exception_open" };
            expect(await flags(exception)).toEqual(near);
            const flagged = await stamp();
            expect(flagged).not.toBe(page);
            const listed = (await queue.orderDetail(as("ops"), o.reference))!.cancellations.find((c) => c.id === exception)!;
            expect(listed.reason).toMatch(/^The client asked to cancel\. Cancel it before free cancellation ends/);
            await run(-0.1);
            expect(await flags(exception)).toEqual(near);
            await run(0);
            const passed = { flaggedAt: FREE_UNTIL, reasonCode: PASSED, status: "exception_open" };
            expect(await flags(exception)).toEqual(passed);
            expect(await stamp()).not.toBe(flagged);
            await run(5);
            expect(await flags(exception)).toEqual(passed);
            // The client's "Last update" and the age in the refunds queue stay as they were.
            expect((await row(exception)).updatedAt).toEqual(asked);
            // It is a flag and nothing more: no cancel, no refund, and the staff cancel works and takes the flag away.
            expect(await jobs(o)).toBe(0);
            expect(await refunds(o)).toEqual([]);
            expect(await staffAsk(o, 100)).toMatchObject({ ok: true, manual: true, refundMinor: "45000" });
            expect(await row(exception)).toMatchObject({ status: "exception_closed", attentionRequiredAt: null, reasonCode: "handled_by_staff_cancel" });
          });

          it("a flag staff cleared does not come back for the same reason", async () => {
            const { exception } = await askedFree("warn-cleared");
            await run(-1);
            await cleared(exception);
            await run(-0.5);
            expect(await flags(exception)).toMatchObject({ flaggedAt: null, reasonCode: NEAR });
            await run(1);
            expect(await flags(exception)).toMatchObject({ flaggedAt: "2030-01-11T07:00:00.000Z", reasonCode: PASSED });
            await cleared(exception);
            await run(2);
            expect(await flags(exception)).toMatchObject({ flaggedAt: null, reasonCode: PASSED });
          });

          it("also when the system can no longer cancel it, because a manager must act by hand", async () => {
            const { uuidv7 } = await import("@/server/lib/ids");
            const { o, exception } = await askedFree("warn-tickets");
            const id = uuidv7();
            const hex = id.replaceAll("-", "");
            await prisma.supplierDocument.create({
              data: { id, supplierBookingId: o.bookingId!, orderId: o.id, orderItemId: o.itemId, kind: "tickets_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: `test/${hex}`, contentType: "application/pdf", byteSize: 10, sha256: hex + hex, customerVisible: true },
            });
            await run(-1);
            expect(await flags(exception)).toMatchObject({ reasonCode: NEAR, flaggedAt: "2030-01-11T05:00:00.000Z" });
            await cleared(exception);
            await run(1);
            expect(await flags(exception)).toMatchObject({ reasonCode: PASSED, flaggedAt: "2030-01-11T07:00:00.000Z" });
            expect(await staffAsk(o, 100)).toMatchObject({ ok: false });
          });

          it("two runs at once raise it once, and nobody else's request gets one", async () => {
            const { exception } = await askedFree("warn-twice");
            // Asked after the free time, sold on the website, sent by staff, about an older booking, not to be cancelled, already started.
            const none: string[] = [];
            const lateAsk = await desk("warn-late-ask");
            none.push(await asksOurTeam(lateAsk));
            const after = await desk("warn-asked-after", { freeCancellationUntilUtc: FREE_UNTIL });
            none.push(await asksOurTeam(after, new Date(FREE_UNTIL)));
            const website = await stepped("warn-website", { freeCancellationUntilUtc: FREE_UNTIL });
            const staff = await desk("warn-staff", { freeCancellationUntilUtc: FREE_UNTIL });
            const { uuidv7 } = await import("@/server/lib/ids");
            const eligibility = { freeCancellationUntilUtc: FREE_UNTIL, serviceStartUtc: "2030-01-15T06:00:00.000Z" };
            for (const [o, requestedVia, supplierBookingId] of [[website, "customer", website.bookingId], [staff, "staff", staff.bookingId]] as const) {
              const id = uuidv7();
              await prisma.cancellationRequest.create({ data: { id, orderId: o.id, orderItemId: o.itemId, supplierBookingId, kind: "exception", status: "exception_open", requestedVia, eligibility } });
              none.push(id);
            }
            const older = await askedFree("warn-older");
            await prisma.cancellationRequest.update({ where: { id: older.exception }, data: { supplierBookingId: null } });
            const refusedBooking = await askedFree("warn-not-confirmed");
            await prisma.supplierBooking.update({ where: { id: refusedBooking.o.bookingId! }, data: { state: "cancel_refused", closedAt: new Date() } });
            none.push(older.exception, refusedBooking.exception);

            const warn = vi.spyOn((await import("@/server/lib/logger")).log, "warn");
            await Promise.all([run(-1), run(-1)]);
            expect(warn.mock.calls.filter(([name, fields]) => name === "cancellation.stuck" && (fields as { requestId?: string }).requestId === exception)).toHaveLength(1);
            warn.mockRestore();
            await run(1);
            expect(await flags(exception)).toMatchObject({ reasonCode: PASSED });
            for (const id of none) expect((await flags(id)).flaggedAt).toBeNull();

            const started = await askedFree("warn-started");
            await run(24 * 5);
            expect((await flags(started.exception)).flaggedAt).toBeNull();
          });
        });

        it("inside the free window it is an ordinary full cancel, and a declined ask gives nothing later", async () => {
          const { o } = await askedFree("desk-free-still");
          expect(await offer(o, () => new Date("2030-01-10T00:00:00.000Z"))).toMatchObject({ allowed: true, percent: 100, byHand: false, fixedByClient: false });
          const d = await askedFree("desk-free-declined");
          await close(d.exception);
          expect(await offer(d.o)).toMatchObject({ allowed: true, percent: 50, fixedByClient: false });
          expect(await staffAsk(d.o, 100)).toMatchObject({ ok: false, refusal: "step_passed" });
        });
      });

      it("a request staff sent to a manager is not the client asking, and still has to be closed first", async () => {
        const o = await desk("desk-staff-ask");
        const r = await service().staffRequest(as("ops"), { orderId: o.id, orderItemId: o.itemId, kind: "exception" });
        expect(await offer(o)).toBeNull();
        expect(await staffAsk(o, 50)).toMatchObject({ ok: false, refusal: "request_open" });
        await close((r as { requestId: string }).requestId);
        expect(await offer(o)).toMatchObject({ allowed: true, percent: 50, fixedByClient: false });
      });
    });
  });

  describe("no API cancel, by any path", () => {
    const engineDeps = (adapter: HandCancelDeps["adapter"], mutations: boolean | "paid_only") => ({ adapter, environment: "test" as const, supplierCode: CODE, mutations, holder: `zz-${run}`, mutationTimeoutMs: 1_000, now: () => new Date() });

    it("not on the request, the progress step, the engine's own entry, the scheduled run or a manual run", async () => {
      const { o, id } = await asked("no-api");
      const jobs = () => prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId!, kind: "cancel" } });
      await service().advanceOpen(EVERY);
      expect(await jobs()).toBe(0);
      expect((await row(id)).status).toBe("requested");
      await expect(engine.requestCancel(o.bookingId!)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await jobs()).toBe(0);
      expect(await engine.cancelRequested(await booking(o))).toBe(false);

      // Even a cancel job that is already queued sends nothing.
      const td = travelDesk({ kind: "not_found" });
      const { uuidv7 } = await import("@/server/lib/ids");
      await prisma.supplierJob.create({ data: { id: uuidv7(), kind: "cancel", supplierBookingId: o.bookingId!, dedupeKey: `cancel:${o.bookingId}`, status: "queued", runAfter: new Date(Date.now() - 60_000) } });
      for (const mode of ["paid_only", true] as const) {
        expect(await engine.runJob("cancel", o.bookingId!, engineDeps(td.adapter, mode))).toBe("skip:manual_cancellation");
        await engine.runDueJobs(engineDeps(td.adapter, mode), { budgetMs: 5_000, maxJobs: 5 });
      }
      expect(td.cancelCall).not.toHaveBeenCalled();
      expect((await booking(o)).state).toBe("confirmed");
    });

    it("a request made while a cancel job is about to send stops it at the last check", async () => {
      const o = await stepped("send-race");
      const td = travelDesk({ kind: "not_found" });
      // The job has passed its first check and asks for the account: the client asks now.
      (td.adapter as unknown as { account: () => Promise<unknown> }).account = async () => {
        expect(await cancel(o, 75)).toMatchObject({ ok: true, status: "requested" });
        return { accountId: "default" };
      };
      expect(await engine.runJob("cancel", o.bookingId!, engineDeps(td.adapter, true))).toBe("skip:manual_cancellation");
      expect(td.cancelCall).not.toHaveBeenCalled();
      expect((await booking(o)).state).toBe("confirmed");
    });

    it("a damaged lock is still a manual request", async () => {
      for (const [i, eligibility] of [{ mode: "manual" }, { lockedPercent: null }, { lockedStepUntilUtc: UNTIL_75 }].entries()) {
        const { o, id } = await asked(`damaged-${i}`);
        await prisma.cancellationRequest.update({ where: { id }, data: { eligibility } });
        expect(await engine.cancelRequested(await booking(o))).toBe(false);
        await expect(engine.requestCancel(o.bookingId!)).rejects.toMatchObject({ code: "CONFLICT" });
      }
    });
  });

  describe("Check with TravelDesk", () => {
    it("cancelled there: the booking is marked cancelled, the request stays open, and up to the locked percent is refunded even after the step ended", async () => {
      const { o, id } = await asked("cancelled");
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      expect(await check(o, id, td.overrides)).toEqual(GOES_AHEAD);
      expect(td.readStatus).toHaveBeenCalledTimes(1);
      expect(await booking(o)).toMatchObject({ state: "cancelled", cancelledAt: expect.any(Date) });
      expect(await row(id)).toMatchObject({ status: "requested", closedAt: null, attentionRequiredAt: null });
      expect(await audits(id, "order.cancel_supplier_cancelled")).toBe(1);
      // TravelDesk gave no refund figure: the wallet book gets none.
      expect(await wallet(o)).toEqual([]);

      // Pressed again: the same answer, no second read, audit or change.
      expect(await check(o, id, td.overrides)).toMatchObject({ outcome: "cancelled" });
      expect(td.readStatus).toHaveBeenCalledTimes(1);
      expect(await audits(id, "order.cancel_supplier_cancelled")).toBe(1);

      // By now the 50% step is open; the most it can be is still 75%, and TravelDesk returned that.
      expect(await record(o, id, 75)).toEqual(RECORDED(75));
      expect(await check(o, id, td.overrides)).toEqual(cancelledThere(75, 75));
      await service({ now: IN_50 }).advanceOpen(EVERY);
      expect((await row(id)).status).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75, currency: "AED", reason: "customer_cancellation" }]);

      await service({
          driveRefund: async (refundId) => {
            await prisma.refund.update({ where: { id: refundId }, data: { status: "succeeded" } });
            return "succeeded";
          },
        })
        .advanceOpen(EVERY);
      expect(await row(id)).toMatchObject({ status: "refunded" });
      // Nothing is left to ask TravelDesk, so the page does not say so any more.
      expect((await queue.orderDetail(as("ops"), o.reference))!.cancellations).toMatchObject([{ id, status: "refunded", reason: null }]);
      expect(await refunds(o)).toHaveLength(1);
      // The order's payment is an end state: nothing opens a second, full refund later.
      expect((await prisma.paymentSaga.findUniqueOrThrow({ where: { id: o.sagaId } })).state).toBe("fulfilled");
    });

    it("the wallet book gets only TravelDesk's own refund figure: zero writes none, the whole charge is written as given", async () => {
      const zero = await asked("wallet-zero");
      expect(await check(zero.o, zero.id, travelDesk({ kind: "found", snapshot: await snapshot(zero.o, { chargedNetMinor: 30_000n, refundedNetMinor: 0n }) }).overrides)).toMatchObject({ outcome: "cancelled" });
      expect((await wallet(zero.o)).filter((e) => e.kind !== "charged")).toEqual([]);

      const whole = await asked("wallet-whole");
      expect(await check(whole.o, whole.id, travelDesk({ kind: "found", snapshot: await snapshot(whole.o, { chargedNetMinor: 30_000n, refundedNetMinor: 30_000n }) }).overrides)).toMatchObject({ outcome: "cancelled" });
      const kinds = (await wallet(whole.o)).filter((e) => e.kind !== "charged");
      expect(kinds).toHaveLength(1);
      expect(kinds[0].kind).toBe("refunded");
      expect(kinds[0].amountMinor < 0n ? -kinds[0].amountMinor : kinds[0].amountMinor).toBe(30_000n);
      // TravelDesk's own figure never decides the client's refund: only what staff record does.
      await service().advanceOpen(EVERY);
      expect(await refunds(whole.o)).toEqual([]);
      await record(whole.o, whole.id, 40);
      await service().advanceOpen(EVERY);
      expect(await refunds(whole.o)).toMatchObject([{ amountMinor: 18_000n }]);
    });

    it("any other answer changes nothing", async () => {
      const { o, id } = await asked("unchanged");
      const before = await row(id);
      const s = await snapshot(o);
      const answers: Array<[string, ReadOutcome | (() => Promise<ReadOutcome>)]> = [
        ["still_booked", { kind: "found", snapshot: { ...s, status: "CONFIRMED", rawStatus: 2 } }],
        ["not_cancelled", { kind: "found", snapshot: { ...s, status: "EXPIRED", rawStatus: 8 } }],
        ["unknown", { kind: "found", snapshot: { ...s, status: "UNKNOWN", rawStatus: 99 } }],
        ["unknown", { kind: "not_found" }],
        ["read_failed", { kind: "failed", reason: "timeout" }],
        ["read_failed", { kind: "failed", reason: "list_incomplete" }],
        ["read_failed", async () => Promise.reject(new Error("network"))],
        // Another booking's answer.
        ["unknown", { kind: "found", snapshot: { ...s, ref: "1" } }],
        ["unknown", { kind: "found", snapshot: { ...s, bookingReference: "ZZOTHER" } }],
      ];
      for (const [outcome, answer] of answers) expect(await check(o, id, travelDesk(answer).overrides), outcome).toMatchObject({ ok: true, outcome });
      const cancelled = { kind: "found" as const, snapshot: s };
      const production = travelDesk(cancelled, { environment: "production", accountId: "1" });
      expect(await check(o, id, production.overrides)).toMatchObject({ outcome: "other_account" });
      const otherAccount = travelDesk(cancelled, { accountId: "zz-other" });
      expect(await check(o, id, otherAccount.overrides)).toMatchObject({ outcome: "other_account" });
      expect(production.readStatus).not.toHaveBeenCalled();
      expect(otherAccount.readStatus).not.toHaveBeenCalled();
      expect(await check(o, id, { handCancelDeps: () => null })).toMatchObject({ outcome: "not_configured" });

      expect((await booking(o)).state).toBe("confirmed");
      expect(await row(id)).toEqual(before);
      expect(await refunds(o)).toEqual([]);
      expect(await audits(id, "order.cancel_supplier_cancelled")).toBe(0);
    });

    it("while the payment is not finished it never marks the booking cancelled, so the saga cannot refund in full", async () => {
      const { o, id } = await asked("settling");
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { state: "confirm_pending" } });
      expect(await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toMatchObject({ outcome: "payment_open" });
      expect((await booking(o)).state).toBe("confirmed");
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { state: "fulfilled" } });
    });

    it("with the payment stopped for a person it works, and nothing automatic refunds in full or releases afterwards", async () => {
      const { o, id } = await asked("attention");
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { state: "attention", attentionRequiredAt: new Date() } });
      const s = await sagaOn(o);
      expect(await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toMatchObject({ outcome: "cancelled" });

      // Every way the saga is woken: a booking change, a provider event, and the step the payments tick runs. Before the
      // refund is opened, after it, and once the request is closed and staff cleared the flag.
      const wake = async () => {
        await s.saga.notifier.bookingChanged(o.itemId, "cancelled");
        await s.saga.handleEvent(s.gateway as never, { type: "payment.captured", providerPaymentId: s.providerPaymentId });
        expect(await s.saga.advance(o.sagaId)).toBe("attention");
      };
      await wake();
      expect(await refunds(o)).toEqual([]);
      await record(o, id, 75);
      await service().advanceOpen(EVERY);
      await wake();
      await service({
          driveRefund: async (refundId) => {
            await prisma.refund.update({ where: { id: refundId }, data: { status: "succeeded" } });
            return "succeeded";
          },
        })
        .advanceOpen(EVERY);
      expect((await row(id)).status).toBe("refunded");
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { attentionRequiredAt: null } });
      await wake();
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75, reason: "customer_cancellation" }]);
      expect(await prisma.customerRemedy.count({ where: { orderItemId: o.itemId } })).toBe(1);
      expect(s.voided).not.toHaveBeenCalled();
      expect(s.releaseHold).not.toHaveBeenCalled();
    });

    it("that saga would refund in full from a state that is not at rest (the test above proves something)", async () => {
      const o = await stepped("attention-control", { sagaState: "confirm_pending" });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancelled", cancelledAt: new Date() } });
      await (await sagaOn(o)).saga.advance(o.sagaId);
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE }]);
    });

    it("only a manual request of this order, and only with both permissions", async () => {
      const { o, id } = await asked("who");
      const other = await stepped("who-other", { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z" });
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      const api = await cancel(other, 100);
      expect(await check(other, id, td.overrides)).toEqual({ ok: false, reason: "not_found" });
      expect(await check(other, (api as { requestId: string }).requestId, td.overrides)).toEqual({ ok: false, reason: "not_found" });
      for (const actor of [as("agent"), { ...as("ops"), permissions: new Set(["orders.cancel"]) } as Actor, SYSTEM_ACTOR]) {
        await expect(check(o, id, td.overrides, actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(refuse(o, id, actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(td.readStatus).not.toHaveBeenCalled();
      expect((await row(id)).status).toBe("requested");
    });
  });

  describe("the client gets what TravelDesk returns, and nothing before that is recorded (owner's rule, 26 December 2026)", () => {
    const shownCancelled = async (o: InstantOrder, id: string) => expect(await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toMatchObject({ ok: true, outcome: "cancelled" });
    const advance = async (id: string, overrides: Overrides = {}) => service(overrides).advance((await row(id)) as never);
    const settle: Overrides = {
      driveRefund: async (refundId) => {
        await prisma.refund.update({ where: { id: refundId }, data: { status: "succeeded" } });
        return "succeeded";
      },
    };

    it("cancelled and nothing recorded: no refund however often it runs, the provider is not asked, and staff are told once", async () => {
      const { o, id } = await asked("record-none");
      await shownCancelled(o, id);
      const p = provider();
      for (let n = 0; n < 3; n++) expect(await advance(id, p.overrides)).toBe("requested");
      expect(p.getPayment).not.toHaveBeenCalled();
      const flagged = await row(id);
      expect(flagged).toMatchObject({ status: "requested", refundId: null, closedAt: null, reasonCode: "supplier_return_not_recorded", attentionRequiredAt: expect.any(Date) });
      expect((await queue.orderDetail(as("ops"), o.reference))!.cancellations[0].reason).toBe("TravelDesk shows it cancelled. Record what TravelDesk returns. No refund starts before that");
      // Staff clear the flag: not raised again, and still nothing is refunded.
      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
      await service().advanceOpen(EVERY);
      expect(await row(id)).toMatchObject({ status: "requested", attentionRequiredAt: null, reasonCode: "supplier_return_not_recorded" });
      expect(await refunds(o)).toEqual([]);

      // The record ends the wait, and the reason with it.
      expect(await record(o, id, 40)).toEqual(RECORDED(40));
      expect(await row(id)).toMatchObject({ attentionRequiredAt: null, reasonCode: null });
      expect(await advance(id)).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: 18_000n, currency: "AED" }]);
    });

    it("recorded before the check: nothing opens until TravelDesk shows it cancelled, then that share", async () => {
      const { o, id } = await asked("record-first");
      expect(await record(o, id, 75)).toEqual(RECORDED(75));
      expect(await record(o, id, 30)).toEqual(RECORDED(30));
      await service().advanceOpen(EVERY);
      expect(await refunds(o)).toEqual([]);
      expect((await queue.orderDetail(as("ops"), o.reference))!.items[0].manualCancellation).toMatchObject({ percent: 75, returnedPercent: 30, returnedMinor: "13500", supplierCancelled: false });
      await shownCancelled(o, id);
      expect(await advance(id)).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: 13_500n }]);
      // Opened: the percent is final.
      expect(await record(o, id, 75)).toEqual({ ok: false, reason: "started" });
      expect(await advance(id, settle)).toBe("refunded");
      expect(await record(o, id, 75)).toEqual({ ok: false, reason: "started" });
      expect((await row(id)).eligibility).toMatchObject({ returnedPercent: 30 });
      expect(await refunds(o)).toHaveLength(1);
    });

    it("who, when and what is kept; the evidence only as a hash; the same percent again writes nothing", async () => {
      const { o, id } = await asked("record-audit");
      await record(o, id, 40);
      const saved = await row(id);
      expect(saved.eligibility).toMatchObject({ mode: "manual", lockedPercent: 75, returnedPercent: 40, returnedBy: ops.id, returnedAtUtc: expect.stringMatching(/^20.*Z$/) });
      await record(o, id, 40, { evidence: "zz another note" });
      expect(await row(id)).toEqual(saved);
      await record(o, id, 50);
      const log = await prisma.auditLog.findMany({ where: { entityId: id, action: "order.cancel_supplier_return_recorded" }, orderBy: { createdAt: "asc" } });
      expect(log).toHaveLength(2);
      expect(log[0]).toMatchObject({ actorId: ops.id, after: { counts: { returnedPercent: 40, maxPercent: 75 }, hashes: { evidenceHash: expect.stringMatching(/^[0-9a-f]{64}$/) } } });
      expect(log[1]).toMatchObject({ after: { counts: { returnedPercent: 50, previousPercent: 40 } } });
      expect(JSON.stringify([log.map((l) => l.after), (await row(id)).eligibility])).not.toContain(EVIDENCE);
      // No amounts on the request.
      expect(JSON.stringify((await row(id)).eligibility)).not.toMatch(/Minor/);
    });

    it("never more than the most fixed when it was asked, never a broken number, and only by staff who may refund", async () => {
      const { o, id } = await asked("record-limits");
      const before = await row(id);
      for (const percent of [76, 100, 5_000]) expect(await record(o, id, percent)).toEqual({ ok: false, reason: "too_high", max: 75 });
      for (const percent of [-1, 40.5, Number.NaN, Number.POSITIVE_INFINITY]) await expect(record(o, id, percent), String(percent)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      for (const actor of [as("agent"), { ...as("ops"), permissions: new Set(["orders.cancel"]) } as Actor, SYSTEM_ACTOR]) await expect(record(o, id, 40, { actor })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const other = await stepped("record-other", { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z" });
      expect(await record(other, id, 40)).toEqual({ ok: false, reason: "not_found" });
      expect(await row(id)).toEqual(before);
      // A lock nobody can read has no most to compare with.
      await prisma.cancellationRequest.update({ where: { id }, data: { eligibility: { mode: "manual" } } });
      expect(await record(o, id, 0)).toEqual({ ok: false, reason: "lock_unreadable" });
      expect((await row(id)).eligibility).toEqual({ mode: "manual" });
    });

    it("a stored percent above the lock, or not a number, is no record: nothing opens", async () => {
      for (const [i, returnedPercent] of [76, "40", null, 40.5].entries()) {
        const { o, id } = await asked(`record-damaged-${i}`);
        await prisma.cancellationRequest.update({ where: { id }, data: { eligibility: { ...manualLockSnapshot(75, UNTIL_75), returnedPercent } } });
        await shownCancelled(o, id);
        expect(await advance(id), String(returnedPercent)).toBe("requested");
        expect(await row(id)).toMatchObject({ reasonCode: "supplier_return_not_recorded" });
        expect(await refunds(o)).toEqual([]);
      }
    });

    it("TravelDesk returns nothing: the request ends with no refund, the booking is cancelled, and nothing follows", async () => {
      const { GET } = await import("@/app/api/orders/[reference]/status/route");
      const { o, id } = await asked("record-zero");
      expect(await record(o, id, 0)).toEqual(RECORDED(0));
      expect((await row(id)).status).toBe("requested");
      await shownCancelled(o, id);
      const p = provider();
      expect(await advance(id, p.overrides)).toBe("refused");
      expect(p.getPayment).not.toHaveBeenCalled();
      const closed = await row(id);
      expect(closed).toMatchObject({ status: "refused", reasonCode: "cancelled_no_refund", closedAt: expect.any(Date), attentionRequiredAt: null, refundId: null });
      expect(await audits(id, "order.cancel_closed_no_refund")).toBe(1);

      // Every way a refund could still start.
      const s = await sagaOn(o);
      await s.saga.notifier.bookingChanged(o.itemId, "cancelled");
      await s.saga.advance(o.sagaId);
      for (let n = 0; n < 2; n++) await service().advanceOpen(EVERY);
      expect(await refunds(o)).toEqual([]);
      expect(await prisma.customerRemedy.count({ where: { orderItemId: o.itemId } })).toBe(0);
      expect(await prisma.ledgerEntry.count({ where: { orderId: o.id, kind: "refund" } })).toBe(0);
      expect(await row(id)).toEqual(closed);
      expect(await rows(o)).toHaveLength(1);
      expect(await booking(o)).toMatchObject({ state: "cancelled", attentionRequiredAt: null });
      expect(await record(o, id, 40)).toEqual({ ok: false, reason: "ended" });
      // Asked again: there is nothing left to cancel.
      expect(await cancel(o, 75)).toMatchObject({ ok: false });

      // What staff and the client read.
      const detail = (await queue.orderDetail(as("ops"), o.reference))!;
      expect(detail.items[0].manualCancellation).toBeNull();
      expect(detail.cancellations[0].reason).toBe("Cancelled. TravelDesk returned nothing, so no refund is due");
      const body = await (await GET(apiRequest(`/api/orders/${o.reference}/status`, { cookie: A.cookie, headers: { "x-real-ip": nextIp() } }), params({ reference: o.reference }))).json();
      expect(body.state).toBe("cancelled");
      expect(body.items[0].cancellation).toMatchObject({ kind: "requested", status: "refused", noRefund: true });
      expect(JSON.stringify(body)).not.toMatch(/refund has been|your refund starts|refund is on its way/i);
      expect(forbiddenKeys(body)).toEqual([]);
    });

    it("nothing returned, although a full cancel was sent before: it ends, and staff are told to ask what came back in all", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const { o, id } = await asked("record-zero-short");
      await prisma.cancellationRequest.create({
        data: { id: uuidv7(), orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "supported", status: "refused", reasonCode: "supplier_refused_manual", requestedVia: "customer", closedAt: new Date(), eligibility: manualLockSnapshot(100, null) },
      });
      await record(o, id, 0);
      await shownCancelled(o, id);
      expect(await advance(id)).toBe("refused");
      expect(await row(id)).toMatchObject({ reasonCode: "cancelled_no_refund" });
      expect(await booking(o)).toMatchObject({ errorCode: "refund_short_of_full_cancel", attentionRequiredAt: expect.any(Date) });
      expect(await refunds(o)).toEqual([]);
    });

    it("two people record at once: one percent stands, and exactly that one is refunded", async () => {
      for (let i = 0; i < 5; i++) {
        const { o, id } = await asked(`record-race-${i}`);
        await shownCancelled(o, id);
        const both = await Promise.all([record(o, id, 20), record(o, id, 60)]);
        expect(both).toEqual([RECORDED(20), RECORDED(60)]);
        const { returnedPercent } = (await row(id)).eligibility as { returnedPercent: number };
        expect([20, 60]).toContain(returnedPercent);
        expect(await audits(id, "order.cancel_supplier_return_recorded")).toBe(2);
        await advance(id);
        expect(await refunds(o)).toMatchObject([{ amountMinor: (PAYABLE * BigInt(returnedPercent)) / 100n }]);
      }
    });

    it("a change while the refund opens: it is in time and paid, or it is refused; never saved and not paid", async () => {
      for (let i = 0; i < 5; i++) {
        const { o, id } = await asked(`record-open-race-${i}`);
        await shownCancelled(o, id);
        await record(o, id, 20);
        const [changed] = await Promise.all([record(o, id, 60), advance(id)]);
        expect(changed).toEqual(changed.ok ? RECORDED(60) : { ok: false, reason: "started" });
        expect((await row(id)).eligibility).toMatchObject({ returnedPercent: changed.ok ? 60 : 20 });
        expect(await refunds(o)).toMatchObject([{ amountMinor: (PAYABLE * (changed.ok ? 60n : 20n)) / 100n }]);
      }
    });

    it("recorded after the run read the row: the provider was not asked, so the next run opens it", async () => {
      const { o, id } = await asked("record-stale");
      await shownCancelled(o, id);
      const stale = (await row(id)) as never;
      await record(o, id, 40);
      const p = provider();
      expect(await service(p.overrides).advance(stale)).toBe("requested");
      expect(await refunds(o)).toEqual([]);
      expect(p.getPayment).not.toHaveBeenCalled();
      expect(await advance(id, p.overrides)).toBe("refund_pending");
      expect(p.getPayment).toHaveBeenCalledTimes(1);
      expect(await refunds(o)).toMatchObject([{ amountMinor: 18_000n }]);
    });

    it("what was recorded on an ended request is not taken over by the one a late cancel opens", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const o = await stepped("record-inherited");
      const at = new Date(Date.now() - 2 * 3_600_000);
      await prisma.cancellationRequest.create({
        data: {
          id: uuidv7(), orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "supported", status: "refused", reasonCode: "supplier_refused_manual", requestedVia: "customer", closedAt: at,
          eligibility: { ...manualLockSnapshot(100, null), handedOverAtUtc: at.toISOString(), serviceStartUtc: STEPS.startUtc, returnedPercent: 100, returnedBy: ops.id, returnedAtUtc: at.toISOString() },
        },
      });
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      await service(td.overrides).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
      const [next] = (await rows(o)).filter((r) => r.closedAt === null);
      expect(next).toMatchObject({ status: "requested", reasonCode: "cancelled_after_end" });
      for (const key of ["returnedPercent", "returnedBy", "returnedAtUtc"]) expect(next.eligibility).not.toHaveProperty(key);
      await check(o, next.id, td.overrides);
      expect(await advance(next.id)).toBe("requested");
      expect(await refunds(o)).toEqual([]);
    });

    it("an ordinary cancel in the free period needs no record: the whole amount goes back by itself", async () => {
      const o = await stepped("record-ordinary", { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z" });
      const id = ((await cancel(o, 100)) as { requestId: string }).requestId;
      expect(await record(o, id, 40)).toEqual({ ok: false, reason: "not_found" });
      await prisma.supplierJob.deleteMany({ where: { supplierBookingId: o.bookingId! } });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancelled", cancelledAt: new Date() } });
      await advance(id);
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE }]);
    });
  });

  describe("TravelDesk refused", () => {
    it("ends the request, leaves the booking and the money, and a second press changes nothing", async () => {
      const { o, id } = await asked("refused");
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o, { status: "CONFIRMED", rawStatus: 2 }) });
      expect(await refuse(o, id, as("ops"), td.overrides)).toEqual(REFUSED);
      const first = await row(id);
      expect(first).toMatchObject({ status: "refused", reasonCode: "supplier_refused_manual", attentionRequiredAt: null, closedAt: expect.any(Date) });
      expect(await refuse(o, id, as("ops"), td.overrides)).toEqual({ ok: true, outcome: "refused", created: false });
      expect(td.readStatus).toHaveBeenCalledTimes(1);
      expect(await row(id)).toEqual(first);
      expect(await audits(id, "order.cancel_supplier_refused")).toBe(1);
      await service().advanceOpen(EVERY);
      expect((await booking(o)).state).toBe("confirmed");
      expect(await refunds(o)).toEqual([]);
    });

    it("TravelDesk already shows it cancelled: the booking is marked and the request goes on, as with Check", async () => {
      const { o, id } = await asked("refused-cancelled");
      expect(await refuse(o, id, as("ops"), travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toEqual(GOES_AHEAD);
      expect((await booking(o)).state).toBe("cancelled");
      expect(await row(id)).toMatchObject({ status: "requested", closedAt: null, attentionRequiredAt: null });
      expect(await audits(id, "order.cancel_supplier_cancelled")).toBe(1);
      expect(await audits(id, "order.cancel_supplier_refused")).toBe(0);
      await record(o, id, 75);
      await service().advanceOpen(EVERY);
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75 }]);
    });

    it("no clear answer changes nothing", async () => {
      const { o, id } = await asked("refused-unclear");
      const before = await row(id);
      const s = await snapshot(o);
      const answers: Array<[string, ReadOutcome]> = [
        ["not_cancelled", { kind: "found", snapshot: { ...s, status: "EXPIRED", rawStatus: 8 } }],
        ["not_cancelled", { kind: "found", snapshot: { ...s, status: "PENDING", rawStatus: 3 } }],
        ["not_cancelled", { kind: "found", snapshot: { ...s, status: "CONFIRMED", rawStatus: 2, externalInProgress: true } }],
        ["unknown", { kind: "found", snapshot: { ...s, status: "UNKNOWN", rawStatus: 99 } }],
        ["unknown", { kind: "found", snapshot: { ...s, status: "CONFIRMED", ref: "1" } }],
        ["unknown", { kind: "not_found" }],
        ["read_failed", { kind: "failed", reason: "timeout" }],
        ["read_failed", { kind: "failed", reason: "list_incomplete" }],
      ];
      for (const [found, answer] of answers) expect(await refuse(o, id, as("ops"), travelDesk(answer).overrides), found).toEqual({ ok: false, reason: "unclear", check: found });
      expect(await refuse(o, id, as("ops"), { handCancelDeps: () => null })).toEqual({ ok: false, reason: "unclear", check: "not_configured" });
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { state: "confirm_pending" } });
      expect(await refuse(o, id, as("ops"), travelDesk({ kind: "found", snapshot: s }).overrides)).toEqual({ ok: false, reason: "unclear", check: "payment_open" });
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { state: "fulfilled" } });
      expect(await row(id)).toEqual(before);
      expect((await booking(o)).state).toBe("confirmed");
      expect(await audits(id, "order.cancel_supplier_refused")).toBe(0);
    });

    it("not once the booking is cancelled: the request goes on", async () => {
      const { o, id } = await asked("refused-late");
      await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
      expect(await refuse(o, id)).toEqual(GOES_AHEAD);
      await record(o, id, 75);
      await service().advanceOpen(EVERY);
      // Both buttons of an old tab: the refund has started, so nobody reads that it will.
      const started = { ...cancelledThere(75, 75), refund: "started" };
      expect(await refuse(o, id)).toEqual(started);
      expect(await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toEqual(started);
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75 }]);
    });

    it("a refusal saved while the check is reading wins: the booking is not marked cancelled", async () => {
      const { o, id } = await asked("race-read");
      const s = await snapshot(o);
      const td = travelDesk(async () => {
        expect(await refuse(o, id)).toEqual(REFUSED);
        return { kind: "found", snapshot: s };
      });
      expect(await check(o, id, td.overrides)).toMatchObject({ outcome: "not_open" });
      expect((await booking(o)).state).toBe("confirmed");
    });

    it("a check that marks it cancelled while the refusal is reading wins: the request stays open for its refund", async () => {
      const { o, id } = await asked("race-refusal-read");
      const s = await snapshot(o);
      const td = travelDesk(async () => {
        expect(await check(o, id, travelDesk({ kind: "found", snapshot: s }).overrides)).toMatchObject({ outcome: "cancelled" });
        return { kind: "found", snapshot: { ...s, status: "CONFIRMED", rawStatus: 2 } };
      });
      expect(await refuse(o, id, as("ops"), td.overrides)).toEqual(GOES_AHEAD);
      expect((await booking(o)).state).toBe("cancelled");
      expect((await row(id)).status).toBe("requested");
    });

    it("pressed at the same time, exactly one of the two wins", async () => {
      for (let i = 0; i < 5; i++) {
        const { o, id } = await asked(`race-${i}`);
        const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
        const [checked, refused] = await Promise.all([check(o, id, td.overrides), refuse(o, id)]);
        const cancelled = checked.ok && checked.outcome === "cancelled";
        expect(refused).toEqual(cancelled ? GOES_AHEAD : REFUSED);
        expect((await booking(o)).state).toBe(cancelled ? "cancelled" : "confirmed");
        expect((await row(id)).status).toBe(cancelled ? "requested" : "refused");
      }
    });
  });

  describe("a full cancel the API could not make", () => {
    const LATER = (s: number) => () => new Date(Date.now() + s * 1_000);
    const jobs = (o: InstantOrder) => prisma.supplierJob.findMany({ where: { supplierBookingId: o.bookingId!, kind: "cancel" }, select: { status: true } });
    /** Asked in the free window, sent once, failed, and read back as still booked: what `doCancel` and `doRecover` leave behind. */
    async function failedCancel(label: string, make = stepped) {
      const o = await make(label, { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z" });
      const r = await cancel(o, 100);
      expect(r).toMatchObject({ ok: true, status: "cancelling" });
      const id = (r as { requestId: string }).requestId;
      await prisma.supplierJob.updateMany({ where: { supplierBookingId: o.bookingId! }, data: { status: "succeeded" } });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "outcome_unknown" } });
      await service().advance((await row(id)) as never);
      expect(await row(id)).toMatchObject({ status: "cancel_unverified", reasonCode: "cancel_outcome_unknown", attentionRequiredAt: expect.any(Date) });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "confirmed", errorCode: "cancel_unknown_not_cancelled" } });
      return { o, id };
    }
    async function handedOver(label: string, make = stepped) {
      const { o, id } = await failedCancel(label, make);
      expect(await service({ now: LATER(60) }).advance((await row(id)) as never)).toBe("requested");
      return { o, id };
    }

    it("goes to our team at 100%: no second cancel, and nothing refunded while it is still booked", async () => {
      const { o, id } = await failedCancel("handed");
      // Just written: a cancel may be about to be queued, so it is left alone for now.
      await service().advance((await row(id)) as never);
      expect((await row(id)).status).toBe("cancel_unverified");
      await service({ now: LATER(60) }).advance((await row(id)) as never);
      const r = await row(id);
      expect(r).toMatchObject({ status: "requested", reasonCode: "manual_supplier_cancel", attentionRequiredAt: expect.any(Date), closedAt: null });
      expect(r.eligibility).toMatchObject({ mode: "manual", lockedPercent: 100, lockedStepUntilUtc: "2030-01-11T06:00:00.000Z", outcome: "eligible" });
      expect(await audits(id, "order.cancel_handed_to_staff")).toBe(1);
      expect((await queue.orderDetail(as("ops"), o.reference))!.items[0].manualCancellation).toMatchObject({ requestId: id, percent: 100, maxMinor: "45000", returnedPercent: null, supplierCancelled: false, late: false });

      await service({ now: LATER(120) }).advanceOpen(EVERY);
      await expect(engine.requestCancel(o.bookingId!)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await jobs(o)).toEqual([{ status: "succeeded" }]);
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o, { status: "CONFIRMED", rawStatus: 2 }) });
      expect(await check(o, id, td.overrides)).toMatchObject({ ok: true, outcome: "still_booked" });
      expect(td.cancelCall).not.toHaveBeenCalled();
      expect(await refunds(o)).toEqual([]);
      expect((await row(id)).status).toBe("requested");
    });

    it("cancelled by hand at TravelDesk: the whole amount is refunded once TravelDesk returned all of it, and only then", async () => {
      const { o, id } = await handedOver("handed-cancelled");
      expect(await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toEqual(cancelledThere(100));
      // A full lock is no promise either.
      await service().advanceOpen(EVERY);
      expect(await refunds(o)).toEqual([]);
      expect(await record(o, id, 100)).toEqual(RECORDED(100));
      await service().advanceOpen(EVERY);
      await service().advanceOpen(EVERY);
      expect((await row(id)).status).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE, currency: "AED", reason: "customer_cancellation" }]);
    });

    it("a Desk client's own cancel that failed ends the same way: no refund before the share is recorded, then that share, in nobody's name", async () => {
      const { o, id } = await handedOver("handed-desk-client", desk);
      expect(await row(id)).toMatchObject({ requestedVia: "customer", status: "requested", reasonCode: "manual_supplier_cancel" });
      expect(await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides)).toEqual(cancelledThere(100));
      await service().advanceOpen(EVERY);
      expect(await refunds(o)).toEqual([]);
      expect(await record(o, id, 40)).toEqual(RECORDED(40));
      await service().advanceOpen(EVERY);
      await service().advanceOpen(EVERY);
      expect((await row(id)).status).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: 18_000n, currency: "AED", requestedBy: null }]);
    });

    it("refused by TravelDesk: it ends refused and no money moves", async () => {
      const { o, id } = await handedOver("handed-refused");
      expect(await refuse(o, id)).toEqual(REFUSED);
      expect(await row(id)).toMatchObject({ status: "refused", closedAt: expect.any(Date) });
      expect(await refunds(o)).toEqual([]);
    });

    it("not while a cancel is still queued or running, nor while the booking is not known to be live", async () => {
      const { o, id } = await failedCancel("handed-not");
      for (const status of ["queued", "running"] as const) {
        await prisma.supplierJob.updateMany({ where: { supplierBookingId: o.bookingId!, kind: "cancel" }, data: { status } });
        await service({ now: LATER(60) }).advance((await row(id)) as never);
        expect((await row(id)).eligibility, status).not.toHaveProperty("mode");
      }
      await prisma.supplierJob.updateMany({ where: { supplierBookingId: o.bookingId!, kind: "cancel" }, data: { status: "succeeded" } });
      for (const state of ["outcome_unknown", "cancel_unverified"] as const) {
        await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state } });
        await service({ now: LATER(60) }).advance((await row(id)) as never);
        expect(await row(id), state).toMatchObject({ status: "cancel_unverified" });
        expect((await row(id)).eligibility, state).not.toHaveProperty("mode");
      }
      // TravelDesk made the first cancel after all: the full refund goes ahead with nobody pressing anything.
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancelled", cancelledAt: new Date() } });
      await service().advance((await row(id)) as never);
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE }]);
    });

    const HOUR = 3_600;
    const readsOf = (td: ReturnType<typeof travelDesk>, ref: string) => (td.readStatus.mock.calls as unknown as [{ supplierBookingId: string }][]).filter(([r]) => r.supplierBookingId === ref).length;
    const refOf = async (o: InstantOrder) => (await booking(o)).supplierBookingId!;

    it("the first cancel lands later: read again by itself after an hour, and the refund waits for the record", async () => {
      const { o, id } = await handedOver("late-open");
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      const at = async (s: number) => service({ ...td.overrides, now: LATER(s) }).advance((await row(id)) as never);
      await at(50 * 60);
      expect(td.readStatus).not.toHaveBeenCalled();
      await at(1.1 * HOUR);
      expect(td.readStatus).toHaveBeenCalledTimes(1);
      expect((await booking(o)).state).toBe("cancelled");
      expect(await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "order.cancel_supplier_cancelled" } })).toMatchObject({ actorType: "system" });
      await at(1.2 * HOUR);
      await at(1.3 * HOUR);
      expect(await refunds(o)).toEqual([]);
      expect(await row(id)).toMatchObject({ status: "requested", reasonCode: "supplier_return_not_recorded", attentionRequiredAt: expect.any(Date) });
      await record(o, id, 100);
      await at(1.4 * HOUR);
      expect(td.readStatus).toHaveBeenCalledTimes(1);
      expect(td.cancelCall).not.toHaveBeenCalled();
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE, currency: "AED" }]);
    });

    it("the late reads are few: one at each time, more only while TravelDesk does not answer, and they leave the row alone", async () => {
      const { o, id } = await handedOver("late-few");
      const before = await row(id);
      let answer: ReadOutcome = { kind: "failed", reason: "timeout" };
      const td = travelDesk(async () => answer);
      const at = async (h: number) => {
        await service({ ...td.overrides, now: LATER(h * HOUR) }).advance((await row(id)) as never);
        return td.readStatus.mock.calls.length;
      };
      expect(await at(1.1)).toBe(1);
      expect(await at(1.2)).toBe(1);
      answer = { kind: "found", snapshot: await snapshot(o, { status: "CONFIRMED", rawStatus: 2 }) };
      expect(await at(1.5)).toBe(2);
      expect(await at(3)).toBe(2);
      expect(await at(6.1)).toBe(3);
      expect(await at(24.1)).toBe(4);
      expect(await at(300)).toBe(4);
      expect(await row(id)).toEqual(before);
      // A request made by hand from the start never had a cancel that could land.
      const partial = await asked("late-partial");
      await service({ ...td.overrides, now: LATER(1.1 * HOUR) }).advance((await row(partial.id)) as never);
      expect(td.readStatus).toHaveBeenCalledTimes(4);
    });

    it("lands after our team ended the request: staff get a new one, and nothing is refunded until they check", async () => {
      const { o, id } = await handedOver("late-ended");
      expect(await refuse(o, id)).toEqual(REFUSED);
      const ended = await row(id);
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      const ref = await refOf(o);
      const run = (h: number) => service({ ...td.overrides, now: LATER(h * HOUR) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
      await run(0.5);
      expect(readsOf(td, ref)).toBe(0);
      await run(1.1);
      expect(readsOf(td, ref)).toBe(1);
      expect(await row(id)).toEqual(ended);
      const all = await rows(o);
      expect(all).toHaveLength(2);
      const next = all.find((r) => r.id !== id)!;
      expect(next).toMatchObject({ status: "requested", kind: "supported", closedAt: null, reasonCode: "cancelled_after_end", attentionRequiredAt: expect.any(Date), requestedVia: ended.requestedVia });
      expect(next.eligibility).toMatchObject({ mode: "manual", lockedPercent: 100 });
      expect(next.eligibility).not.toHaveProperty("handedOverAtUtc");
      expect(await audits(next.id, "order.cancel_opened_after_end")).toBe(1);
      // Staff are told that TravelDesk made it, also after another alert replaced the reason.
      const shown = async () => (await queue.orderDetail(as("ops"), o.reference))!.items[0].manualCancellation;
      expect(await shown()).toMatchObject({ requestId: next.id, late: true });
      await prisma.cancellationRequest.update({ where: { id: next.id }, data: { reasonCode: "cancel_near_start" } });
      expect(await shown()).toMatchObject({ late: true });
      await prisma.cancellationRequest.update({ where: { id: next.id }, data: { reasonCode: "cancelled_after_end" } });

      // Neither read nor refunded by itself, however long it waits.
      await run(7);
      await run(25);
      await service({ ...td.overrides, now: LATER(26 * HOUR) }).advance((await row(next.id)) as never);
      expect(readsOf(td, ref)).toBe(1);
      expect((await booking(o)).state).toBe("confirmed");
      expect(await refunds(o)).toEqual([]);
      expect(await rows(o)).toHaveLength(2);

      expect(await check(o, next.id, td.overrides)).toEqual(cancelledThere(100));
      await service().advance((await row(next.id)) as never);
      expect(await refunds(o)).toEqual([]);
      expect(await record(o, next.id, 100)).toEqual(RECORDED(100));
      await service().advance((await row(next.id)) as never);
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE }]);
      expect(td.cancelCall).not.toHaveBeenCalled();
    });

    /** Our team ended the request, the client asked something new, and TravelDesk now shows the first cancel made. */
    async function landsWhile(label: string, ask: (o: InstantOrder) => Promise<unknown>) {
      const { o, id } = await handedOver(label);
      expect(await refuse(o, id)).toEqual(REFUSED);
      const asked = (await ask(o)) as { requestId: string };
      expect(asked).toMatchObject({ ok: true, created: true });
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      const late = () => service({ ...td.overrides, now: LATER(1.1 * HOUR) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
      return { o, id, openId: asked.requestId, td, late };
    }
    const IN_75 = { now: () => new Date("2030-01-12T01:00:00.000Z") };

    it("lands after the end while the client asks our team, or asks at 75%: the full request takes its place, and can pay all of it", async () => {
      const asks = [
        ["ask-team", "exception", "exception_closed", (o: InstantOrder) => service().request({ orderId: o.id, orderItemId: o.itemId, kind: "exception", via: "customer" })],
        ["ask-75", "supported", "refused", (o: InstantOrder) => cancel(o, 75, IN_75)],
      ] as const;
      for (const [label, kind, status, ask] of asks) {
        const { o, id, openId, td, late } = await landsWhile(label, ask);
        await late();
        expect(await row(openId), label).toMatchObject({ kind, status, reasonCode: "replaced_by_full_cancel", closedAt: expect.any(Date), attentionRequiredAt: null, refundId: null });
        const next = (await rows(o)).filter((r) => r.closedAt === null);
        expect(next, label).toMatchObject([{ kind: "supported", status: "requested", reasonCode: "cancelled_after_end", attentionRequiredAt: expect.any(Date) }]);
        expect(next[0].eligibility).toMatchObject({ mode: "manual", lockedPercent: 100 });
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: openId, action: "order.cancel_replaced" } });
        expect(audit).toMatchObject({ actorType: "system", after: { ids: { orderId: o.id, orderItemId: o.itemId, replacedByRequestId: next[0].id }, codes: { reasonCode: "replaced_by_full_cancel" } } });
        const detail = (await queue.orderDetail(as("ops"), o.reference))!;
        expect(detail.cancellations.find((c) => c.id === openId)!.reason).toMatch(/^Replaced:/);
        expect(detail.items[0].manualCancellation).toMatchObject({ requestId: next[0].id, percent: 100, maxMinor: "45000", returnedPercent: null });
        expect(await refunds(o)).toEqual([]);

        // Once: the next run finds nothing left to do.
        await late();
        expect(await rows(o), label).toHaveLength(3);
        expect(await check(o, next[0].id, td.overrides)).toEqual(cancelledThere(100));
        await record(o, next[0].id, 100);
        await service().advance((await row(next[0].id)) as never);
        expect(await refunds(o), label).toMatchObject([{ amountMinor: PAYABLE }]);
        expect((await row(id)).status).toBe("refused");
        expect(td.cancelCall).not.toHaveBeenCalled();
      }
    });

    it("the 75% refund opened before that read: it is not replaced, and staff are told it is short", async () => {
      const { o, openId, td, late } = await landsWhile("short", (order) => cancel(order, 75, IN_75));
      expect(await check(o, openId, td.overrides)).toEqual(GOES_AHEAD);
      await record(o, openId, 75);
      await service().advance((await row(openId)) as never);
      await late();
      expect(await rows(o)).toHaveLength(2);
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75 }]);
      expect(await row(openId)).toMatchObject({ status: "refund_pending", reasonCode: "refund_short_of_full_cancel" });
      // On the booking, where staff can still clear it once the request has closed with its refund.
      expect(await booking(o)).toMatchObject({ state: "cancelled", errorCode: "refund_short_of_full_cancel", attentionRequiredAt: expect.any(Date) });
      expect(await audits(openId, "order.cancel_refund_short")).toBe(1);
      expect((await queue.orderDetail(as("ops"), o.reference))!.cancellations.find((c) => c.id === openId)!.reason).toMatch(/^A cancellation with a full refund was sent before this one\. Ask TravelDesk what it returned in all/);

      // An ordinary 75% refund, with no full cancel before it, is not flagged.
      const plain = await asked("not-short");
      await check(plain.o, plain.id, travelDesk({ kind: "found", snapshot: await snapshot(plain.o) }).overrides);
      await record(plain.o, plain.id, 75);
      await service().advance((await row(plain.id)) as never);
      expect(await refunds(plain.o)).toMatchObject([{ amountMinor: P75 }]);
      expect(await booking(plain.o)).toMatchObject({ attentionRequiredAt: null, errorCode: null });
    });

    it("the 75% refund is refused because money went back outside: staff are told that it is short too", async () => {
      const { o, openId, td } = await landsWhile("short-refused", (order) => cancel(order, 75, IN_75));
      expect(await check(o, openId, td.overrides)).toEqual(GOES_AHEAD);
      await record(o, openId, 75);
      await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: P75 } });
      expect(await service().advance((await row(openId)) as never)).toBe("refund_failed");
      expect(await refunds(o)).toEqual([]);
      expect(await row(openId)).toMatchObject({ status: "refund_failed", reasonCode: "refund_short_of_full_cancel", refundId: null, closedAt: null, attentionRequiredAt: expect.any(Date) });
      expect(await booking(o)).toMatchObject({ state: "cancelled", errorCode: "refund_short_of_full_cancel", attentionRequiredAt: expect.any(Date) });
      expect(await audits(openId, "order.cancel_refund_short")).toBe(1);
      expect((await queue.orderDetail(as("ops"), o.reference))!.cancellations.find((c) => c.id === openId)!.reason).toMatch(/^The refund was not made here\. Check the payment provider first\. A cancellation with a full refund was sent before this one/);
    });

    it("the 75% refund ends because its payment never matches: the booking says it is short, and staff can still close the request", async () => {
      const { o, openId, td } = await landsWhile("short-mismatch", (order) => cancel(order, 75, IN_75));
      expect(await check(o, openId, td.overrides)).toEqual(GOES_AHEAD);
      await record(o, openId, 75);
      const noGateway: Overrides = { gateways: { forProvider: () => null } };
      const cancelledAt = (await booking(o)).cancelledAt!.getTime();
      const tick = async (seconds: number) => service({ ...noGateway, now: () => new Date(cancelledAt + seconds * 1000) }).advance((await row(openId)) as never);
      expect(await tick(HOUR)).toBe("requested");
      expect(await booking(o)).toMatchObject({ errorCode: null });
      expect(await tick(26 * HOUR)).toBe("refund_failed");
      expect(await refunds(o)).toEqual([]);
      // The request keeps the code that lets it be closed.
      expect(await row(openId)).toMatchObject({ status: "refund_failed", reasonCode: "refund_provider_mismatch", closedAt: null });
      expect(await service(noGateway).refundCloseProof(openId)).toBe("evidence");
      expect(await booking(o)).toMatchObject({ state: "cancelled", errorCode: "refund_short_of_full_cancel", attentionRequiredAt: expect.any(Date) });
      expect(await audits(openId, "order.cancel_refund_short")).toBe(1);
    });

    it("the ticket email waits for the check: sent once if the booking stands, never if it was cancelled", async () => {
      const { emailAdapter } = await import("@/server/notifications/email.adapter");
      const { notificationService } = await import("@/server/services/notification.service");
      const send = vi.spyOn(emailAdapter, "send").mockImplementation((async () => ({ kind: "sent", providerId: "zz-sent" })) as never);
      process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = "@outlyy.test";
      resetEnvCache();
      try {
        const ready = (o: InstantOrder) => notificationService.onTicketsReady({ orderId: o.id, orderItemId: o.itemId, documentVersion: 1 });
        const email = (o: InstantOrder) => prisma.notification.findFirstOrThrow({ where: { orderId: o.id, event: "TICKETS_READY" } });
        const sweep = async (o: InstantOrder, h: number) => notificationService.retryFailed(50, LATER(h * HOUR)(), { ids: [(await email(o)).id] });

        // The voucher arrives while the cancellation is checked, and the check takes longer than the retry window.
        const { o, id } = await handedOver("email-held");
        await ready(o);
        for (const h of [20, 40]) await sweep(o, h);
        expect(send).not.toHaveBeenCalled();
        expect(await email(o)).toMatchObject({ status: "failed", providerError: "retryable:cancellation_check", attempt: 1, attentionRequiredAt: null });
        expect(await refuse(o, id)).toEqual(REFUSED);
        await sweep(o, 41);
        expect(await email(o)).toMatchObject({ status: "sent" });
        await sweep(o, 42);
        await ready(o);
        expect(send).toHaveBeenCalledTimes(1);

        // A first send that failed is not tried again during a check either, nor once TravelDesk shows it cancelled.
        const second = await handedOver("email-retry");
        expect(await refuse(second.o, second.id)).toEqual(REFUSED);
        send.mockClear();
        send.mockImplementationOnce((async () => ({ kind: "failed", retryable: true, httpStatus: 429, reason: "rate_limited" })) as never);
        await ready(second.o);
        expect(send).toHaveBeenCalledTimes(1);
        const td = travelDesk({ kind: "found", snapshot: await snapshot(second.o) });
        await service({ ...td.overrides, now: LATER(1.1 * HOUR) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
        const next = (await rows(second.o)).find((r) => r.closedAt === null)!;
        await sweep(second.o, 2);
        expect(await email(second.o)).toMatchObject({ status: "failed", attempt: 1 });
        expect(await check(second.o, next.id, td.overrides)).toMatchObject({ ok: true, outcome: "cancelled" });
        await sweep(second.o, 3);
        expect(await email(second.o)).toMatchObject({ status: "suppressed", suppressedReason: "booking_cancelled" });
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        send.mockRestore();
        if (savedEnv.NOTIFICATION_RECIPIENT_ALLOWLIST === undefined) delete process.env.NOTIFICATION_RECIPIENT_ALLOWLIST;
        else process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = savedEnv.NOTIFICATION_RECIPIENT_ALLOWLIST;
        resetEnvCache();
      }
    });

    it("the ticket email waits while a cancel that was sent has no answer, and goes out once the booking stands", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const { emailAdapter } = await import("@/server/notifications/email.adapter");
      const { notificationService } = await import("@/server/services/notification.service");
      const send = vi.spyOn(emailAdapter, "send").mockImplementation((async () => ({ kind: "sent", providerId: "zz-sent" })) as never);
      process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = "@outlyy.test";
      resetEnvCache();
      try {
        const o = await stepped("email-unanswered");
        await prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: o.bookingId!, kind: "state_change", fromState: "awaiting_payment", toState: "confirmed" } });
        const state = (to: "cancelling" | "cancel_unverified" | "outcome_unknown" | "manual_review" | "confirmed") => prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: to, closedAt: to === "confirmed" ? new Date() : null } });
        const email = () => prisma.notification.findFirstOrThrow({ where: { orderId: o.id, event: "TICKETS_READY" } });
        const sweep = async (h: number) => notificationService.retryFailed(50, LATER(h * HOUR)(), { ids: [(await email()).id] });
        const held = { status: "failed", providerError: "retryable:cancellation_check", attempt: 1, attentionRequiredAt: null };

        await state("cancelling");
        await notificationService.onTicketsReady({ orderId: o.id, orderItemId: o.itemId, documentVersion: 1 });
        expect(await email()).toMatchObject(held);
        for (const [h, to] of [[1, "cancelling"], [2, "cancel_unverified"], [3, "outcome_unknown"], [4, "manual_review"]] as const) {
          await state(to);
          await sweep(h);
          expect(await email(), to).toMatchObject(held);
        }
        expect(send).not.toHaveBeenCalled();
        await state("confirmed");
        await sweep(5);
        expect(await email()).toMatchObject({ status: "sent" });
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        send.mockRestore();
        if (savedEnv.NOTIFICATION_RECIPIENT_ALLOWLIST === undefined) delete process.env.NOTIFICATION_RECIPIENT_ALLOWLIST;
        else process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = savedEnv.NOTIFICATION_RECIPIENT_ALLOWLIST;
        resetEnvCache();
      }
    });

    it("the ticket is not offered while TravelDesk may have cancelled it, and is back once it is clear that it stands", async () => {
      const { ticketAccess } = await import("@/server/services/capability.service");
      const { uuidv7 } = await import("@/server/lib/ids");
      const ticketed = async (o: InstantOrder) => {
        const id = uuidv7();
        const hex = id.replaceAll("-", "");
        await prisma.supplierDocument.create({
          data: { id, supplierBookingId: o.bookingId!, orderId: o.id, orderItemId: o.itemId, kind: "voucher_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: `test/${hex}`, contentType: "application/pdf", byteSize: 10, sha256: hex + hex, customerVisible: true },
        });
        return async () => {
          const [listed] = await ticketsOf(o.id);
          return { fulfilment: listed.fulfilment, files: listed.documents.length, opens: (await ticketAccess.documentOwner(id))!.customerVisible };
        };
      };
      const OFFERED = { fulfilment: "issued", files: 1, opens: true };
      const HIDDEN = { fulfilment: "not_applicable", files: 0, opens: false };

      const { o, id } = await handedOver("ticket");
      const seen = await ticketed(o);
      expect(await seen()).toEqual(HIDDEN);
      // Another flag on the same request changes nothing.
      await prisma.cancellationRequest.update({ where: { id }, data: { reasonCode: "cancel_near_start" } });
      expect(await seen()).toEqual(HIDDEN);
      expect(await refuse(o, id)).toEqual(REFUSED);
      expect(await seen()).toEqual(OFFERED);
      await service({ ...travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides, now: LATER(1.1 * HOUR) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
      expect(await seen()).toEqual(HIDDEN);

      // Asked by hand at 75%: nothing was sent, so the booking stands until TravelDesk operations cancel it.
      const partial = await asked("ticket-75");
      expect(await (await ticketed(partial.o))()).toEqual(OFFERED);

      // The same for a Desk client who asked in time, although that request is at 100%.
      const late = await desk("ticket-in-time", { freeCancellationUntilUtc: "2030-01-11T06:00:00.000Z" });
      await service().request({ orderId: late.id, orderItemId: late.itemId, kind: "exception", via: "customer" });
      expect(await service({ now: IN_50 }).staffRequest(as("ops"), { orderId: late.id, orderItemId: late.itemId, kind: "cancel", expectedPercent: 100 })).toMatchObject({ ok: true, manual: true, refundMinor: "45000" });
      expect(await (await ticketed(late))()).toEqual(OFFERED);
    });

    it("five ended requests whose read always fails do not keep a later one waiting", async () => {
      const failing = new Set<string>();
      for (let i = 0; i < svc.LATE_ENDED_MAX; i++) {
        const { o, id } = await handedOver(`starve-${i}`);
        expect(await refuse(o, id)).toEqual(REFUSED);
        failing.add(await refOf(o));
      }
      const { o, id } = await handedOver("starved");
      expect(await refuse(o, id)).toEqual(REFUSED);
      const found: ReadOutcome = { kind: "found", snapshot: await snapshot(o) };
      const td = travelDesk({ kind: "failed", reason: "timeout" });
      // An answer the read cannot even look at: it throws, every time.
      td.readStatus.mockImplementation((async (r: { supplierBookingId: string }) => (failing.has(r.supplierBookingId) ? { kind: "found" } : r.supplierBookingId === found.snapshot.ref ? found : { kind: "failed", reason: "timeout" })) as never);
      const run = (h: number) => service({ ...td.overrides, now: LATER(h * HOUR) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
      // Other ended requests of this suite may take a turn as well.
      for (let n = 0; n < 6; n++) await run(1.1);
      expect((await rows(o)).filter((r) => r.closedAt === null)).toMatchObject([{ reasonCode: "cancelled_after_end" }]);
      for (const ref of failing) expect(readsOf(td, ref)).toBe(1);
      // They come round again: an error is never the last word on a refund.
      for (let n = 0; n < 6; n++) await run(1.4);
      for (const ref of failing) expect(readsOf(td, ref)).toBe(2);
    });

    it("lands after the end while a request already waits at 100%: that one is flagged, never a second open one", async () => {
      const { o, id } = await handedOver("late-asked-again");
      expect(await refuse(o, id)).toEqual(REFUSED);
      // Asked again inside free cancellation, sent, failed and handed over as well.
      const { uuidv7 } = await import("@/server/lib/ids");
      const { id: openId } = await prisma.cancellationRequest.create({
        data: { id: uuidv7(), orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "supported", status: "requested", requestedVia: "customer", eligibility: { mode: "manual", lockedPercent: 100, lockedStepUntilUtc: null } },
      });
      await service({ ...travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides, now: LATER(1.1 * HOUR) }).advanceOpen({ max: 0, manual: { max: 0, ms: 60_000 } });
      expect(await rows(o)).toHaveLength(2);
      expect(await row(openId)).toMatchObject({ status: "requested", closedAt: null, reasonCode: "cancelled_after_end", attentionRequiredAt: expect.any(Date) });
      expect(await refunds(o)).toEqual([]);
    });

    it("TravelDesk accepted the cancel but still shows it booked: after 30 minutes it goes to our team too", async () => {
      const { o, id } = await failedCancel("not-reflected");
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o, { status: "CONFIRMED", rawStatus: 2 }) });
      const reread = async (minutes: number) => {
        await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancel_unverified", attentionRequiredAt: null, requestSentAt: new Date(Date.now() - minutes * 60_000) } });
        return engine.runJob("recover", o.bookingId!, { adapter: td.adapter, environment: "test", supplierCode: CODE, mutations: true, holder: `zz-${run}`, mutationTimeoutMs: 1_000, now: () => new Date(), readLimits: readLimits(1_000) });
      };
      expect(await reread(10)).toBe("cancel_unverified");
      expect((await booking(o)).state).toBe("cancel_unverified");
      // A cancel job a live worker still holds stops the move, and the next read tries again.
      const job = (lockedForMs: number) => prisma.supplierJob.updateMany({ where: { supplierBookingId: o.bookingId!, kind: "cancel" }, data: { status: "running", lockedBy: "zz-worker", lockedUntil: new Date(Date.now() + lockedForMs) } });
      await job(60_000);
      await expect(reread(31)).rejects.toThrow("still running");
      expect((await booking(o)).state).toBe("cancel_unverified");
      // One left by a worker that died after sending goes with the move, so it never sends a second cancel.
      await job(-60_000);
      expect(await reread(31)).toBe("cancel_not_reflected");
      expect(await jobs(o)).toEqual([{ status: "cancelled" }]);
      expect(await booking(o)).toMatchObject({ state: "confirmed", errorCode: "cancel_not_reflected", attentionRequiredAt: expect.any(Date) });
      await service({ now: LATER(60) }).advance((await row(id)) as never);
      expect(await row(id)).toMatchObject({ status: "requested", reasonCode: "manual_supplier_cancel" });
      expect((await row(id)).eligibility).toMatchObject({ mode: "manual", lockedPercent: 100 });
      expect(td.cancelCall).not.toHaveBeenCalled();
      expect(await refunds(o)).toEqual([]);

      // Without a client's request nobody could settle it here, so the engine goes on reading as before.
      await prisma.cancellationRequest.update({ where: { id }, data: { status: "refused", closedAt: new Date() } });
      expect(await reread(31)).toBe("cancel_unverified");
    });
  });

  describe("TravelDesk refused an API cancel under its policy (cancel_refused)", () => {
    /** The booking as `doCancel` leaves it. `from`: the state it was in before the cancel, reached with the stored moves of the engine. */
    async function refusedByPolicy(label: string, from: "confirmed" | "reserved") {
      const { uuidv7 } = await import("@/server/lib/ids");
      const o = await stepped(label);
      const id = uuidv7();
      const hex = id.replaceAll("-", "");
      const move = (fromState: string, toState: string) => prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: o.bookingId!, kind: "state_change", fromState, toState } });
      if (from === "confirmed") await move("awaiting_payment", "confirmed");
      await move(from, "cancelling");
      await move("cancelling", "cancel_refused");
      // `confirmed_at` is set on both on purpose: it proves nothing.
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancel_refused", confirmedAt: new Date(), closedAt: new Date(), pickupTimeMinutes: 500 } });
      await prisma.supplierDocument.create({
        data: { id, supplierBookingId: o.bookingId!, orderId: o.id, orderItemId: o.itemId, kind: "voucher_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: `test/${hex}`, contentType: "application/pdf", byteSize: 10, sha256: hex + hex, customerVisible: true },
      });
      return { o, documentId: id };
    }

    /** What each reader of tickets says about the order. */
    async function readers({ o, documentId }: { o: InstantOrder; documentId: string }) {
      const { ticketAccess } = await import("@/server/services/capability.service");
      const { documentService } = await import("@/server/services/document.service");
      const { emailAdapter } = await import("@/server/notifications/email.adapter");
      const { notificationService } = await import("@/server/services/notification.service");
      const [listed] = await ticketsOf(o.id);
      const detail = (await queue.orderDetail(as("ops"), o.reference))!;
      const read = await documentService
        .deliberateRead(as("ops"), o.bookingId!, { now: () => new Date(), source: null } as never)
        .then((r) => r.outcome, (e: { code?: string }) => e.code);
      const send = vi.spyOn(emailAdapter, "send").mockImplementation((async () => ({ kind: "sent", providerId: "zz-sent" })) as never);
      process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = "@outlyy.test";
      resetEnvCache();
      try {
        await notificationService.onTicketsReady({ orderId: o.id, orderItemId: o.itemId, documentVersion: 1 });
        const email = await prisma.notification.findFirstOrThrow({ where: { orderId: o.id, event: "TICKETS_READY" } });
        return {
          fulfilment: listed?.fulfilment ?? "not_applicable",
          files: listed?.documents.length ?? 0,
          opens: (await ticketAccess.documentOwner(documentId))!.customerVisible,
          admin: detail.bookings.find((b) => b.id === o.bookingId)!.stands,
          read,
          email: { status: email.status, reason: email.suppressedReason },
          sent: send.mock.calls.length,
        };
      } finally {
        send.mockRestore();
        if (savedEnv.NOTIFICATION_RECIPIENT_ALLOWLIST === undefined) delete process.env.NOTIFICATION_RECIPIENT_ALLOWLIST;
        else process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = savedEnv.NOTIFICATION_RECIPIENT_ALLOWLIST;
        resetEnvCache();
      }
    }

    it("a booking that was confirmed stands: its ticket is listed, opens, is emailed and can be fetched again", async () => {
      const b = await refusedByPolicy("policy-stands", "confirmed");
      // `no_source`: past the check, and no supplier is connected here.
      expect(await readers(b)).toEqual({ fulfilment: "issued", files: 1, opens: true, admin: true, read: "no_source", email: { status: "sent", reason: null }, sent: 1 });
    });

    it("a hold that was never confirmed has no ticket anywhere, although a time of confirmation is stored", async () => {
      const b = await refusedByPolicy("policy-hold", "reserved");
      expect(await readers(b)).toEqual({ fulfilment: "not_applicable", files: 0, opens: false, admin: false, read: "CONFLICT", email: { status: "suppressed", reason: "not_booked" }, sent: 0 });
    });

    /** One reconciliation run in which TravelDesk lists this booking alone. */
    async function reconciled(o: InstantOrder, over: Parameters<typeof snapshot>[1] = {}) {
      const snapshots = [await snapshot(o, over)];
      const adapter = { listWindow: async () => ({ snapshots, complete: false }), funds: async () => null, account: async () => ({ accountId: null }) } as never;
      return engine.reconcile({ adapter, environment: "test", supplierCode: CODE, readLimits: readLimits(1_000) });
    }
    const REASON = "TravelDesk now shows this booking cancelled. Ask TravelDesk what it returned. The client gets the same share. Then tell the client";

    it("cancelled at TravelDesk later: the ticket is hidden everywhere, staff are told, and no money moves by itself", async () => {
      const b = await refusedByPolicy("policy-later", "confirmed");
      const { o } = b;
      const { uuidv7 } = await import("@/server/lib/ids");
      // The client asked our team after the refusal. Refused long ago too, so only the activity ahead keeps it in the run.
      const ask = uuidv7();
      await prisma.cancellationRequest.create({ data: { id: ask, orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "exception", status: "exception_open", requestedVia: "customer", eligibility: {} } });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { closedAt: new Date(Date.now() - 40 * 86_400_000) } });

      // Still booked there, or another booking: nothing changes.
      await reconciled(o, { status: "CONFIRMED", rawStatus: 2 });
      await reconciled(o, { bookingReference: "OUTTD-ZZOTHER" });
      expect((await booking(o)).state).toBe("cancel_refused");

      expect((await reconciled(o)).skipped).toBeNull();
      expect(await booking(o)).toMatchObject({ state: "cancelled", errorCode: "cancelled_after_refusal", cancelledAt: expect.any(Date), attentionRequiredAt: expect.any(Date), closedAt: expect.any(Date) });
      expect(await readers(b)).toEqual({ fulfilment: "not_applicable", files: 0, opens: false, admin: false, read: "CONFLICT", email: { status: "suppressed", reason: "booking_cancelled" }, sent: 0 });
      expect((await queue.orderDetail(as("ops"), o.reference))!.bookings[0].reason).toBe(REASON);

      // Every way a refund could start by itself, with the client's question open and closed.
      const wake = async () => {
        const s = await sagaOn(o);
        await s.saga.notifier.bookingChanged(o.itemId, "cancelled");
        await s.saga.advance(o.sagaId);
        await service().advanceOpen(EVERY);
        await reconciled(o);
      };
      await wake();
      expect(await row(ask)).toMatchObject({ status: "exception_open", closedAt: null });
      await prisma.cancellationRequest.update({ where: { id: ask }, data: { status: "exception_closed", reasonCode: "handled_offline", closedAt: new Date() } });
      await wake();
      expect(await refunds(o)).toEqual([]);
      expect(await prisma.customerRemedy.count({ where: { orderItemId: o.itemId } })).toBe(0);

      // Staff settled it: the flag is cleared like any other, and the next runs do not raise it again.
      const flag = (await booking(o)).attentionRequiredAt!;
      expect(await prisma.$transaction((tx) => engine.clearAttention(tx, o.bookingId!, { orderId: o.id, expectedAttentionAt: flag, actorId: ops.id, reasonCode: "handled_offline", approvalId: uuidv7() }))).toBe("cleared");
      await reconciled(o);
      expect(await booking(o)).toMatchObject({ state: "cancelled", attentionRequiredAt: null });
      expect((await queue.orderDetail(as("ops"), o.reference))!.bookings[0].reason).toBeNull();
    });

    it("not while something automatic would refund it, and not for a hold that was never confirmed", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const open = await refusedByPolicy("policy-later-open", "confirmed");
      const id = uuidv7();
      await prisma.cancellationRequest.create({ data: { id, orderId: open.o.id, orderItemId: open.o.itemId, supplierBookingId: open.o.bookingId, kind: "supported", status: "cancelling", requestedVia: "customer", eligibility: {} } });
      await reconciled(open.o);
      expect((await booking(open.o)).state).toBe("cancel_refused");
      // The progress step ends the refused request, and the next run may mark the booking.
      await service().advance((await row(id)) as never);
      expect(await row(id)).toMatchObject({ status: "refused", closedAt: expect.any(Date) });
      await prisma.paymentSaga.update({ where: { id: open.o.sagaId }, data: { state: "confirm_pending" } });
      await reconciled(open.o);
      expect((await booking(open.o)).state).toBe("cancel_refused");
      await prisma.paymentSaga.update({ where: { id: open.o.sagaId }, data: { state: "fulfilled" } });
      await reconciled(open.o);
      expect((await booking(open.o)).state).toBe("cancelled");
      expect(await refunds(open.o)).toEqual([]);

      const hold = await refusedByPolicy("policy-later-hold", "reserved");
      await reconciled(hold.o);
      expect(await booking(hold.o)).toMatchObject({ state: "cancel_refused", attentionRequiredAt: null });
    });

    it("the late read of an earlier request finds it too, and opens no new request", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const o = await stepped("policy-later-read");
      const move = (fromState: string, toState: string) => prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: o.bookingId!, kind: "state_change", fromState, toState } });
      await move("awaiting_payment", "confirmed");
      const at = new Date(Date.now() - 2 * 3_600_000);
      const id = uuidv7();
      await prisma.cancellationRequest.create({
        data: { id, orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "supported", status: "refused", reasonCode: "supplier_refused_manual", requestedVia: "customer", closedAt: at, eligibility: { ...manualLockSnapshot(100, null), handedOverAtUtc: at.toISOString(), serviceStartUtc: STEPS.startUtc } },
      });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancel_refused", closedAt: new Date() } });
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      await service(td.overrides).advanceOpen(EVERY);
      expect(await booking(o)).toMatchObject({ state: "cancelled", errorCode: "cancelled_after_refusal", attentionRequiredAt: expect.any(Date) });
      expect(await rows(o)).toHaveLength(1);
      await service(td.overrides).advanceOpen(EVERY);
      expect(await refunds(o)).toEqual([]);
      expect(td.cancelCall).not.toHaveBeenCalled();
    });

    it("the order page's stamp stays the same until a row behind the page changes", async () => {
      const o = await stepped("page-stamp");
      const stamp = () => queue.pageStamp(as("ops"), o.reference);
      const first = await stamp();
      expect(await stamp()).toBe(first);
      expect(await queue.pageStamp(as("ops"), "OUT-ZZ-NONE")).not.toBe(first);
      await reconciled(o, { status: "CONFIRMED", rawStatus: 2 });
      expect(await stamp()).toBe(first);
      const r = await cancel(o, 75);
      const asked = await stamp();
      expect(asked).not.toBe(first);
      await prisma.cancellationRequest.update({ where: { id: (r as { requestId: string }).requestId }, data: { attentionRequiredAt: null } });
      expect(await stamp()).not.toBe(asked);
    });

    it("the manager reads that TravelDesk refused, not to send it to a manager", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const o = await desk("policy-desk");
      await prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: o.bookingId!, kind: "state_change", fromState: "awaiting_payment", toState: "confirmed" } });
      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancel_refused", closedAt: new Date() } });
      await prisma.cancellationRequest.create({
        data: { id: uuidv7(), orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "supported", status: "refused", reasonCode: "cancel_refused", requestedVia: "staff", eligibility: {}, closedAt: new Date() },
      });
      const offer = (await queue.orderDetail(as("ops"), o.reference))!.items[0].staffCancellation;
      expect(offer).toEqual({ allowed: false, message: "TravelDesk refused to cancel it. The booking and its ticket stand.", canAskManager: false });
    });
  });

  describe("the refund and the alerts", () => {
    it("a lock that cannot be read refunds nothing and tells staff", async () => {
      for (const [i, eligibility] of [{ mode: "manual" }, { mode: "manual", lockedPercent: "75" }, { mode: "manual", lockedPercent: 101 }, { lockedPercent: 75 }].entries()) {
        const { o, id } = await asked(`bad-lock-${i}`);
        await prisma.cancellationRequest.update({ where: { id }, data: { eligibility } });
        await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
        expect((await booking(o)).state).toBe("cancelled");
        await service().advanceOpen(EVERY);
        expect(await row(id)).toMatchObject({ status: "refund_failed", reasonCode: "refund_lock_unreadable", refundId: null, attentionRequiredAt: expect.any(Date) });
        expect(await refunds(o)).toEqual([]);
        // Nobody knows the percent, so it can be closed only once the whole item is back.
        for (const [refundedMinor, settled] of [[0n, false], [P75, false], [PAYABLE - 1n, false], [PAYABLE, true]] as const) {
          await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor } });
          expect(await svc.refundSettledElsewhere(prisma, id), String(refundedMinor)).toBe(settled);
        }
      }
    });

    it("a refund already made at the provider: no second one is opened, staff are told, and it can be closed once the locked amount is back", async () => {
      // At 50% the payment still has room for the locked amount after any of these, so the cap would not stop it.
      const half = PAYABLE / 2n;
      for (const [i, [outside, settled]] of ([[1n, false], [half, true], [half + 100n, true], [PAYABLE, true]] as const).entries()) {
        const o = await stepped(`outside-${i}`);
        const r = await cancel(o, 50, { now: IN_50 });
        const id = (r as { requestId: string }).requestId;
        await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
        await record(o, id, 50);
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: outside } });
        for (let n = 0; n < 2; n++) await service({ now: IN_50 }).advanceOpen(EVERY);
        expect(await row(id), String(outside)).toMatchObject({ status: "refund_failed", reasonCode: "refund_made_outside_outly", refundId: null, closedAt: null, attentionRequiredAt: expect.any(Date) });
        expect(await refunds(o)).toEqual([]);
        expect(await svc.refundSettledElsewhere(prisma, id), String(outside)).toBe(settled);
        const shown = (await queue.orderDetail(as("ops"), o.reference))!.cancellations[0];
        expect(shown.reason).toBe("Money was already refunded at the payment provider");
      }
    });

    /** A request at 50% (AED 225.00) whose booking TravelDesk shows cancelled, all 50% returned: only its refund is left. */
    const cancelledAt50 = async (label: string) => {
      const o = await stepped(label);
      const id = ((await cancel(o, 50, { now: IN_50 })) as { requestId: string }).requestId;
      await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
      expect(await record(o, id, 50)).toEqual(RECORDED(50));
      return { o, id };
    };
    const payment = (o: InstantOrder) => prisma.payment.findUniqueOrThrow({ where: { id: o.paymentId } });
    const STOPPED = { status: "refund_failed", reasonCode: "refund_made_outside_outly", refundId: null, attentionRequiredAt: expect.any(Date) };

    it("a dashboard refund whose webhook never came is read from the provider: no second refund, also when the webhook arrives later", async () => {
      const { o, id } = await cancelledAt50("webhook-lost");
      const half = PAYABLE / 2n;
      expect((await payment(o)).refundedMinor).toBe(0n);
      const p = provider({ over: { refundedMinor: half } });
      await service(p.overrides).advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id } })) as never);
      expect(p.getPayment).toHaveBeenCalledTimes(1);
      expect(await row(id)).toMatchObject(STOPPED);
      expect(await payment(o)).toMatchObject({ refundedMinor: half, status: "partially_refunded" });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(true);
      // The webhook brings the same total at last.
      await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: half } });
      await service().advanceOpen(EVERY);
      expect(await row(id)).toMatchObject(STOPPED);
      expect(await refunds(o)).toEqual([]);
    });

    it("a webhook that lands after our read, before the refund opens, still stops it", async () => {
      const { o, id } = await cancelledAt50("webhook-late");
      // The provider said nothing was refunded; the dashboard refund and its webhook come right after that answer.
      const p = provider({ over: { refundedMinor: 0n }, after: () => prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 1n } }) });
      await service(p.overrides).advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id } })) as never);
      expect(await row(id)).toMatchObject(STOPPED);
      // Our older read did not lower the recorded total.
      expect((await payment(o)).refundedMinor).toBe(1n);
      expect(await refunds(o)).toEqual([]);
    });

    it("a provider that cannot be read opens nothing; staff are told after a while, once; the refund opens when it can be read", async () => {
      const { o, id } = await cancelledAt50("unreadable");
      const unreadable: Array<[string, Overrides]> = [
        ["unknown", provider({ answer: async () => ({ kind: "unknown", sent: true, reason: "timeout" }) }).overrides],
        ["failed", provider({ answer: async () => ({ kind: "failed", definite: true, code: "not_found" }) }).overrides],
        ["throws", provider({ answer: async () => Promise.reject(new Error("network")) }).overrides],
        ["another account", provider({ over: { accountId: "zz-other" } }).overrides],
        ["another order", provider({ over: { providerOrderId: "zz-other" } }).overrides],
        ["no gateway", { gateways: { forProvider: () => null } }],
      ];
      const tick = async (overrides: Overrides, at: Date) => service({ ...overrides, now: () => at }).advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id } })) as never);
      const { cancelledAt } = await booking(o);
      const later = (ms: number) => new Date(cancelledAt!.getTime() + ms);
      for (const [name, overrides] of unreadable) {
        expect(await tick(overrides, later(60_000)), name).toBe("requested");
        expect(await row(id), name).toMatchObject({ status: "requested", attentionRequiredAt: null, reasonCode: "manual_supplier_cancel" });
      }
      const late = later(svc.CANCEL_STUCK_AFTER_MS);
      await tick(unreadable[0][1], late);
      expect(await row(id)).toMatchObject({ status: "requested", reasonCode: "refund_provider_unreadable", attentionRequiredAt: late });
      // Staff clear it: the same reason is not raised again.
      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
      await tick(unreadable[0][1], later(svc.CANCEL_STUCK_AFTER_MS + 60_000));
      expect((await row(id)).attentionRequiredAt).toBeNull();
      expect(await refunds(o)).toEqual([]);

      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: late } });
      expect(await tick({}, later(svc.CANCEL_STUCK_AFTER_MS + 120_000))).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE / 2n }]);
      // The flag only said it was waiting.
      expect((await row(id)).attentionRequiredAt).toBeNull();
    });

    it("two items: while the other item's refund is open it waits, so that one cannot hide an equal refund made outside", async () => {
      for (const outside of [10_000n, 0n]) {
        const { o, id } = await cancelledAt50(`two-items-${outside}`);
        const { uuidv7 } = await import("@/server/lib/ids");
        const base = await prisma.orderItem.findUniqueOrThrow({ where: { id: o.itemId } });
        const [itemB, refundB] = [uuidv7(), uuidv7()];
        // Items are fixed once an order has its payment saga, so triggers are off for this one insert.
        await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
          await tx.orderItem.create({ data: { ...base, id: itemB, quoteId: null, quoteLineIndex: null, pax: base.pax as object, marginSnapshot: base.marginSnapshot as object, cancellationPolicySnapshot: base.cancellationPolicySnapshot as object, addons: base.addons as object } as never });
        });
        await prisma.refund.create({ data: { id: refundB, paymentId: o.paymentId, orderItemId: itemB, provider: "fake_aed_card", idempotencyKey: `zz-b5p-${run}-${refundB}`, amountMinor: 10_000n, currency: "AED", status: "accepted", reason: "customer_cancellation" } });
        // The provider shows `outside` and not yet our own refund: outside less open is zero, and it looks clean.
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: outside } });
        expect(await (await import("@/server/payments/refunds")).refundedOutsideOutlyMinor(prisma, o.paymentId)).toBe(0n);
        const p = provider();
        const now = new Date((await booking(o)).cancelledAt!.getTime() + 60_000);
        const tick = async (overrides: Overrides = p.overrides, at = now) => service({ ...overrides, now: () => at }).advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id } })) as never);
        expect(await tick()).toBe("requested");
        expect(p.getPayment).not.toHaveBeenCalled();
        expect(await refunds(o)).toEqual([]);
        expect(await row(id)).toMatchObject({ status: "requested", attentionRequiredAt: null });
        await tick(p.overrides, new Date(now.getTime() + svc.CANCEL_STUCK_AFTER_MS));
        expect(await row(id)).toMatchObject({ status: "requested", reasonCode: "refund_waits_for_other", attentionRequiredAt: expect.any(Date) });

        // It settles, and the provider's total now shows both.
        await prisma.refund.update({ where: { id: refundB }, data: { status: "succeeded" } });
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 10_000n + outside } });
        await tick();
        if (outside) {
          expect(await row(id)).toMatchObject(STOPPED);
          expect(await refunds(o)).toEqual([]);
        } else {
          expect((await row(id)).status).toBe("refund_pending");
          expect(await refunds(o)).toMatchObject([{ amountMinor: PAYABLE / 2n }]);
        }
      }
    });

    it("another refund that opens while we read the provider is seen under the lock", async () => {
      const { o, id } = await cancelledAt50("two-items-race");
      const { uuidv7 } = await import("@/server/lib/ids");
      const refundB = uuidv7();
      const p = provider({ after: () => prisma.refund.create({ data: { id: refundB, paymentId: o.paymentId, orderItemId: o.itemId, provider: "fake_aed_card", idempotencyKey: `zz-b5p-${run}-${refundB}`, amountMinor: 1_000n, currency: "AED", status: "requested", reason: "zz_other" } }) });
      await service(p.overrides).advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id } })) as never);
      expect((await row(id)).status).toBe("requested");
      expect(await refunds(o)).toMatchObject([{ id: refundB }]);
    });

    const HALF = PAYABLE / 2n;
    const OUTSIDE_STOPPED = { status: "refund_failed", reasonCode: "refund_made_outside_outly", attentionRequiredAt: expect.any(Date) };

    it("a dashboard refund made after the refund opened, before it was sent: nothing is sent and staff are told", async () => {
      const { o, id } = await cancelledAt50("send-outside");
      const b = await bank(o);
      // Opened, and the run ended before it was sent.
      await b.run(id, { driveRefund: undefined });
      expect((await row(id)).status).toBe("refund_pending");
      b.dashboard(HALF);
      expect(await b.run(id)).toBe("refund_failed");
      expect(b.refund).not.toHaveBeenCalled();
      expect(await row(id)).toMatchObject(OUTSIDE_STOPPED);
      expect(await refunds(o)).toMatchObject([{ status: "failed", providerRefundId: null }]);
      expect(await payment(o)).toMatchObject({ refundedMinor: HALF, status: "partially_refunded" });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(true);
    });

    it("a dashboard refund made while ours waits for the provider to come back: ours is never sent", async () => {
      const { o, id } = await cancelledAt50("send-outage");
      const b = await bank(o, ["down"]);
      expect(await b.run(id)).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ status: "requested" }]);
      // The list cannot be read: nothing is decided and nothing is sent.
      b.state.listed = false;
      expect(await b.run(id)).toBe("refund_pending");
      expect(b.refund).toHaveBeenCalledTimes(1);
      b.state.listed = true;
      b.dashboard(HALF);
      expect(await b.run(id)).toBe("refund_failed");
      expect(b.refund).toHaveBeenCalledTimes(1);
      expect(b.made).toHaveLength(1);
      expect(await row(id)).toMatchObject(OUTSIDE_STOPPED);
    });

    it("waits through an outage and is sent once the provider is back and shows nothing refunded", async () => {
      const { o, id } = await cancelledAt50("send-later");
      const b = await bank(o, ["down"]);
      await b.run(id);
      expect(await b.run(id)).toBe("refund_pending");
      expect(b.refund).toHaveBeenCalledTimes(2);
      expect(b.made).toMatchObject([{ amountMinor: HALF }]);
      expect(await refunds(o)).toMatchObject([{ status: "accepted", providerRefundId: b.made[0].providerRefundId }]);
    });

    it("an answer that was lost: our own refund is followed, not taken for an outside one; one never made goes again with the same key", async () => {
      const landed = await cancelledAt50("send-lost");
      const a = await bank(landed.o, ["lost"]);
      await a.run(landed.id);
      expect(await refunds(landed.o)).toMatchObject([{ status: "unknown" }]);
      expect(await a.run(landed.id)).toBe("refund_pending");
      expect(a.made).toHaveLength(1);
      expect(await refunds(landed.o)).toMatchObject([{ status: "accepted", providerRefundId: a.made[0].providerRefundId }]);

      const gone = await cancelledAt50("send-never");
      const b = await bank(gone.o, ["never"]);
      await b.run(gone.id);
      expect(await b.run(gone.id)).toBe("refund_pending");
      expect(b.refund).toHaveBeenCalledTimes(2);
      expect(b.refund.mock.calls[1]).toEqual(b.refund.mock.calls[0]);
      expect(b.made).toHaveLength(1);
      expect((await refunds(gone.o))[0].status).toBe("accepted");
      expect((await row(gone.id)).status).toBe("refund_pending");
    });

    it("sent, then the run died before it was written down: found by its reference and not sent again", async () => {
      const { o, id } = await cancelledAt50("send-crash");
      const b = await bank(o);
      await b.run(id, { driveRefund: undefined });
      const [mine] = await refunds(o);
      b.own(mine.idempotencyKey, HALF, "pending");
      expect(await b.run(id)).toBe("refund_pending");
      expect(b.refund).not.toHaveBeenCalled();
      expect(await refunds(o)).toMatchObject([{ status: "accepted", providerRefundId: b.made[0].providerRefundId }]);
    });

    it("the payments tick leaves an unsent manual refund to its request; an ordinary refund is sent with no extra read", async () => {
      const { uuidv7 } = await import("@/server/lib/ids");
      const manual = await cancelledAt50("send-tick");
      const m = await bank(manual.o);
      await m.run(manual.id, { driveRefund: undefined });
      const o = await stepped("send-ordinary");
      const b = await bank(o);
      const id = uuidv7();
      await prisma.refund.create({ data: { id, paymentId: o.paymentId, orderItemId: o.itemId, provider: "fake_aed_card", idempotencyKey: `zz-b5p-${run}-${id}`, amountMinor: PAYABLE, currency: "AED", status: "requested", reason: "customer_cancellation" } });
      expect(await b.driver.drive(id)).toBe("accepted");
      expect(b.refund).toHaveBeenCalledTimes(1);
      expect(b.getPayment).not.toHaveBeenCalled();
      expect(b.listRefunds).not.toHaveBeenCalled();
      const driven = await b.driver.driveOpen(500);
      expect(driven).toBeGreaterThan(0);
      expect(await refunds(manual.o)).toMatchObject([{ status: "requested" }]);
    });

    it("a payment that never matches ends for staff a day after that was first seen; close_refund_failed can then settle it", async () => {
      const wrong: Array<[string, Overrides]> = [
        ["no gateway", { gateways: { forProvider: () => null } }],
        ["another account", provider({ over: { accountId: "zz-other" } }).overrides],
        ["refused account", provider({ answer: async () => ({ kind: "unknown", sent: false, reason: "account_mismatch" }) }).overrides],
      ];
      for (const [i, [name, overrides]] of wrong.entries()) {
        const { o, id } = await cancelledAt50(`mismatch-${i}`);
        const cancelledAt = (await booking(o)).cancelledAt!.getTime();
        const tick = async (over: Overrides, ms: number) => service({ ...over, now: () => new Date(cancelledAt + ms) }).advance((await row(id)) as never);
        const DAY = 24 * 60 * 60_000;
        // An outage alone never ends it, however long.
        await tick(provider({ answer: async () => ({ kind: "unknown", sent: true, reason: "timeout" }) }).overrides, DAY + 60_000);
        expect(await row(id), name).toMatchObject({ status: "requested", reasonCode: "refund_provider_unreadable" });
        expect(await tick(overrides, DAY + 120_000), name).toBe("requested");
        expect(await row(id), name).toMatchObject({ status: "requested", reasonCode: "refund_provider_mismatch", attentionRequiredAt: expect.any(Date) });
        // The cancellation is over a day old, the mismatch is not. An outage in between does not restart its day.
        expect(await tick(overrides, DAY + 180_000), name).toBe("requested");
        expect(await tick(provider({ answer: async () => ({ kind: "unknown", sent: true, reason: "timeout" }) }).overrides, DAY + 240_000), name).toBe("requested");
        expect(await tick(overrides, 2 * DAY + 60_000), name).toBe("requested");
        expect(await tick(overrides, 2 * DAY + 120_000), name).toBe("refund_failed");
        expect(await row(id), name).toMatchObject({ status: "refund_failed", reasonCode: "refund_provider_mismatch", refundId: null, closedAt: null, attentionRequiredAt: expect.any(Date) });
        expect(await refunds(o), name).toEqual([]);

        // Still no match: the staff evidence decides. An outage proves nothing. Readable again: only the provider's total counts.
        expect(await service(overrides).refundCloseProof(id), name).toBe("evidence");
        expect(await service(provider({ answer: async () => ({ kind: "unknown", sent: true, reason: "timeout" }) }).overrides).refundCloseProof(id), name).toBeNull();
        expect(await service().refundCloseProof(id), name).toBeNull();
        expect(await service(provider({ over: { refundedMinor: HALF } }).overrides).refundCloseProof(id), name).toBe("provider");
      }
    });

    describe("the record after the refund failed", () => {
      const NOTHING: Overrides = { gateways: { forProvider: () => null } };
      const DOWN = provider({ answer: async () => ({ kind: "unknown", sent: true, reason: "timeout" }) }).overrides;
      const detail = async (o: InstantOrder) => (await queue.orderDetail(as("ops"), o.reference))!;
      /** Refused before a refund was opened, with nothing known to be back. */
      const refusedRefund = async (label: string, reasonCode = "refund_refund_cap") => {
        const made = await cancelledAt50(label);
        await prisma.cancellationRequest.update({ where: { id: made.id }, data: { status: "refund_failed", reasonCode, attentionRequiredAt: new Date() } });
        return made;
      };
      /** A 0 that was saved while the request stays open, and why. */
      const HELD = (heldBy: string) => ({ ...RECORDED(0), heldBy });
      const OPEN_ZERO = { status: "refund_failed", refundId: null, closedAt: null, attentionRequiredAt: expect.any(Date), eligibility: { returnedPercent: 0 } };
      /** Another item on the same order. Items are fixed once an order has its payment saga, so triggers are off for this one insert. */
      const secondItem = async (o: InstantOrder) => {
        const { uuidv7 } = await import("@/server/lib/ids");
        const base = await prisma.orderItem.findUniqueOrThrow({ where: { id: o.itemId } });
        const id = uuidv7();
        await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
          await tx.orderItem.create({ data: { ...base, id, quoteId: null, quoteLineIndex: null, pax: base.pax as object, marginSnapshot: base.marginSnapshot as object, cancellationPolicySnapshot: base.cancellationPolicySnapshot as object, addons: base.addons as object } as never });
        });
        return id;
      };
      /** A refund of ours for an item that no cancellation request names. */
      const refundOf = async (o: InstantOrder, orderItemId: string, amountMinor: bigint, status: string) => {
        const { uuidv7 } = await import("@/server/lib/ids");
        const id = uuidv7();
        await prisma.refund.create({ data: { id, paymentId: o.paymentId, orderItemId, provider: "fake_aed_card", idempotencyKey: `zz-b5p-${run}-${id}`, amountMinor, currency: "AED", status, reason: "zz_other" } });
        return id;
      };

      it("no refund was opened: the share can be corrected, nothing is sent, and the close asks for the new share", async () => {
        const { o, id } = await cancelledAt50("fix-share");
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 9_000n } });
        expect(await service().advance((await row(id)) as never)).toBe("refund_failed");
        const before = await row(id);
        expect(before).toMatchObject(STOPPED);
        const shown = await detail(o);
        expect(shown.items[0].manualCancellation).toMatchObject({ requestId: id, percent: 50, returnedPercent: 50, supplierCancelled: true, refundRefused: true });
        expect(shown.cancellations[0]).toMatchObject({ share: { percent: 50, minor: "22500", currency: "AED", recorded: true } });
        expect(shown.cancellations[0]).not.toHaveProperty("eligibility");
        expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);

        expect(await record(o, id, 51)).toEqual({ ok: false, reason: "too_high", max: 50 });
        expect(await record(o, id, 20)).toEqual(RECORDED(20));
        expect(await row(id)).toMatchObject({ status: "refund_failed", reasonCode: before.reasonCode, attentionRequiredAt: before.attentionRequiredAt, refundId: null, closedAt: null, eligibility: { returnedPercent: 20 } });
        expect(await audits(id, "order.cancel_supplier_return_recorded")).toBe(2);
        for (let n = 0; n < 2; n++) await service().advanceOpen(EVERY);
        expect(await row(id)).toMatchObject({ status: "refund_failed", refundId: null });
        expect(await refunds(o)).toEqual([]);
        expect(await svc.refundSettledElsewhere(prisma, id)).toBe(true);
      });

      it("corrected to 0: always saved, and it ends as cancelled with no refund only when the provider shows that no money went back", async () => {
        const { o, id } = await refusedRefund("fix-zero");
        const before = await row(id);
        expect(await record(o, id, 0, { overrides: NOTHING })).toEqual(HELD("provider_mismatch"));
        const held = await row(id);
        expect(held).toMatchObject({ ...OPEN_ZERO, reasonCode: before.reasonCode, attentionRequiredAt: before.attentionRequiredAt });
        // The page asks for no refund any more, and the 0 can be recorded again.
        const open = await detail(o);
        expect(open.cancellations[0]).toMatchObject({ share: { percent: 0, minor: "0", recorded: true } });
        expect(open.items[0].manualCancellation).toMatchObject({ requestId: id, returnedPercent: 0, refundRefused: true });
        // The same 0 again, still not proven: only the reason is new, and nothing is written.
        expect(await record(o, id, 0, { overrides: DOWN })).toEqual(HELD("provider_unread"));
        expect(await row(id)).toEqual(held);
        expect(await audits(id, "order.cancel_supplier_return_recorded")).toBe(2);
        expect(await audits(id, "order.cancel_closed_no_refund")).toBe(0);
        for (let n = 0; n < 2; n++) await service().advanceOpen(EVERY);
        expect(await row(id)).toEqual(held);
        expect(await record(o, id, 0)).toEqual(RECORDED(0));
        expect(await row(id)).toMatchObject({ status: "refused", reasonCode: "cancelled_no_refund", closedAt: expect.any(Date), attentionRequiredAt: null, refundId: null, eligibility: { returnedPercent: 0 } });
        expect(await audits(id, "order.cancel_closed_no_refund")).toBe(1);
        expect(await audits(id, "order.cancel_supplier_return_recorded")).toBe(3);
        expect(await refunds(o)).toEqual([]);
        const shown = await detail(o);
        expect(shown.items[0].manualCancellation).toBeNull();
        expect(shown.cancellations[0]).toMatchObject({ share: { percent: 0, minor: "0", recorded: true } });
        expect(await record(o, id, 40)).toEqual({ ok: false, reason: "ended" });
      });

      it("corrected to 0 after money went back: saved but not ended, whether Outly knew of it or the provider says so now", async () => {
        const known = await refusedRefund("fix-zero-known");
        await prisma.payment.update({ where: { id: known.o.paymentId }, data: { refundedMinor: 1n } });
        const told = await refusedRefund("fix-zero-told");
        for (const [{ o, id }, overrides] of [[known, {}], [told, provider({ over: { refundedMinor: HALF } }).overrides]] as const) {
          const before = await row(id);
          expect(await record(o, id, 0, { overrides })).toEqual(HELD("money_back"));
          expect(await row(id)).toMatchObject({ ...OPEN_ZERO, reasonCode: before.reasonCode });
          expect(await audits(id, "order.cancel_supplier_return_recorded")).toBe(2);
          expect(await audits(id, "order.cancel_closed_no_refund")).toBe(0);
          // A person may end it with the evidence; it never counts as refunded.
          expect(await service(overrides).refundCloseProof(id)).toBe("evidence");
          expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
        }
        expect(await payment(told.o)).toMatchObject({ refundedMinor: HALF });
      });

      it("corrected to 0 while another refund of the payment is open: saved, not ended, and no evidence ends it either", async () => {
        const { o, id } = await refusedRefund("zero-open-before");
        const other = await refundOf(o, await secondItem(o), 10_000n, "accepted");
        const p = provider();
        expect(await record(o, id, 0, { overrides: p.overrides })).toEqual(HELD("refund_open"));
        expect(p.getPayment).not.toHaveBeenCalled();
        expect(await row(id)).toMatchObject(OPEN_ZERO);
        for (const overrides of [{}, NOTHING]) expect(await service(overrides).refundCloseProof(id)).toBeNull();
        // It settles as our own refund of the other item: nothing went back for this one.
        await prisma.refund.update({ where: { id: other }, data: { status: "succeeded" } });
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 10_000n } });
        expect(await service().refundCloseProof(id)).toBeNull();
        expect(await record(o, id, 0)).toEqual(RECORDED(0));
        expect(await row(id)).toMatchObject({ status: "refused", reasonCode: "cancelled_no_refund" });

        // Opened while the provider was read: seen with the payment locked.
        const during = await refusedRefund("zero-open-during");
        const itemB = await secondItem(during.o);
        const opens = provider({ after: () => refundOf(during.o, itemB, 10_000n, "requested") });
        expect(await record(during.o, during.id, 0, { overrides: opens.overrides })).toEqual(HELD("refund_open"));
        expect(opens.getPayment).toHaveBeenCalledTimes(1);
        expect(await row(during.id)).toMatchObject(OPEN_ZERO);
        const proof = await refusedRefund("zero-open-proof");
        const itemC = await secondItem(proof.o);
        expect(await record(proof.o, proof.id, 0, { overrides: provider({ over: { refundedMinor: 10_000n } }).overrides })).toEqual(HELD("money_back"));
        expect(await service(provider({ after: () => refundOf(proof.o, itemC, 1_000n, "requested") }).overrides).refundCloseProof(proof.id)).toBeNull();
      });

      it("corrected to 0 after a refund of ours for the same item that no request names: money went back", async () => {
        const { o, id } = await refusedRefund("zero-own");
        await refundOf(o, o.itemId, 5_000n, "succeeded");
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 5_000n } });
        expect(await (await import("@/server/payments/refunds")).refundedOutsideOutlyMinor(prisma, o.paymentId)).toBe(0n);
        expect(await record(o, id, 0)).toEqual(HELD("money_back"));
        expect(await row(id)).toMatchObject(OPEN_ZERO);
        expect(await service().refundCloseProof(id)).toBe("evidence");
      });

      it("two items: the other one refunded by us does not hold a 0, refunded outside it does", async () => {
        const ours = await refusedRefund("zero-two-ours");
        await refundOf(ours.o, await secondItem(ours.o), 10_000n, "succeeded");
        await prisma.payment.update({ where: { id: ours.o.paymentId }, data: { refundedMinor: 10_000n } });
        expect(await record(ours.o, ours.id, 0)).toEqual(RECORDED(0));
        expect(await row(ours.id)).toMatchObject({ status: "refused", reasonCode: "cancelled_no_refund" });

        const outside = await cancelledAt50("zero-two-outside");
        await secondItem(outside.o);
        await prisma.payment.update({ where: { id: outside.o.paymentId }, data: { refundedMinor: 10_000n } });
        expect(await service().advance((await row(outside.id)) as never)).toBe("refund_failed");
        expect(await row(outside.id)).toMatchObject(STOPPED);
        expect(await record(outside.o, outside.id, 0)).toEqual(HELD("money_back"));
        expect(await row(outside.id)).toMatchObject({ ...OPEN_ZERO, reasonCode: "refund_made_outside_outly" });
        expect(await service().refundCloseProof(outside.id)).toBe("evidence");
      });

      it("a refund was opened and failed: the share is final, and says why", async () => {
        const { o, id } = await cancelledAt50("fix-late");
        expect(await service().advance((await row(id)) as never)).toBe("refund_pending");
        expect(await service({ driveRefund: async () => "failed" }).advance((await row(id)) as never)).toBe("refund_failed");
        const before = await row(id);
        expect(before.refundId).not.toBeNull();
        for (const percent of [0, 20]) expect(await record(o, id, percent)).toEqual({ ok: false, reason: "failed_refund" });
        expect(await row(id)).toEqual(before);
        const shown = await detail(o);
        expect(shown.items[0].manualCancellation).toBeNull();
        expect(shown.cancellations[0]).toMatchObject({ share: { percent: 50, minor: "22500", recorded: true } });
      });

      it("a run that read the row before a new record never ends it for the old mismatch", async () => {
        const { o, id } = await cancelledAt50("stale-mismatch");
        const cancelledAt = (await booking(o)).cancelledAt!.getTime();
        const HOUR = 3_600_000;
        const at = (hours: number): Overrides => ({ ...NOTHING, now: () => new Date(cancelledAt + hours * HOUR) });
        expect(await service(at(1)).advance((await row(id)) as never)).toBe("requested");
        const stale = await row(id);
        expect(stale).toMatchObject({ reasonCode: "refund_provider_mismatch" });
        expect(await record(o, id, 0, { overrides: at(25) })).toEqual(RECORDED(0));
        expect(await service(at(26)).advance(stale as never)).toBe("requested");
        expect(await row(id)).toMatchObject({ status: "requested", closedAt: null, eligibility: { returnedPercent: 0 } });
        // The next run reads the new record.
        expect(await service(at(26)).advance((await row(id)) as never)).toBe("refused");
        expect(await row(id)).toMatchObject({ status: "refused", reasonCode: "cancelled_no_refund" });
        expect(await refunds(o)).toEqual([]);
      });

      it("a record of 0 is never closed as refunded, whatever the provider or the evidence says", async () => {
        const { o, id } = await refusedRefund("zero-close", "refund_provider_mismatch");
        expect(await service(NOTHING).refundCloseProof(id)).toBe("evidence");
        await prisma.cancellationRequest.update({ where: { id }, data: { eligibility: { ...manualLockSnapshot(50, UNTIL_50), returnedPercent: 0 } } });
        // Still no match: a person may end it. A provider that is only down proves nothing.
        expect(await service(NOTHING).refundCloseProof(id)).toBe("evidence");
        expect(await service(DOWN).refundCloseProof(id)).toBeNull();
        // All of the money is back: still the evidence, never the provider's total, which would mean refunded.
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: PAYABLE } });
        expect(await service().refundCloseProof(id)).toBe("evidence");
        expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
        // Nothing went back after all: no person has to decide, and recording 0 once more ends it.
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 0n } });
        expect(await service().refundCloseProof(id)).toBeNull();
        expect(await record(o, id, 0)).toEqual(RECORDED(0));
        expect(await row(id)).toMatchObject({ status: "refused", reasonCode: "cancelled_no_refund" });
      });
    });

    it("an opened refund that was never sent also ends a day after the first mismatch, however old it is", async () => {
      const { o, id } = await cancelledAt50("mismatch-open");
      const b = await bank(o);
      await b.run(id, { driveRefund: undefined });
      const { createRefundDriver } = await import("@/server/payments/refunds");
      const none = { forProvider: () => null } as never;
      const at = (ms: number) => () => new Date(Date.now() + ms);
      const run = async (now: () => Date) => service({ gateways: none, now, driveRefund: createRefundDriver({ gateways: none, now }).drive }).advance((await row(id)) as never);
      const DAY = 24 * 60 * 60_000;
      expect(await run(at(3 * DAY))).toBe("refund_pending");
      expect(await row(id)).toMatchObject({ status: "refund_pending", reasonCode: "refund_provider_mismatch", attentionRequiredAt: expect.any(Date) });
      expect(await run(at(3 * DAY + 60_000))).toBe("refund_pending");
      // It matches again while the provider takes no refund: the flag is over, and the next mismatch is a first one.
      const down = await bank(o, ["down"], at(3 * DAY + 120_000));
      expect(await down.run(id)).toBe("refund_pending");
      expect(await row(id)).toMatchObject({ reasonCode: null, attentionRequiredAt: null });
      expect(await run(at(4 * DAY + 60_000))).toBe("refund_pending");
      expect(await run(at(5 * DAY))).toBe("refund_pending");
      expect(await run(at(5 * DAY + 120_000))).toBe("refund_failed");
      expect(await row(id)).toMatchObject({ status: "refund_failed", reasonCode: "refund_provider_mismatch", attentionRequiredAt: expect.any(Date) });
      expect(await refunds(o)).toMatchObject([{ status: "failed", providerRefundId: null }]);
    });

    it("two refunds at the provider with our reference, or one with another amount: nothing is sent and staff are told once", async () => {
      for (const [i, amounts] of [[HALF, HALF], [HALF - 1n]].entries()) {
        const { o, id } = await cancelledAt50(`reference-${i}`);
        const b = await bank(o);
        await b.run(id, { driveRefund: undefined });
        const [mine] = await refunds(o);
        for (const amount of amounts) b.own(mine.idempotencyKey, amount, "pending");
        expect(await b.run(id)).toBe("refund_pending");
        expect(await row(id)).toMatchObject({ status: "refund_pending", reasonCode: "refund_reference_mismatch", attentionRequiredAt: expect.any(Date) });
        // Staff clear it: not raised again for the same reason.
        await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
        expect(await b.run(id)).toBe("refund_pending");
        expect((await row(id)).attentionRequiredAt).toBeNull();
        expect(b.refund).not.toHaveBeenCalled();
        expect(await refunds(o)).toMatchObject([{ status: "requested" }]);
      }
    });

    it("close_manual_request's read marks a booking TravelDesk shows cancelled, as the check does; still booked changes nothing", async () => {
      const gone = await asked("close-read-cancelled");
      const input = { orderId: gone.o.id, requestId: gone.id };
      expect(await service(travelDesk({ kind: "found", snapshot: await snapshot(gone.o) }).overrides).readForClose(as("ops"), input)).toMatchObject({ ok: true, outcome: "cancelled" });
      expect((await booking(gone.o)).state).toBe("cancelled");
      expect(await audits(gone.id, "order.cancel_supplier_cancelled")).toBe(1);
      await service().advanceOpen(EVERY);
      expect(await refunds(gone.o)).toEqual([]);
      expect(await row(gone.id)).toMatchObject({ status: "requested", reasonCode: "supplier_return_not_recorded" });
      await record(gone.o, gone.id, 75);
      await service().advanceOpen(EVERY);
      expect(await refunds(gone.o)).toMatchObject([{ amountMinor: P75 }]);

      const { o, id } = await asked("close-read-booked");
      const before = await row(id);
      expect(await service(travelDesk({ kind: "found", snapshot: await snapshot(o, { status: "CONFIRMED", rawStatus: 2 }) }).overrides).readForClose(as("ops"), { orderId: o.id, requestId: id })).toMatchObject({ ok: true, outcome: "still_booked" });
      expect(await row(id)).toEqual(before);
      expect((await booking(o)).state).toBe("confirmed");
    });

    describe("the budget of waiting manual requests", () => {
      const OPEN = ["requested", "cancelling", "cancel_unverified", "refund_pending"];
      /** Open supported requests of the whole database: other suites may have left some. */
      async function open() {
        const all = await prisma.cancellationRequest.findMany({ where: { kind: "supported", status: { in: OPEN } }, select: { eligibility: true } });
        const { readManualLock } = await import("@/server/services/manual-cancellation");
        const manual = all.filter((r) => readManualLock(r.eligibility)).length;
        return { manual, ordinary: all.length - manual };
      }

      it("older waiting manual requests never hold back a newer ordinary one", async () => {
        for (const n of [1, 2, 3]) await asked(`queue-old-${n}`);
        const { uuidv7 } = await import("@/server/lib/ids");
        const o = await stepped("queue-ordinary", { bookingState: "cancelled" });
        const id = uuidv7();
        await prisma.cancellationRequest.create({ data: { id, orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId, kind: "supported", status: "cancelling", requestedVia: "customer", eligibility: {} } });
        const { ordinary } = await open();
        // Room for the ordinary ones only: a manual one among them would push the newest out.
        await service().advanceOpen({ max: ordinary, manual: { max: 0 } });
        expect((await row(id)).status).toBe("refund_pending");
      });

      it("takes turns: every one is visited over the runs, and waiting changes nothing on the row", async () => {
        const mine = await Promise.all([1, 2, 3].map((n) => cancelledAt50(`queue-turn-${n}`)));
        const p = provider({ answer: async () => ({ kind: "unknown", sent: true, reason: "timeout" }) });
        const before = await Promise.all(mine.map(({ id }) => row(id)));
        const { manual } = await open();
        for (let n = 0; n < Math.ceil(manual / 2); n++) expect((await service(p.overrides).advanceOpen({ max: 0, manual: { max: 2, ms: 60_000 } })).visited).toBeLessThanOrEqual(2);
        const read = p.getPayment.mock.calls.map(([gatewayPaymentId]) => gatewayPaymentId);
        for (const { o } of mine) expect(read).toContain(o.gatewayPaymentId);
        // An approval waiting on the row compares `updatedAt`.
        expect(await Promise.all(mine.map(({ id }) => row(id)))).toEqual(before);
      });

      it("its time ends the turn: slow provider reads start no further row", async () => {
        for (const n of [1, 2]) await cancelledAt50(`queue-slow-${n}`);
        const p = provider({ answer: () => new Promise((done) => setTimeout(() => done({ kind: "unknown", sent: true, reason: "timeout" }), 2_100)) });
        await service(p.overrides).advanceOpen({ max: 0, manual: { max: 500, ms: 2_000 } });
        expect(p.getPayment.mock.calls.length).toBeLessThanOrEqual(1);
        expect((await service().advanceOpen({ max: 0, manual: { max: 500, ms: 0 } })).visited).toBe(0);
      });
    });

    it("close_refund_failed asks the provider for what is owed: the recorded share, else the most it can be, never the whole item", async () => {
      const { o, id } = await asked("settled");
      await prisma.cancellationRequest.update({ where: { id }, data: { status: "refund_failed", reasonCode: "refund_refund_cap" } });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
      await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: P75 - 1n } });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
      await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: P75 } });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(true);
      await prisma.cancellationRequest.update({ where: { id }, data: { eligibility: { ...manualLockSnapshot(75, UNTIL_75), returnedPercent: 40 } } });
      for (const [refundedMinor, settled] of [[17_999n, false], [18_000n, true]] as const) {
        await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor } });
        expect(await svc.refundSettledElsewhere(prisma, id), String(refundedMinor)).toBe(settled);
      }
    });

    it("keeps its own reason, is never called stuck, and a cleared flag comes back near the step's end", async () => {
      const { id } = await asked("alerts");
      const tick = (at: Date) => service({ now: () => at }).advanceOpen(EVERY);
      const late = new Date((await row(id)).createdAt.getTime() + svc.CANCEL_STUCK_AFTER_MS + 60_000);
      await tick(late);
      expect(await row(id)).toMatchObject({ status: "requested", reasonCode: "manual_supplier_cancel", attentionRequiredAt: expect.any(Date) });
      // Staff clear it: not raised again as stuck or as a missing job.
      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
      await tick(late);
      expect(await row(id)).toMatchObject({ reasonCode: "manual_supplier_cancel", attentionRequiredAt: null });
      await tick(new Date(Date.parse(UNTIL_75) - svc.CANCEL_DEADLINE_MARGIN_MS + 60_000));
      expect(await row(id)).toMatchObject({ reasonCode: "cancel_near_deadline", attentionRequiredAt: expect.any(Date) });
      // Cleared again: quiet until the activity itself is close, which is an alert of its own.
      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
      await tick(IN_50());
      expect(await row(id)).toMatchObject({ reasonCode: "cancel_near_deadline", attentionRequiredAt: null });
      const nearStart = new Date(Date.parse(STEPS.startUtc) - svc.CANCEL_DEADLINE_MARGIN_MS + 60_000);
      await tick(nearStart);
      expect(await row(id)).toMatchObject({ reasonCode: "cancel_near_start", attentionRequiredAt: expect.any(Date) });
      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
      await tick(nearStart);
      expect(await row(id)).toMatchObject({ reasonCode: "cancel_near_start", attentionRequiredAt: null });
    });
  });
});
