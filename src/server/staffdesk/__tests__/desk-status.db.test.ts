import type { Prisma as Db } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, syntheticPhone, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { setupCustomerFixtures, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "@/server/lib/env";
import { uuidv7 } from "@/server/lib/ids";
import type { Permission } from "@/server/lib/permissions";
import { STAFF_DESK_LIMITS_KEY, type DeskActor } from "../contracts";
import { cleanupDeskSales, deskActor, deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";
import { switchLinks, testLimits } from "./_pay-link-fixtures";

/**
 * The Desk's read side on the disposable database (doc 31 §2.14, §2.18 rows
 * "Three states" and "Pending never booked"): states read from stored rows,
 * each person's own files only, no personal data in the poll, no cost without
 * the permission, a fixed number of queries, and the two timed alerts.
 * Synthetic people and amounts.
 */

const run = runId();
const saved = { ...process.env };
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let desk: typeof import("../desk-status.service").deskStatusService;
let agent: StaffFixture;
let colleague: StaffFixture;
let manager: StaffFixture;
const sales: DeskSale[] = [];
let n = 0;

async function sale(label: string, over: Partial<DeskSaleOptions> = {}): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n: 40 + n++, createdBy: agent.id, ...over });
  sales.push(s);
  return s;
}
const me = () => deskActor(agent, "desk_agent");
const other = () => deskActor(colleague, "desk_agent");
const boss = () => deskActor(manager, "desk_approver");
const plus = (actor: DeskActor, ...more: Permission[]): DeskActor => ({ ...actor, permissions: new Set([...actor.permissions, ...more]) });
const setSaga = (s: DeskSale, state: string) => prisma.paymentSaga.update({ where: { id: s.sagaId }, data: { state } });

let limitsBefore: Db.JsonValue | undefined;
/** Null takes the limits away. */
async function setLimits(pilotStaffIds: string[] | null): Promise<void> {
  if (!pilotStaffIds) return void (await prisma.setting.deleteMany({ where: { key: STAFF_DESK_LIMITS_KEY } }));
  const value = testLimits({ pilotStaffIds }) as unknown as Db.InputJsonValue;
  await prisma.setting.upsert({ where: { key: STAFF_DESK_LIMITS_KEY }, create: { key: STAFF_DESK_LIMITS_KEY, value }, update: { value } });
}

