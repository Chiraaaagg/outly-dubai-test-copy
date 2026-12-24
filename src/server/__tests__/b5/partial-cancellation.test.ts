import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { apiRequest, assertDisposableDb, cleanupPeople, createCustomer, createStaff, dbEnabled, params, runId, syntheticPhone, type CustomerFixture, type StaffFixture } from "../helpers/fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "../security/_mercury-fixtures";
import { cleanupCustomerRows, forbiddenKeys, instantOrder, setupCustomerFixtures, type CustomerFixtures, type InstantOrder, type InstantOrderOptions } from "./customer-fixtures";
import { SYSTEM_ACTOR, type Actor } from "@/server/lib/actor";
import { resetEnvCache } from "@/server/lib/env";
import { ROLE_PERMISSIONS, type RoleCode } from "@/server/lib/permissions";
import type { HandCancelDeps } from "@/server/services/supplier-booking.service";
import type { ReadOutcome, SupplierSnapshot } from "@/server/suppliers/booking-port";
import { readLimits } from "@/server/suppliers/read-budget";

/**
 * Partial refund steps (doc 32) on the disposable database: a cancellation
 * inside a 75% or 50% step is made by hand by TravelDesk operations, never
 * through the API, and pays back the percent that was open when it was asked,
 * only after TravelDesk shows the booking cancelled.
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

const as = (role: RoleCode): Actor => ({ type: "admin", id: ops.id, roles: [role], permissions: new Set(ROLE_PERMISSIONS[role]) });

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
  return o;
}

async function desk(label: string): Promise<InstantOrder> {
  const o = await stepped(label);
  await prisma.order.update({ where: { id: o.id }, data: { rail: "assisted" } });
  await prisma.orderItem.update({ where: { id: o.itemId }, data: { fulfilmentOrigin: "staff_desk" } });
  return o;
}

const cancel = (o: InstantOrder, expectedPercent?: number, overrides: Overrides = {}) =>
  svc.createCancellationService(overrides).request({ orderId: o.id, orderItemId: o.itemId, kind: "cancel", via: "customer", expectedPercent });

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

const check = (o: InstantOrder, id: string, overrides: Overrides, actor: Actor = as("ops")) => svc.createCancellationService(overrides).checkManual(actor, { orderId: o.id, requestId: id });
const refuse = (o: InstantOrder, id: string, actor: Actor = as("ops")) => svc.createCancellationService().refuseManual(actor, { orderId: o.id, requestId: id });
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
    await prisma.setting.deleteMany({ where: { key: { startsWith: `supplier_budget.${CODE}.` } } });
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
      expect((await view()).cancellation).toMatchObject({ kind: "requested", status: "requested", partial: { percent: 75, refundMinor: "33750", currency: "AED" } });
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
        // Not left for the worker runs below.
        await prisma.supplierJob.deleteMany({ where: { supplierBookingId: o.bookingId! } });
      }
    });

    it("the Desk: staff with both permissions, audited on the request and the file; the client asks our team", async () => {
      const o = await desk("desk");
      const s = svc.createCancellationService();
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
      expect(after.items[0]).toMatchObject({ staffCancellation: null, manualCancellation: { requestId: id, percent: 75, refundMinor: "33750", currency: "AED", stepUntilUtc: UNTIL_75, supplierCancelled: false } });
      expect(JSON.stringify(after.cancellations)).not.toContain("eligibility");
    });
  });

  describe("no API cancel, by any path", () => {
    const engineDeps = (adapter: HandCancelDeps["adapter"], mutations: boolean | "paid_only") => ({ adapter, environment: "test" as const, supplierCode: CODE, mutations, holder: `zz-${run}`, mutationTimeoutMs: 1_000, now: () => new Date() });

    it("not on the request, the progress step, the engine's own entry, the scheduled run or a manual run", async () => {
      const { o, id } = await asked("no-api");
      const jobs = () => prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId!, kind: "cancel" } });
      await svc.createCancellationService().advanceOpen({ max: 500 });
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
    it("cancelled there: the booking is marked cancelled, the request stays open, and exactly the locked percent is refunded even after the step ended", async () => {
      const { o, id } = await asked("cancelled");
      const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
      expect(await check(o, id, td.overrides)).toEqual({ ok: true, outcome: "cancelled", refundMinor: "33750", currency: "AED" });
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

      // By now the 50% step is open; the promise was 75%.
      await svc.createCancellationService({ now: IN_50 }).advanceOpen({ max: 500 });
      expect((await row(id)).status).toBe("refund_pending");
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75, currency: "AED", reason: "customer_cancellation" }]);

      await svc
        .createCancellationService({
          driveRefund: async (refundId) => {
            await prisma.refund.update({ where: { id: refundId }, data: { status: "succeeded" } });
            return "succeeded";
          },
        })
        .advanceOpen({ max: 500 });
      expect(await row(id)).toMatchObject({ status: "refunded" });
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
      // The client still gets the locked percent, whatever TravelDesk gave back.
      await svc.createCancellationService().advanceOpen({ max: 500 });
      expect(await refunds(whole.o)).toMatchObject([{ amountMinor: P75 }]);
    });

    it("any other answer changes nothing", async () => {
      const { o, id } = await asked("unchanged");
      const before = await row(id);
      const s = await snapshot(o);
      const answers: Array<[string, ReadOutcome | (() => Promise<ReadOutcome>)]> = [
        ["not_cancelled", { kind: "found", snapshot: { ...s, status: "CONFIRMED", rawStatus: 2 } }],
        ["not_cancelled", { kind: "found", snapshot: { ...s, status: "EXPIRED", rawStatus: 8 } }],
        ["unknown", { kind: "found", snapshot: { ...s, status: "UNKNOWN", rawStatus: 99 } }],
        ["unknown", { kind: "not_found" }],
        ["unknown", { kind: "failed", reason: "timeout" }],
        ["unknown", async () => Promise.reject(new Error("network"))],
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

  describe("TravelDesk refused", () => {
    it("ends the request, leaves the booking and the money, and a second press changes nothing", async () => {
      const { o, id } = await asked("refused");
      expect(await refuse(o, id)).toEqual({ ok: true, created: true });
      const first = await row(id);
      expect(first).toMatchObject({ status: "refused", reasonCode: "supplier_refused_manual", attentionRequiredAt: null, closedAt: expect.any(Date) });
      expect(await refuse(o, id)).toEqual({ ok: true, created: false });
      expect(await row(id)).toEqual(first);
      expect(await audits(id, "order.cancel_supplier_refused")).toBe(1);
      await svc.createCancellationService().advanceOpen({ max: 500 });
      expect((await booking(o)).state).toBe("confirmed");
      expect(await refunds(o)).toEqual([]);
    });

    it("not once the booking is cancelled: the refund goes ahead", async () => {
      const { o, id } = await asked("refused-late");
      await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
      expect(await refuse(o, id)).toEqual({ ok: false, reason: "already_cancelled" });
      await svc.createCancellationService().advanceOpen({ max: 500 });
      expect(await refuse(o, id)).toEqual({ ok: false, reason: "already_cancelled" });
      expect(await refunds(o)).toMatchObject([{ amountMinor: P75 }]);
    });

    it("a refusal saved while the check is reading wins: the booking is not marked cancelled", async () => {
      const { o, id } = await asked("race-read");
      const s = await snapshot(o);
      const td = travelDesk(async () => {
        expect(await refuse(o, id)).toEqual({ ok: true, created: true });
        return { kind: "found", snapshot: s };
      });
      expect(await check(o, id, td.overrides)).toMatchObject({ outcome: "not_open" });
      expect((await booking(o)).state).toBe("confirmed");
    });

    it("pressed at the same time, exactly one of the two wins", async () => {
      for (let i = 0; i < 5; i++) {
        const { o, id } = await asked(`race-${i}`);
        const td = travelDesk({ kind: "found", snapshot: await snapshot(o) });
        const [checked, refused] = await Promise.all([check(o, id, td.overrides), refuse(o, id)]);
        const cancelled = checked.ok && checked.outcome === "cancelled";
        expect(cancelled).toBe(!refused.ok);
        expect((await booking(o)).state).toBe(cancelled ? "cancelled" : "confirmed");
        expect((await row(id)).status).toBe(cancelled ? "requested" : "refused");
      }
    });
  });

  describe("the refund and the alerts", () => {
    it("a lock that cannot be read refunds nothing and tells staff", async () => {
      for (const [i, eligibility] of [{ mode: "manual" }, { mode: "manual", lockedPercent: "75" }, { mode: "manual", lockedPercent: 100 }, { lockedPercent: 75 }].entries()) {
        const { o, id } = await asked(`bad-lock-${i}`);
        await prisma.cancellationRequest.update({ where: { id }, data: { eligibility } });
        await check(o, id, travelDesk({ kind: "found", snapshot: await snapshot(o) }).overrides);
        expect((await booking(o)).state).toBe("cancelled");
        await svc.createCancellationService().advanceOpen({ max: 500 });
        expect(await row(id)).toMatchObject({ status: "refund_failed", reasonCode: "refund_lock_unreadable", refundId: null, attentionRequiredAt: expect.any(Date) });
        expect(await refunds(o)).toEqual([]);
        expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
      }
    });

    it("close_refund_failed asks the provider for the locked amount, not the whole item", async () => {
      const { o, id } = await asked("settled");
      await prisma.cancellationRequest.update({ where: { id }, data: { status: "refund_failed", reasonCode: "refund_refund_cap" } });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
      await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: P75 - 1n } });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(false);
      await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: P75 } });
      expect(await svc.refundSettledElsewhere(prisma, id)).toBe(true);
    });

    it("keeps its own reason, is never called stuck, and a cleared flag comes back near the step's end", async () => {
      const { id } = await asked("alerts");
      const tick = (at: Date) => svc.createCancellationService({ now: () => at }).advanceOpen({ max: 500 });
      const late = new Date((await row(id)).createdAt.getTime() + svc.CANCEL_STUCK_AFTER_MS + 60_000);
      await tick(late);
      expect(await row(id)).toMatchObject({ status: "requested", reasonCode: "manual_supplier_cancel", attentionRequiredAt: expect.any(Date) });
      // Staff clear it: not raised again as stuck or as a missing job.
      await prisma.cancellationRequest.update({ where: { id }, data: { attentionRequiredAt: null } });
      await tick(late);
      expect(await row(id)).toMatchObject({ reasonCode: "manual_supplier_cancel", attentionRequiredAt: null });
      await tick(new Date(Date.parse(UNTIL_75) - svc.CANCEL_DEADLINE_MARGIN_MS + 60_000));
      expect(await row(id)).toMatchObject({ reasonCode: "cancel_near_deadline", attentionRequiredAt: expect.any(Date) });
    });
  });
});
