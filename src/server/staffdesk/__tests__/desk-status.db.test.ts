import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, syntheticPhone, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { setupCustomerFixtures, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "@/server/lib/env";
import { uuidv7 } from "@/server/lib/ids";
import { cleanupDeskSales, deskActor, deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";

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
const setSaga = (s: DeskSale, state: string) => prisma.paymentSaga.update({ where: { id: s.sagaId }, data: { state } });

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
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (prisma) {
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

  it("pending never booked: an unknown outcome stays unknown, even after the money went back", async () => {
    const s = await sale("unknown", { ticket: false, bookingState: "outcome_unknown", orderStatus: "paid" });
    for (const state of ["confirm_pending", "refunded"]) {
      await setSaga(s, state);
      const view = await desk.view(me(), s.fileId);
      expect(view.status.phase).toBe("attention");
      expect(view.status.label.text).toBe("Outcome unknown");
      expect(view.can).toMatchObject({ edit: false, takePayment: false, sendLink: false });
    }
  });

  it("shows a file to its people and to managers only", async () => {
    const s = await sale("mine");
    const ids = async (actor: ReturnType<typeof me>) => (await desk.list(actor)).map((r) => r.id);
    expect(await ids(me())).toContain(s.fileId);
    expect(await ids(boss())).toContain(s.fileId);
    expect(await ids(other())).toEqual([]);
    expect(await desk.unread(other())).toBe(0);
    for (const read of [desk.view(other(), s.fileId), desk.status(other(), s.fileId)]) await expect(read).rejects.toMatchObject({ code: "not_your_file" });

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
