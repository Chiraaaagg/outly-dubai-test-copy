import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { assertDisposableDb, cleanupPeople, createCustomer, createStaff, dbEnabled, runId, syntheticPhone, type CustomerFixture, type StaffFixture } from "../helpers/fixtures";
import { cleanupBusinessRows, db, forbidNetwork, leadTag, makeOrder, publishedProduct } from "../security/_mercury-fixtures";
import { cleanupCustomerRows, guestSession, instantOrder, setupCustomerFixtures, type CustomerFixtures, type InstantOrder, type InstantOrderOptions } from "./customer-fixtures";
import { SYSTEM_ACTOR, type Actor } from "@/server/lib/actor";
import { uuidv7 } from "@/server/lib/ids";
import { ROLE_PERMISSIONS, type RoleCode } from "@/server/lib/permissions";

/**
 * Orders sold on the staff Desk (doc 31 §2.7, §2.8, §2.23) in the readers
 * that already existed: cancellation, analytics, phone linking and the
 * operations queues, on the disposable database.
 *
 * A Desk order here is the instant order fixture with the two marks that set
 * it apart (`rail = assisted`, item origin `staff_desk`), written after the
 * booking row: the insert trigger that ties a Desk booking to its
 * authorisation has its own suite. As in customer-cancellation.test.ts, the
 * test writes the supplier states the engine would reach. Synthetic amounts
 * and contacts only.
 */

const run = runId();
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let guestId: string;
let B: CustomerFixture;
let ops: StaffFixture;
let admin: StaffFixture;
let adminSecret: string;
let cancellation: typeof import("@/server/services/cancellation.service");
let queue: typeof import("@/server/services/ops-queue.service");
let analytics: typeof import("@/server/services/analytics.service").analyticsService;

const as = (staff: StaffFixture, role: RoleCode): Actor => ({ type: "admin", id: staff.id, roles: [role], permissions: new Set(ROLE_PERMISSIONS[role]) });

async function confirmed(label: string, over: Partial<InstantOrderOptions> = {}): Promise<InstantOrder> {
  return instantOrder(prisma, run, fx, { label, owner: { kind: "guest", guestSessionId: guestId }, sagaState: "fulfilled", capturedMinor: 45_000n, bookingState: "confirmed", issuesTicketsAtConfirm: "no", orderStatus: "confirmed", ...over });
}

async function desk(label: string, over: Partial<InstantOrderOptions> = {}): Promise<InstantOrder> {
  const o = await confirmed(label, over);
  await prisma.order.update({ where: { id: o.id }, data: { rail: "assisted" } });
  await prisma.orderItem.update({ where: { id: o.itemId }, data: { fulfilmentOrigin: "staff_desk" } });
  return o;
}

/** A Desk order on its booking file, as the Desk writes it. Answers the file's id too. */
async function deskOnFile(label: string, over: Partial<InstantOrderOptions> = {}): Promise<{ o: InstantOrder; fileId: string }> {
  const o = await desk(label, over);
  const fileId = await putOnLead(o, label);
  return { o, fileId };
}