describe.skipIf(!dbEnabled)("Desk status", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    process.env.OPS_ALERT_EMAIL = "ops@outlyy.test";
    resetEnvCache();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    desk = (await import("../desk-status.service")).deskStatusService;
    agent = await createStaff(run, "agent", ["desk_agent"]);
    colleague = await createStaff(run, "colleague", ["desk_agent"]);
    manager = await createStaff(run, "manager", ["desk_approver"]);
    limitsBefore = (await prisma.setting.findUnique({ where: { key: STAFF_DESK_LIMITS_KEY } }))?.value;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (prisma) {
      await setLimits(null);
      if (limitsBefore !== undefined) await prisma.setting.create({ data: { key: STAFF_DESK_LIMITS_KEY, value: limitsBefore as Db.InputJsonValue } });
      await prisma.opsAlert.deleteMany({ where: { entityId: { in: sales.map((s) => s.sagaId) } } });
      await cleanupDeskSales(prisma, fx, sales);
      await cleanupBusinessRows(run);
      await cleanupPeople(run);
    }
    process.env = saved;
    resetEnvCache();
  });

  it("three states: an approved card is not paid, a charge is not a booking, a confirmed item is", async () => {
    const s = await sale("states", { ticket: false, bookingState: "awaiting_payment", orderStatus: "pending_payment", capturedMinor: 0n });
    await prisma.payment.update({ where: { id: s.paymentId }, data: { authorizedAt: new Date(), capturedAt: null } });
    await setSaga(s, "reserved");
    expect((await desk.status(me(), s.fileId)).phase).toBe("authorized");
    expect((await desk.view(me(), s.fileId)).steps).toEqual({ paidAt: null, confirmedAt: null, ticketReadyAt: null });

    await prisma.payment.update({ where: { id: s.paymentId }, data: { capturedMinor: 45_000n, capturedAt: new Date() } });
    await prisma.order.update({ where: { id: s.id }, data: { status: "paid" } });
    await setSaga(s, "confirm_pending");
    const captured = await desk.status(me(), s.fileId);
    expect(captured).toMatchObject({ phase: "captured", waiting: true });

    await prisma.supplierBooking.update({ where: { id: s.bookingId! }, data: { state: "confirmed", confirmedAt: new Date() } });
    await prisma.order.update({ where: { id: s.id }, data: { status: "confirmed" } });
    await setSaga(s, "fulfilled");
    const confirmed = await desk.status(me(), s.fileId);
    expect(confirmed.phase).toBe("confirmed");
    expect(confirmed.token).not.toBe(captured.token);
    // Nothing changed: the screen has nothing to fetch.
    expect((await desk.status(me(), s.fileId)).token).toBe(confirmed.token);
  });

  it("an open change request leads the file in the list and stays on it after a cancellation, until it is closed", async () => {
    const { changeRequestService } = await import("../change-request.service");
    const s = await sale("change-open", { ticket: false, bookingState: "confirmed", orderStatus: "confirmed" });
    await setSaga(s, "fulfilled");
    const inList = async () => (await desk.list(boss())).find((r) => r.id === s.fileId)?.label.text;
    const before = await desk.view(me(), s.fileId);
    expect(before.change).toMatchObject({ open: null, last: null, canAsk: true });
    const asked = await changeRequestService.open(me(), { orderItemId: s.itemId, kind: "guests", details: "One guest more, please" });
    try {
      const told = await desk.view(me(), s.fileId);
      expect(told.change).toMatchObject({ open: { id: asked.id, mine: true } });
      // An open screen asks for the status only, and has to hear of the request there.
      expect(told.status.token).not.toBe(before.status.token);
      expect((await desk.status(me(), s.fileId)).token).toBe(told.status.token);
      expect(await inList()).toBe("Change asked");

      await prisma.supplierBooking.update({ where: { id: s.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
      await setSaga(s, "refunded");
      const after = await desk.view(boss(), s.fileId);
      expect(after.status.phase).toBe("not_booked_refunded");
      // It was sold on this file, and the server refuses every change to it: no button may offer one.
      expect(after.can).toMatchObject({ edit: false, moveToManual: false });
      expect(after.change).toMatchObject({ open: { id: asked.id }, canAnswer: true, cancelledSince: true, answerHref: null });
      expect(await inList()).toBe("Change asked");

      await changeRequestService.close(boss(), { id: asked.id, outcome: "rebooked", newReference: "OUT-ZZ-9" });
      // The agent tells the client, so the answer stays on the cancelled file.
      const told2 = await desk.view(me(), s.fileId);
      expect(told2.change).toMatchObject({ open: null, canAsk: false, last: { id: asked.id, closed: { outcome: "rebooked", newReference: "OUT-ZZ-9" } } });
      expect(told2.status.token).not.toBe(after.status.token);
      expect(await inList()).not.toBe("Change asked");
    } finally {
      await prisma.bookingChangeRequest.deleteMany({ where: { orderId: s.id } });
    }
  });

  it("the client asked to cancel in the free time: an open screen hears when that time ends, and a change request does not hide it", async () => {
    const { changeRequestService } = await import("../change-request.service");
    const HOUR = 3_600_000;
    const asked = new Date();
    const until = asked.getTime() + 3 * HOUR;
    const [ready, pending] = await Promise.all([sale("free-ready"), sale("free-pending", { ticket: false })]);
    for (const s of [ready, pending]) {
      await prisma.cancellationRequest.create({
        data: {
          id: uuidv7(),
          orderId: s.id,
          orderItemId: s.itemId,
          supplierBookingId: s.bookingId,
          kind: "exception",
          status: "exception_open",
          requestedVia: "guest",
          createdAt: asked,
          eligibility: { freeCancellationUntilUtc: new Date(until).toISOString(), serviceStartUtc: new Date(until + 24 * HOUR).toISOString(), nonRefundableAfterConfirm: false },
        },
      });
    }
    const change = await changeRequestService.open(me(), { orderItemId: ready.itemId, kind: "guests", details: "One guest more, please" });
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      const at = async (s: DeskSale, time: number) => {
        vi.setSystemTime(time);
        return desk.status(me(), s.fileId);
      };
      for (const [s, phase] of [[ready, "ticket_ready"], [pending, "confirmed"]] as const) {
        const before = await at(s, until - HOUR);
        expect(before).toMatchObject({ phase, waiting: true, label: { text: "Client asked to cancel", next: expect.stringMatching(/^Free cancellation ends /) } });
        expect((await at(s, until - 1)).token).toBe(before.token);
        const after = await at(s, until);
        expect(after).toMatchObject({ phase, waiting: true, label: { next: expect.stringMatching(/^Free cancellation has ended/) } });
        expect(after.token).not.toBe(before.token);
      }
      vi.setSystemTime(until - HOUR);
      const row = (await desk.list(boss())).find((r) => r.id === ready.fileId)!;
      expect(row.label).toMatchObject({ text: "Change asked", rank: 0, next: expect.stringMatching(/^(A manager answers|Late: an answer was due) by .+\. Client asked to cancel\. Free cancellation ends /) });
    } finally {
      vi.useRealTimers();
      await prisma.bookingChangeRequest.deleteMany({ where: { id: change.id } });
    }
  });

  it("a refused cancellation: the booking stands, and nobody is sent to the booking page for it", async () => {
    const s = await sale("cancel-refused", { ticket: false, bookingState: "confirmed", orderStatus: "confirmed" });
    await setSaga(s, "fulfilled");
    await prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: s.bookingId!, kind: "state_change", fromState: "awaiting_payment", toState: "confirmed" } });
    await prisma.supplierBooking.update({ where: { id: s.bookingId! }, data: { state: "cancel_refused", confirmedAt: new Date() } });
    const view = await desk.view(plus(boss(), "orders.view_all"), s.fileId);
    expect(view.status).toMatchObject({ phase: "confirmed", label: { text: "Cancellation refused, booking stands" } });
    expect(view.bookingHref).toBeNull();
  });

  it("pending never booked: an unknown outcome stays unknown, even after the money went back", async () => {
    const s = await sale("unknown", { ticket: false, bookingState: "outcome_unknown", orderStatus: "paid" });
    for (const state of ["confirm_pending", "refunded"]) {
      await setSaga(s, state);
      const view = await desk.view(me(), s.fileId);
      expect(view.status.phase).toBe("attention");
      expect(view.status.label.text).toBe("Outcome unknown");
      expect(view.can).toMatchObject({ edit: false, takePayment: false, sendLink: false, changeEmail: false });
      // The booking page is for a manager who can open it.
      expect(view.bookingHref).toBeNull();
      expect((await desk.view(boss(), s.fileId)).bookingHref).toBeNull();
      expect((await desk.view(plus(me(), "orders.view_all"), s.fileId)).bookingHref).toBeNull();
      expect((await desk.view(plus(boss(), "orders.view_all"), s.fileId)).bookingHref).toBe(`/admin/bookings/${s.reference}`);
    }
  });

  it("offers a way to pay only to people in the pilot, and a link only while links are on", async () => {
    // The payment failed before anything was charged, and the price was checked again since.
    const s = await sale("sell", { ticket: false, bookingState: null, orderStatus: "pending_payment", capturedMinor: 0n });
    await prisma.order.update({ where: { id: s.id }, data: { status: "payment_failed", placedAt: new Date(Date.now() - 60 * 60_000) } });
    await setSaga(s, "failed");
    await prisma.deskFile.update({
      where: { inquiryId: s.fileId },
      data: { lastCheck: { AED: { quoteId: uuidv7(), currency: "AED", totalMinor: 45_000, totalAedMinor: 45_000, checkedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() } } },
    });
    const now = async (actor = me()) => {
      const { status, sellStop, can } = await desk.view(actor, s.fileId);
      expect(status.phase).toBe("priced");
      return { sellStop, pay: can.takePayment, link: can.sendLink };
    };

    switchLinks(true);
    await setLimits([agent.id]);
    expect(await now()).toEqual({ sellStop: null, pay: true, link: true });
    expect(await desk.sellStop(me())).toBeNull();
    // A manager outside the pilot sells nothing either.
    expect(await now(boss())).toEqual({ sellStop: "not_pilot_user", pay: false, link: false });
    expect(await desk.sellStop(other())).toBe("not_pilot_user");

    const { token } = await desk.status(me(), s.fileId);
    switchLinks(false);
    expect(await now()).toEqual({ sellStop: null, pay: true, link: false });
    // An open screen hears of it.
    expect((await desk.status(me(), s.fileId)).token).not.toBe(token);

    await setLimits(null);
    expect(await now()).toEqual({ sellStop: "limits_missing", pay: false, link: false });
    expect(await desk.sellStop(me())).toBe("limits_missing");
  });

  it("the address may change once the money is in, and only a booked file counts as sold", async () => {
    const s = await sale("address", { ticket: false, bookingState: "awaiting_payment", orderStatus: "pending_payment", capturedMinor: 0n });
    await prisma.payment.update({ where: { id: s.paymentId }, data: { authorizedAt: new Date(), capturedAt: null } });
    await setSaga(s, "reserved");
    expect((await desk.view(me(), s.fileId)).can.changeEmail).toBe(false);

    await prisma.payment.update({ where: { id: s.paymentId }, data: { capturedMinor: 45_000n, capturedAt: new Date() } });
    await prisma.order.update({ where: { id: s.id }, data: { status: "paid" } });
    await setSaga(s, "confirm_pending");
    expect((await desk.view(me(), s.fileId)).can.changeEmail).toBe(true);
    // Paid and not booked yet: the way on is still this booking, not a second one.
    expect(await desk.sold(me(), s.fileId)).toBe(false);

    const booked = await sale("sold");
    expect((await desk.view(me(), booked.fileId)).can.changeEmail).toBe(true);
    // A colleague who types the same phone number learns only this.
    expect(await desk.sold(other(), booked.fileId)).toBe(true);
    expect(await desk.sold(me(), uuidv7())).toBe(false);
  });

  it("shows a file to its people and to managers only", async () => {
    const s = await sale("mine");
    const ids = async (actor: ReturnType<typeof me>) => (await desk.list(actor)).map((r) => r.id);
    expect(await ids(me())).toContain(s.fileId);
    expect(await ids(boss())).toContain(s.fileId);
    expect(await ids(other())).toEqual([]);
    expect(await desk.unread(other())).toBe(0);
    // One after the other: a refusal nobody waits for yet counts as an unhandled error.
    for (const read of [desk.view, desk.status]) await expect(read(other(), s.fileId)).rejects.toMatchObject({ code: "not_your_file" });

    await prisma.deskFileHandler.create({ data: { id: uuidv7(), inquiryId: s.fileId, staffUserId: colleague.id, addedBy: manager.id } });
    const [row] = (await desk.list(other())).filter((r) => r.id === s.fileId);
    expect(row).toMatchObject({ ownerId: colleague.id, handedOverBy: "Fixture manager", waiting: false });
    await prisma.deskFileHandler.updateMany({ where: { inquiryId: s.fileId }, data: { removedAt: new Date() } });
    expect(await ids(other())).toEqual([]);
  });

  it("answers the poll and the list without the client's phone or email", async () => {
    const s = await sale("private");
    const phone = syntheticPhone(run, 40 + n - 1);
    const poll = JSON.stringify(await desk.status(me(), s.fileId));
    const list = JSON.stringify(await desk.list(me()));
    expect(poll).not.toContain(run);
    for (const text of [poll, list]) {
      expect(text).not.toContain(phone);
      expect(text).not.toContain("@outlyy.test");
    }
    expect((await desk.view(me(), s.fileId)).client.phoneFull).toBe(phone);
  });

  it("shows cost to a holder of the permission only, and never the supplier cut-off", async () => {
    const s = await sale("cost");
    await prisma.quote.update({ where: { id: s.quoteId }, data: { lines: [{ chargedMinor: "45000", supplierNetAedMinor: "30000", margin: { grossMarginBps: 3_000, floorBps: 1_500 } }] } });
    await prisma.deskFile.update({
      where: { inquiryId: s.fileId },
      data: { lastCheck: { AED: { quoteId: s.quoteId, currency: "AED", totalMinor: 45_000, totalAedMinor: 45_000, checkedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), cutoffUtc: "2030-01-14T06:00:00.000Z" } } },
    });
    expect((await desk.view(boss(), s.fileId)).cost).toEqual({ netAedMinor: 30_000, marginBps: 3_000, floorBps: 1_500 });
    const mine = await desk.view(me(), s.fileId);
    expect(mine.cost).toBeNull();
    expect(mine.can.seeCosts).toBe(false);
    expect(JSON.stringify(mine)).not.toMatch(/cutoffUtc|supplierNet/);
  });

  it("does not ask the database once per row", async () => {
    const count = async () => {
      const spies = [prisma.order, prisma.deskPayLink, prisma.deskSaleApproval, prisma.auditLog, prisma.notification, prisma.deskFileHandler, prisma.adminUser, prisma.product].map((m) => vi.spyOn(m as unknown as { findMany: () => unknown }, "findMany"));
      const single = vi.spyOn(prisma.deskSaleApproval, "findFirst");
      await desk.list(boss());
      const calls = spies.reduce((sum, s) => sum + s.mock.calls.length, single.mock.calls.length);
      [...spies, single].forEach((s) => s.mockRestore());
      return calls;
    };
    // At least one ready ticket, so both counts take the same path.
    await sale("more-0");
    const before = await count();
    await sale("more-1");
    await sale("more-2");
    expect(await count()).toBe(before);
  });

  it("raises one alert for a payment open over an hour, and one for a ticket nobody opened", async () => {
    const { notificationService } = await import("@/server/services/notification.service");
    vi.spyOn(notificationService, "dispatch").mockResolvedValue({ outcome: "sent" } as never);
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const stuck = await sale("stuck", { ticket: false, bookingState: "queued", orderStatus: "paid" });
    await prisma.order.update({ where: { id: stuck.id }, data: { placedAt: ago(61) } });
    const readyFor = async (label: string, minutes: number) => {
      const s = await sale(label);
      await prisma.order.update({ where: { id: s.id }, data: { confirmedAt: ago(minutes) } });
      await prisma.supplierDocument.update({ where: { id: s.docId! }, data: { validatedAt: ago(minutes) } });
      return s;
    };
    const waiting = await readyFor("waiting", 16);
    const opened = await readyFor("opened", 16);
    const fresh = await readyFor("fresh", 5);
    await prisma.auditLog.create({ data: { actorType: "agent", actorId: agent.id, action: "tickets.view_document", entityType: "supplier_document", entityId: opened.docId!, after: { orderId: opened.id } } });

    await desk.sweepAlerts(100);
    const reasons = async (s: DeskSale) => (await prisma.opsAlert.findMany({ where: { entityId: s.sagaId }, select: { reason: true } })).map((r) => r.reason);
    expect(await reasons(stuck)).toEqual(["desk_payment_unsettled"]);
    expect(await reasons(waiting)).toEqual(["desk_ticket_unopened"]);
    expect(await reasons(opened)).toEqual([]);
    expect(await reasons(fresh)).toEqual([]);
    const handled = await prisma.opsAlert.findFirstOrThrow({ where: { entityId: stuck.sagaId } });
    await desk.sweepAlerts(100);
    expect(await prisma.opsAlert.findUniqueOrThrow({ where: { id: handled.id } })).toMatchObject({ handledAt: handled.handledAt });
  });
});