async function putOnLead(o: InstantOrder, label: string): Promise<string> {
  const id = uuidv7();
  await prisma.inquiry.create({ data: { id, reference: `INQ-ZZ${id.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: `${leadTag(run)} ${label}`, leadPhone: syntheticPhone(run, 70), countryCode: "AE" } });
  await prisma.order.update({ where: { id: o.id }, data: { sourceInquiryId: id } });
  return id;
}

/** The history of a booking file. */
const history = (fileId: string) => prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId }, orderBy: { id: "asc" }, select: { action: true, actorType: true, actorId: true, after: true } });

const cancel = (o: InstantOrder, actor: Actor, kind: "cancel" | "exception" = "cancel") => cancellation.cancellationService.staffRequest(actor, { orderId: o.id, orderItemId: o.itemId, kind });
/** The client on their booking page. */
const byClient = (o: InstantOrder, kind: "cancel" | "exception", expectedPercent?: number) => cancellation.cancellationService.request({ orderId: o.id, orderItemId: o.itemId, kind, via: "guest", expectedPercent });
const requests = (o: InstantOrder) => prisma.cancellationRequest.findMany({ where: { orderItemId: o.itemId }, orderBy: { createdAt: "asc" } });

/** RFC 6238 code for `at`, as an authenticator app would show it (as in console-ops.test.ts). */
function totpAt(secretB32: string, at: Date): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secretB32.replace(/=+$/, "")) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 30_000)));
  const h = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

describe.skipIf(!dbEnabled)("Desk orders in the existing readers", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    prisma = await db();
    cancellation = await import("@/server/services/cancellation.service");
    queue = await import("@/server/services/ops-queue.service");
    analytics = (await import("@/server/services/analytics.service")).analyticsService;
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    guestId = (await guestSession(prisma, fx)).id;
    B = await createCustomer(run, syntheticPhone(run, 61));
    ops = await createStaff(run, "ops", ["ops"]);
    admin = await createStaff(run, "admin", ["admin"]);
    const { encryptSecret, generateTotpSecret } = await import("@/server/lib/crypto");
    adminSecret = generateTotpSecret();
    await prisma.adminUser.update({ where: { id: admin.id }, data: { totpSecretEncrypted: encryptSecret(adminSecret) } });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!prisma || !fx) return;
    await prisma.analyticsEvent.deleteMany({ where: { orderId: { in: fx.orders.map((o) => o.id) } } });
    const approvals = await prisma.privilegedApproval.findMany({ where: { requestedBy: admin.id }, select: { id: true } });
    await prisma.idempotencyKey.deleteMany({ where: { OR: [{ scope: "privileged_use", key: { in: approvals.map((a) => `privileged_use:${a.id}`) } }, { scope: "admin_totp", key: { startsWith: `totp:${admin.id}:` } }] } });
    await prisma.privilegedApproval.deleteMany({ where: { id: { in: approvals.map((a) => a.id) } } });
    await prisma.rateLimitBucket.deleteMany({ where: { key: `admin_totp:${admin.id}` } }).catch(() => {});
    await cleanupCustomerRows(prisma, fx);
    await cleanupBusinessRows(run);
    await cleanupPeople(run);
  });

  describe("cancellation", () => {
    it("staff cancel inside the policy: recorded as staff, audited, and the refund names them", async () => {
      const o = await desk("cancel");
      const actor = as(ops, "ops");
      const r = await cancel(o, actor);
      expect(r).toMatchObject({ ok: true, status: "cancelling", created: true, refundMinor: "45000", currency: "AED" });

      const [row] = await requests(o);
      expect(row).toMatchObject({ kind: "supported", status: "cancelling", requestedVia: "staff", supplierBookingId: o.bookingId, refundId: null });
      expect(row.eligibility).toMatchObject({ outcome: "eligible", requestedBy: ops.id });
      // Policy facts and who asked: no money, no supplier figure.
      expect(Object.keys(row.eligibility as object).sort()).toEqual(["bookingState", "evaluatedAt", "freeCancellationUntilUtc", "issuesTicketsAtConfirm", "nonRefundableAfterConfirm", "outcome", "requestedBy", "serviceStartUtc", "ticketsStored"]);
      expect(await prisma.supplierJob.findUnique({ where: { dedupeKey: `cancel:${o.bookingId}` } })).toMatchObject({ kind: "cancel", status: "queued" });
      const asked = await prisma.auditLog.findMany({ where: { action: "order.cancel_requested", entityId: row.id } });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ actorId: ops.id, entityType: "cancellation_request" });
      expect(asked[0].after).toEqual({ fields: ["status"], ids: { orderId: o.id, orderItemId: o.itemId, supplierBookingId: o.bookingId }, codes: { via: "staff", outcome: "eligible" } });

      // A second press answers with the same request.
      expect(await cancel(o, actor)).toMatchObject({ ok: true, requestId: row.id, created: false });
      expect(await requests(o)).toHaveLength(1);

      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
      await cancellation.createCancellationService().advanceOpen({ max: 50 });
      const pending = await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: row.id } });
      expect(pending.status).toBe("refund_pending");
      expect(await prisma.refund.findUniqueOrThrow({ where: { id: pending.refundId! } })).toMatchObject({ paymentId: o.paymentId, amountMinor: 45_000n, currency: "AED", requestedBy: ops.id, outlyFunded: false });
      const opened = await prisma.auditLog.findFirstOrThrow({ where: { action: "order.cancel_refund_opened", entityId: row.id } });
      expect(opened.after).toMatchObject({ ids: { orderId: o.id, refundId: pending.refundId, requestedBy: ops.id } });
    });

    it("the booking file says when a cancel that failed online went to our team", async () => {
      const { o, fileId } = await deskOnFile("handed");
      await cancel(o, as(ops, "ops"));
      const [row] = await requests(o);
      await prisma.supplierJob.updateMany({ where: { supplierBookingId: o.bookingId! }, data: { status: "succeeded" } });
      await cancellation.createCancellationService({ now: () => new Date(Date.now() + 60_000) }).advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: row.id } })) as never);
      expect((await history(fileId))[1]).toEqual({ action: "desk.cancel_handed_to_staff", actorType: "system", actorId: null, after: { orderId: o.id, orderItemId: o.itemId, requestId: row.id } });
    });

    it("the booking file's history has the request and the refund, with ids and codes only", async () => {
      const { o, fileId } = await deskOnFile("history");
      const actor = as(ops, "ops");
      await cancel(o, actor);
      await cancel(o, actor);
      const [{ id: requestId }] = await requests(o);
      const asked = { action: "desk.cancel_requested", actorType: "admin", actorId: ops.id, after: { orderId: o.id, orderItemId: o.itemId, requestId, via: "staff", outcome: "eligible" } };
      expect(await history(fileId)).toEqual([asked]);

      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
      await cancellation.createCancellationService().advanceOpen({ max: 50 });
      await cancellation.createCancellationService().advanceOpen({ max: 50 });
      const { refundId } = await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: requestId } });
      expect(refundId).not.toBeNull();
      expect(await history(fileId)).toEqual([asked, { action: "desk.refund_opened", actorType: "system", actorId: null, after: { orderId: o.id, orderItemId: o.itemId, requestId, refundId, requestedBy: ops.id } }]);
    });

    it("a question to a manager is on the file's history, from staff and from the client; a refusal is not", async () => {
      const late = await deskOnFile("history-late", { freeCancellationUntilUtc: "2020-01-01T00:00:00.000Z" });
      await cancel(late.o, as(ops, "ops"));
      expect(await history(late.fileId)).toEqual([]);
      await cancel(late.o, as(ops, "ops"), "exception");
      expect(await history(late.fileId)).toMatchObject([{ action: "desk.cancel_exception_requested", actorId: ops.id, after: { orderId: late.o.id, via: "staff", outcome: "past_deadline" } }]);

      const asked = await deskOnFile("history-client");
      expect(await cancellation.cancellationService.request({ orderId: asked.o.id, orderItemId: asked.o.itemId, kind: "exception", via: "guest" })).toMatchObject({ ok: true, created: true });
      expect(await history(asked.fileId)).toMatchObject([{ action: "desk.cancel_exception_requested", actorType: "customer", after: { orderId: asked.o.id, via: "guest" } }]);
    });

    it("a website cancellation writes nothing on a lead, and still opens its refund", async () => {
      const website = await confirmed("history-website");
      const leadId = await putOnLead(website, "history-website");
      expect(await cancellation.cancellationService.request({ orderId: website.id, orderItemId: website.itemId, kind: "cancel", via: "guest" })).toMatchObject({ ok: true, status: "cancelling" });
      await prisma.supplierBooking.update({ where: { id: website.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
      await cancellation.createCancellationService().advanceOpen({ max: 50 });
      expect((await requests(website))[0]).toMatchObject({ status: "refund_pending", refundId: expect.any(String) });
      expect(await history(leadId)).toEqual([]);
    });

    it("needs both permissions and a named staff member", async () => {
      const o = await desk("permissions");
      await expect(cancel(o, as(ops, "agent"))).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(cancel(o, { ...as(ops, "ops"), permissions: new Set(["orders.cancel"]) })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(cancel(o, SYSTEM_ACTOR)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await requests(o)).toHaveLength(0);
    });

    it("the client asked our team and staff cancel: the staff cancel handles the client's own request and takes its place", async () => {
      const o = await desk("client");
      expect(await byClient(o, "exception")).toMatchObject({ ok: true, status: "exception_open" });
      expect(await cancel(o, as(ops, "ops"))).toMatchObject({ ok: true, created: true, manual: false });
      expect((await requests(o)).map((r) => [r.kind, r.status, r.reasonCode]).sort()).toEqual([
        ["exception", "exception_closed", "handled_by_staff_cancel"],
        ["supported", "cancelling", null],
      ]);
    });

    it("the client cancels it online while it is free: the full refund, in nobody's name, and both steps on the booking file", async () => {
      const { o, fileId } = await deskOnFile("client-cancel");
      // The percent the client saw still counts.
      expect(await byClient(o, "cancel", 75)).toEqual({ ok: false, reason: "not_eligible", ineligible: "step_passed" });
      expect(await requests(o)).toHaveLength(0);

      const r = await byClient(o, "cancel", 100);
      expect(r).toMatchObject({ ok: true, status: "cancelling", created: true });
      const [row] = await requests(o);
      expect(row).toMatchObject({ kind: "supported", requestedVia: "guest", supplierBookingId: o.bookingId, reasonCode: null, attentionRequiredAt: null });
      expect(row!.eligibility).not.toHaveProperty("mode");
      expect(row!.eligibility).not.toHaveProperty("requestedBy");
      expect(await prisma.supplierJob.findUnique({ where: { dedupeKey: `cancel:${o.bookingId}` } })).toMatchObject({ kind: "cancel", status: "queued" });
      // A second press, by the client or by staff, answers with the same request.
      expect(await byClient(o, "cancel", 100)).toMatchObject({ ok: true, requestId: row!.id, created: false });
      expect(await cancel(o, as(ops, "ops"))).toMatchObject({ ok: true, requestId: row!.id, created: false });

      await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
      await cancellation.createCancellationService().advance((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: row!.id } })) as never);
      const pending = await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: row!.id } });
      expect(pending.status).toBe("refund_pending");
      expect(await prisma.refund.findUniqueOrThrow({ where: { id: pending.refundId! } })).toMatchObject({ paymentId: o.paymentId, amountMinor: 45_000n, currency: "AED", requestedBy: null });
      expect(await prisma.refund.count({ where: { orderItemId: o.itemId } })).toBe(1);
      const file = await history(fileId);
      expect(file).toMatchObject([
        { action: "desk.cancel_requested", actorType: "customer", after: { orderId: o.id, orderItemId: o.itemId, requestId: row!.id, via: "guest" } },
        { action: "desk.refund_opened", actorType: "system", after: { orderId: o.id, requestId: row!.id, refundId: pending.refundId } },
      ]);
      expect(file[1]!.after).not.toHaveProperty("requestedBy");
    });

    it("a client who asked our team cancels it themselves: their question ends with it, on a website booking too", async () => {
      for (const [label, o] of [["Desk", await desk("own-ask")], ["website", await confirmed("own-ask-website")]] as const) {
        const asked = await byClient(o, "exception");
        expect(asked, label).toMatchObject({ ok: true, status: "exception_open", created: true });
        const askId = (asked as { requestId: string }).requestId;
        // A refused press leaves the question open.
        expect(await byClient(o, "cancel", 75), label).toMatchObject({ ok: false, ineligible: "step_passed" });
        expect((await requests(o))[0], label).toMatchObject({ id: askId, status: "exception_open", closedAt: null });

        const r = await byClient(o, "cancel", 100);
        expect(r, label).toMatchObject({ ok: true, status: "cancelling", created: true });
        const { requestId } = r as { requestId: string };
        expect(await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: askId } }), label).toMatchObject({ status: "exception_closed", reasonCode: "handled_by_client_cancel", closedAt: expect.any(Date), attentionRequiredAt: null, refundId: null });
        const audit = await prisma.auditLog.findMany({ where: { action: "order.cancel_exception_handled", entityId: askId } });
        expect(audit, label).toHaveLength(1);
        expect(audit[0], label).toMatchObject({ actorType: "customer", after: { ids: { handledByRequestId: requestId }, codes: { reasonCode: "handled_by_client_cancel" } } });
        expect(await requests(o), label).toHaveLength(2);
      }
    });

    it("a cancel that cannot take the place of an open question is refused with the reason, and the question stays: another booking, asked by staff, or past the free time", async () => {
      const other = await desk("ask-other-booking");
      await byClient(other, "exception");
      await prisma.cancellationRequest.updateMany({ where: { orderItemId: other.itemId }, data: { supplierBookingId: null } });
      const staffs = await desk("ask-by-staff");
      await cancel(staffs, as(ops, "ops"), "exception");
      const late = await desk("ask-late", { freeCancellationUntilUtc: "2020-01-01T00:00:00.000Z" });
      await byClient(late, "exception");
      const paid = await desk("ask-frozen", { capturedMinor: 0n });
      await byClient(paid, "exception");
      for (const [o, ineligible] of [[other, "not_supported"], [staffs, "not_supported"], [late, "past_deadline"], [paid, "payment_not_refundable"]] as const) {
        const [open] = await requests(o);
        expect(await byClient(o, "cancel", 100), o.reference).toEqual({ ok: false, reason: "not_eligible", ineligible });
        // Another question is still answered with the open one.
        expect(await byClient(o, "exception"), o.reference).toEqual({ ok: true, status: "exception_open", requestId: open!.id, created: false });
        expect(await requests(o), o.reference).toMatchObject([{ id: open!.id, status: "exception_open", closedAt: null }]);
        expect(await prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId! } }), o.reference).toBe(0);
      }
    });

    it("asked in time and pressed after the free time: refused, and staff are still offered what the question fixed", async () => {
      const until = "2030-01-11T06:00:00.000Z";
      const now = () => new Date("2030-01-11T06:00:01.000Z");
      const o = await desk("pressed-late", { freeCancellationUntilUtc: until });
      await byClient(o, "exception");
      const pressed = await cancellation.createCancellationService({ now }).request({ orderId: o.id, orderItemId: o.itemId, kind: "cancel", via: "guest", expectedPercent: 100 });
      expect(pressed).toEqual({ ok: false, reason: "not_eligible", ineligible: "past_deadline" });
      expect(await requests(o)).toMatchObject([{ kind: "exception", status: "exception_open", closedAt: null }]);
      expect((await queue.opsQueueService.orderDetail(as(ops, "ops"), o.reference, { now: now() }))!.items[0]!.staffCancellation).toMatchObject({ allowed: true, percent: 100, byHand: true, fixedByClient: true });
    });

    it("two tabs, one cancels and one asks our team: the cancel is made or says that nothing changed, never answered with the question", async () => {
      for (let i = 0; i < 5; i++) {
        const o = i % 2 ? await confirmed(`tabs-${i}`) : await desk(`tabs-${i}`);
        const [pressed, asked] = await Promise.all([byClient(o, "cancel", 100).catch((e: unknown) => e), byClient(o, "exception")]);
        const made = (await requests(o)).filter((r) => r.kind === "supported");
        if (made.length) expect(pressed, `${i}`).toMatchObject({ ok: true, requestId: made[0]!.id, created: true });
        else expect(pressed, `${i}`).toMatchObject({ code: "CONFLICT" });
        expect(asked, `${i}`).toMatchObject({ ok: true });
        expect(await byClient(o, "cancel", 100), `${i}`).toMatchObject({ ok: true, created: made.length === 0 });
        expect((await requests(o)).filter((r) => r.closedAt === null), `${i}`).toMatchObject([{ kind: "supported" }]);
      }
    });

    it("TravelDesk refuses the cancel: the booking file says so once, for the client's cancel and for staff's", async () => {
      for (const by of ["client", "staff"] as const) {
        const { o, fileId } = await deskOnFile(`api-refused-${by}`);
        await (by === "client" ? byClient(o, "cancel", 100) : cancel(o, as(ops, "ops")));
        const [row] = await requests(o);
        await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { state: "cancel_refused", closedAt: new Date() } });
        for (let i = 0; i < 2; i++) await cancellation.createCancellationService().advance(row as never);
        expect(await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: row!.id } }), by).toMatchObject({ status: "refused", reasonCode: "cancel_refused", closedAt: expect.any(Date), refundId: null });
        const file = await history(fileId);
        expect(file.map((h) => h.action), by).toEqual(["desk.cancel_requested", "desk.supplier_refused_cancel"]);
        expect(file[1], by).toEqual({ action: "desk.supplier_refused_cancel", actorType: "system", actorId: null, after: { orderId: o.id, orderItemId: o.itemId, requestId: row!.id } });
      }
    });

    it("the client and staff press at the same moment: one cancellation, and the question is closed once", async () => {
      for (let i = 0; i < 6; i++) {
        const o = await desk(`both-${i}`);
        // With and without an open question.
        const asked = i % 2 === 0;
        if (asked) await byClient(o, "exception");
        const both = await Promise.all([byClient(o, "cancel", 100), cancel(o, as(ops, "ops"))]);
        const all = await requests(o);
        const made = all.filter((r) => r.kind === "supported");
        expect(made, `${i}`).toHaveLength(1);
        for (const r of both) expect(r, `${i}`).toMatchObject({ ok: true, requestId: made[0]!.id });
        expect(both.filter((r) => r.ok && r.created), `${i}`).toHaveLength(1);
        expect(all.filter((r) => r.kind === "exception").map((r) => [r.status, r.reasonCode]), `${i}`).toEqual(
          asked ? [["exception_closed", made[0]!.requestedVia === "staff" ? "handled_by_staff_cancel" : "handled_by_client_cancel"]] : [],
        );
        expect(await prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId!, kind: "cancel" } }), `${i}`).toBe(1);
      }
    });

    it("our team closes the question while the client cancels: never a closed question with nothing said, and a second press works", async () => {
      for (let i = 0; i < 5; i++) {
        const o = await desk(`declined-${i}`);
        const askId = ((await byClient(o, "exception")) as { requestId: string }).requestId;
        const [pressed, declined] = await Promise.all([
          byClient(o, "cancel", 100).catch((e: unknown) => e),
          prisma.cancellationRequest.updateMany({ where: { id: askId, closedAt: null }, data: { status: "exception_closed", reasonCode: "declined", closedAt: new Date() } }),
        ]);
        const made = () => prisma.cancellationRequest.count({ where: { orderItemId: o.itemId, kind: "supported" } });
        const before = await made();
        if (before === 0) expect(pressed, `${i}`).toMatchObject({ code: "CONFLICT" });
        else expect(pressed, `${i}`).toMatchObject({ ok: true, created: true });
        const { reasonCode } = await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: askId } });
        expect(reasonCode, `${i}`).toBe(declined.count ? "declined" : "handled_by_client_cancel");
        expect(await byClient(o, "cancel", 100), `${i}`).toMatchObject({ ok: true, created: before === 0 });
        expect(await made(), `${i}`).toBe(1);
      }
    });

    it("the client's own cancel is refused where a website one is: tickets, money not captured, a dispute, after the free time", async () => {
      const cases: Array<[string, Partial<InstantOrderOptions>, string]> = [
        ["tickets-yes", { issuesTicketsAtConfirm: "yes" }, "tickets_issued"],
        ["tickets-unknown", { issuesTicketsAtConfirm: null }, "tickets_issued"],
        ["uncaptured", { capturedMinor: 0n }, "payment_not_refundable"],
        ["disputed", {}, "payment_not_refundable"],
        ["over", { freeCancellationUntilUtc: "2020-01-01T00:00:00.000Z" }, "past_deadline"],
        ["fixed-price", { nonRefundableAfterConfirm: true }, "non_refundable"],
      ];
      for (const [label, over, ineligible] of cases) {
        const o = await desk(`refused-${label}`, over);
        if (label === "disputed") {
          await prisma.paymentEvent.create({
            data: { id: uuidv7(), provider: "fake_aed_card", providerEventId: `zz-${run}-${randomBytes(4).toString("hex")}`, state: "processed", processedAt: new Date(), type: "dispute.created", providerPaymentId: o.gatewayPaymentId, payloadDigest: "a".repeat(64) },
          });
        }
        expect(await byClient(o, "cancel", 100), label).toEqual({ ok: false, reason: "not_eligible", ineligible });
        expect(await requests(o), label).toHaveLength(0);
        expect(await prisma.supplierJob.count({ where: { supplierBookingId: o.bookingId! } }), label).toBe(0);
      }
    });

    it("the client's page keeps the cancel button while their question is open, and says that we have it", async () => {
      const { loadStatusSnapshot, projectCustomerStatus } = await import("@/server/services/order-status.service");
      const shown = async (o: InstantOrder) => projectCustomerStatus((await loadStatusSnapshot({ orderId: o.id, canDownload: true }))!, new Date()).items[0]!;
      const o = await desk("page");
      expect((await shown(o)).cancellation).not.toHaveProperty("askedAt");
      for (const reasonCode of ["declined", "handled_offline"]) {
        await byClient(o, "exception");
        await prisma.cancellationRequest.updateMany({ where: { orderItemId: o.itemId, closedAt: null }, data: { status: "exception_closed", reasonCode, closedAt: new Date(), attentionRequiredAt: null } });
        const { cancellation: offered } = await shown(o);
        expect(offered, reasonCode).toMatchObject({ kind: "eligible" });
        expect(offered, reasonCode).not.toHaveProperty("askedAt");
      }
      await byClient(o, "exception");
      const ask = (await requests(o)).find((r) => r.closedAt === null);
      expect((await shown(o)).cancellation).toEqual({ kind: "eligible", refundMinor: "45000", currency: "AED", untilUtc: "2030-01-14T06:00:00.000Z", askedAt: ask!.createdAt.toISOString() });
      await byClient(o, "cancel", 100);
      expect((await shown(o)).cancellation).toMatchObject({ kind: "requested", requestKind: "supported", status: "cancelling" });
    });

    it("refused outside the policy and for tickets, with nothing written; a manager can be asked", async () => {
      const outside = "Outside free cancellation. Send to a manager.";
      const late = await desk("late", { freeCancellationUntilUtc: "2020-01-01T00:00:00.000Z" });
      expect(await cancel(late, as(ops, "ops"))).toEqual({ ok: false, reason: "refused", refusal: "past_deadline", message: outside });
      const fixed = await desk("fixed", { nonRefundableAfterConfirm: true });
      expect(await cancel(fixed, as(ops, "ops"))).toMatchObject({ ok: false, message: outside });
      const tickets = await desk("tickets", { issuesTicketsAtConfirm: "yes" });
      expect(await cancel(tickets, as(ops, "ops"))).toMatchObject({ ok: false, message: "Tickets cannot be cancelled." });
      for (const o of [late, fixed, tickets]) expect(await requests(o)).toHaveLength(0);

      expect(await cancel(late, as(ops, "ops"), "exception")).toMatchObject({ ok: true, status: "exception_open", created: true });
      expect((await requests(late))[0]).toMatchObject({ kind: "exception", requestedVia: "staff", reasonCode: "past_deadline" });
      expect(await prisma.auditLog.count({ where: { action: "order.cancel_exception_requested", entityId: (await requests(late))[0].id } })).toBe(1);
    });

    it("a website order is not a Desk booking, and an item of another order is not found", async () => {
      const website = await confirmed("website");
      expect(await cancel(website, as(ops, "ops"))).toMatchObject({ ok: false, reason: "refused", refusal: "not_desk_booking" });
      const o = await desk("mismatch");
      expect(await cancellation.cancellationService.staffRequest(as(ops, "ops"), { orderId: website.id, orderItemId: o.itemId, kind: "cancel" })).toEqual({ ok: false, reason: "not_found" });
    });
  });

  describe("analytics", () => {
    it("records a paid Desk sale once under its own name, in no website count and never forwarded; a website sale as before", async () => {
      const { forwarders } = await import("@/server/analytics/forwarders");
      const { analyticsRepo } = await import("@/server/repositories/analytics.repo");
      const forward = vi.spyOn(forwarders, "forward");
      const range = { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) };
      const websiteCounts = async () => ({ reconciliation: await analyticsRepo.reconciliation(range), daily: await analyticsRepo.daily(range), funnel: await analyticsRepo.funnel(range) });
      const o = await desk("analytics");
      const before = await websiteCounts();
      expect(await analytics.emitVerified({ name: "payment_captured", orderId: o.id })).toBe("skipped");
      expect(await analytics.emitVerified({ name: "supplier_confirmed", orderId: o.id, orderItemId: o.itemId })).toBe("skipped");
      expect(await analytics.emitBookingConfirmed(o.id)).toBe("failed");
      await prisma.order.update({ where: { id: o.id }, data: { status: "partially_confirmed" } });
      expect(await analytics.emitIfPartiallyFulfilled(o.id)).toBe("skipped");
      // The same capture seen again, by a repeated webhook or a job run.
      expect(await analytics.emitVerified({ name: "payment_captured", orderId: o.id })).toBe("skipped");
      expect(await analytics.emitDeskSalePaid(o.id)).toBe("duplicate");
      const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
      const rows = await prisma.analyticsEvent.findMany({ where: { orderId: o.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        name: "desk_sale_paid",
        eventId: `desk_sale_paid:${o.id}`,
        source: "server",
        rail: "assisted",
        currency: order.currency,
        valueMinor: order.currency === "INR" ? order.totalInr : order.totalAed,
        props: { sale_channel: "staff_desk", way_to_pay: "qr" },
        inquiryId: null,
        sessionId: null,
        anonId: null,
      });
      expect(await websiteCounts()).toEqual(before);
      expect(forward).not.toHaveBeenCalled();
      forward.mockRestore();

      const website = await confirmed("analytics-website");
      expect(await analytics.emitVerified({ name: "payment_captured", orderId: website.id })).toBe("recorded");
      expect(await analytics.emitDeskSalePaid(website.id)).toBe("failed");
      expect(await prisma.analyticsEvent.count({ where: { orderId: website.id, name: "desk_sale_paid" } })).toBe(0);
    });
  });

  describe("phone linking", () => {
    it("the phone staff typed never links a Desk order to an account; a verified one does", async () => {
      const typed = await desk("typed-phone");
      await prisma.order.update({ where: { id: typed.id }, data: { leadPhone: B.phoneE164 } });
      const verified = await desk("verified-phone", { verified: { channel: "phone", contact: B.phoneE164 } });
      const lead = await makeOrder(run, { leadPhone: B.phoneE164, label: "converted-lead" });

      const { customerRepo } = await import("@/server/repositories/customer.repo");
      expect((await customerRepo.listOrders(B.id, B.phoneE164)).map((x) => x.id).sort()).toEqual([verified.id, lead.id].sort());
      await customerRepo.linkByPhone(B.id, B.phoneE164);
      const owner = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id }, select: { customerId: true } })).customerId;
      expect(await owner(typed.id)).toBeNull();
      expect(await owner(verified.id)).toBe(B.id);
      expect(await owner(lead.id)).toBe(B.id);
    });
  });

  describe("operations queues", () => {
    // Early dates: queues are oldest first, so these rows sit on the first page whatever another suite left behind.
    const early = (minute: number) => new Date(Date.UTC(2001, 0, 2, 0, minute));

    it("a stopped Desk payment is in the attention queue and is cleared the existing way, with its code", async () => {
      const o = await desk("stopped", { sagaState: "attention", bookingState: null, orderStatus: "paid" });
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { attentionRequiredAt: early(0) } });
      const website = await confirmed("stopped-website", { sagaState: "attention", bookingState: null, orderStatus: "paid" });
      await prisma.paymentSaga.update({ where: { id: website.sagaId }, data: { attentionRequiredAt: early(1) } });

      const page = await queue.opsQueueService.list(as(admin, "admin"), "attention", { page: 1, pageSize: 25 });
      expect(page.rows.find((r) => r.id === o.sagaId)).toMatchObject({ source: "payment_saga", state: "attention", stateLabel: "Payment needs attention", orderReference: o.reference, desk: true });
      expect(page.rows.find((r) => r.id === website.sagaId)).toMatchObject({ desk: false });

      const input = { action: "clear_attention", target: "payment_saga", targetId: o.sagaId, reasonCode: "verified_with_provider", evidence: `CALL-${run}` };
      const at = new Date();
      const code = totpAt(adminSecret, at);
      const wrong = code === "000000" ? "111111" : "000000";
      expect(await queue.opsQueueService.requestResolution(as(admin, "admin"), input, { environment: "test", totpCode: wrong, now: at })).toEqual({ status: "refused", reason: "step_up_required" });
      expect((await prisma.paymentSaga.findUniqueOrThrow({ where: { id: o.sagaId } })).attentionRequiredAt).not.toBeNull();
      expect(await queue.opsQueueService.requestResolution(as(admin, "admin"), input, { environment: "test", totpCode: code, now: at })).toMatchObject({ status: "applied" });
      expect(await prisma.paymentSaga.findUniqueOrThrow({ where: { id: o.sagaId } })).toMatchObject({ state: "attention", attentionRequiredAt: null });
    });

    it("a paid Desk order that is not confirmed is queued like a website one", async () => {
      const o = await desk("paid-waiting", { sagaState: "captured", bookingState: null, orderStatus: "paid" });
      await prisma.paymentSaga.update({ where: { id: o.sagaId }, data: { createdAt: early(2) } });
      const page = await queue.opsQueueService.list(as(ops, "ops"), "paid_unconfirmed", { page: 1, pageSize: 25 });
      expect(page.rows.find((r) => r.id === o.sagaId)).toMatchObject({ desk: true, stateLabel: "Paid, booking not started" });
    });

    it("the order detail says it is a Desk sale and what staff may do, only to staff who may do it", async () => {
      const o = await desk("detail");
      const shown = (await queue.opsQueueService.orderDetail(as(ops, "ops"), o.reference))!;
      expect(shown.order.desk).toEqual({ fileId: null });
      expect(shown.items[0]).toMatchObject({ originLabel: "Sold on the Desk", staffCancellation: { allowed: true, refundMinor: "45000", currency: "AED", untilUtc: "2030-01-14T06:00:00.000Z" } });
      const readonly = (await queue.opsQueueService.orderDetail(as(ops, "readonly"), o.reference))!;
      expect(readonly.items[0].staffCancellation).toBeNull();

      const late = await desk("detail-late", { freeCancellationUntilUtc: "2020-01-01T00:00:00.000Z" });
      expect((await queue.opsQueueService.orderDetail(as(ops, "ops"), late.reference))!.items[0].staffCancellation).toEqual({ allowed: false, message: "Outside free cancellation. Send to a manager.", canAskManager: true });

      const website = await confirmed("detail-website");
      const plain = (await queue.opsQueueService.orderDetail(as(ops, "ops"), website.reference))!;
      expect(plain.order.desk).toBeNull();
      expect(plain.items[0]).toMatchObject({ originLabel: "Sold on the website", staffCancellation: null });
    });
  });
});
