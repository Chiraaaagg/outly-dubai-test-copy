import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, syntheticPhone, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { guestSession, instantOrder, setupCustomerFixtures, type CustomerFixtures, type InstantOrder } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import type { Actor } from "@/server/lib/actor";
import { uuidv7 } from "@/server/lib/ids";
import type { RoleCode } from "@/server/lib/permissions";
import type { ChangeQueueRow } from "../after-sale-contracts";
import { workingHoursAfter } from "../change-answer-time";
import { cleanupDeskSales, deskActor, deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";

/**
 * Change requests on the disposable database (doc 34 section 3.3): who records
 * and who closes one, two presses, the refusals, what the audit holds, the
 * queue, and data deletion. A request changes nothing else on the sale.
 * Synthetic people, amounts and words only.
 */

const run = runId();
const WORDS = "zz Test Client becomes Test Guest";
const REASON = "zz no seats on that day";
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let service: typeof import("../change-request.service").changeRequestService;
let agent: StaffFixture;
let colleague: StaffFixture;
let manager: StaffFixture;
let lead: StaffFixture;
const sales: DeskSale[] = [];
const phones: string[] = [];
let n = 0;

const as = (staff: StaffFixture, role: RoleCode): Actor => deskActor(staff, role);
const seller = () => as(agent, "desk_agent");
const boss = () => as(manager, "desk_approver");
const ops = () => as(lead, "agent_lead");

async function sold(label: string, over: Partial<DeskSaleOptions> = {}): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n: 40 + n++, createdBy: agent.id, ...over });
  sales.push(s);
  return s;
}
async function online(label: string, over: Partial<Parameters<typeof instantOrder>[3]> = {}): Promise<InstantOrder> {
  const guest = await guestSession(prisma, fx);
  return instantOrder(prisma, run, fx, { label, owner: { kind: "guest", guestSessionId: guest.id }, sagaState: "fulfilled", capturedMinor: 45_000n, bookingState: "confirmed", orderStatus: "confirmed", ...over });
}
const ask = (actor: Actor, s: { itemId: string }) => service.open(actor, { orderItemId: s.itemId, kind: "name", details: ` ${WORDS} ` });
const audits = (entityId: string) => prisma.auditLog.findMany({ where: { entityId, action: { contains: "change_" } }, orderBy: { id: "asc" }, select: { action: true, entityType: true, actorId: true, before: true, after: true } });
const rowsOf = (s: { id: string }) => prisma.bookingChangeRequest.findMany({ where: { orderId: s.id } });

describe.skipIf(!dbEnabled)("change requests", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    service = (await import("../change-request.service")).changeRequestService;
    agent = await createStaff(run, "agent", ["desk_agent"]);
    colleague = await createStaff(run, "colleague", ["desk_agent"]);
    manager = await createStaff(run, "manager", ["desk_approver"]);
    lead = await createStaff(run, "lead", ["agent_lead"]);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!prisma) return;
    await prisma.bookingChangeRequest.deleteMany({ where: { orderId: { in: (fx?.orders ?? []).map((o) => o.id) } } });
    await cleanupDeskSales(prisma, fx, sales);
    if (phones.length) {
      const { suppressionCandidates } = await import("@/server/repositories/privacy.repo");
      await prisma.suppressedContact.deleteMany({ where: { contactHash: { in: phones.flatMap((p) => suppressionCandidates("phone", p)) } } });
    }
    await cleanupBusinessRows(run);
    await cleanupPeople(run);
  });

  it("a Desk sale: the agent records it, a manager closes it, and nothing else on the sale moves", async () => {
    const s = await sold("flow");
    const state = () =>
      Promise.all([
        prisma.order.findUniqueOrThrow({ where: { id: s.id } }),
        prisma.orderItem.findUniqueOrThrow({ where: { id: s.itemId } }),
        prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } }),
        prisma.paymentSaga.findUniqueOrThrow({ where: { id: s.sagaId } }),
        prisma.supplierBooking.findUniqueOrThrow({ where: { id: s.bookingId! } }),
        prisma.cancellationRequest.count({ where: { orderId: s.id } }),
        prisma.notification.count({ where: { orderId: s.id } }),
      ]);
    const before = await state();

    const [empty] = await service.forOrder(seller(), s.id);
    expect(empty).toMatchObject({ orderItemId: s.itemId, open: null, last: null, canAsk: true, canAnswer: false, cancelledSince: false, answerHref: null });
    expect(empty.what).toContain("15 Jan");

    const opened = await ask(seller(), s);
    expect(opened).toMatchObject({ orderItemId: s.itemId, kind: "name", details: WORDS, wantedDate: null, askedBy: "Fixture agent", mine: true, closed: null });
    expect(Date.parse(opened.answerBy)).toBe(workingHoursAfter(Date.parse(opened.askedAt)));
    expect((await rowsOf(s))[0]).toMatchObject({ inquiryId: s.fileId, status: "open", requestedBy: agent.id });
    expect(await service.ofOrders([s.id, uuidv7()])).toEqual(new Map([[s.id, { mark: `${opened.id}:open;`, answerBy: opened.answerBy }]]));

    // The agent may not close it. The manager can, on the Desk file: the Bookings page is closed to them.
    await expect(service.close(seller(), { id: opened.id, outcome: "withdrawn" })).rejects.toMatchObject({ status: 403 });
    expect((await service.forOrder(boss(), s.id))[0]).toMatchObject({ open: { id: opened.id, mine: false }, canAsk: false, canAnswer: true, answerHref: null });
    // Desk roles are given on top of others. Read-only takes nothing away from the seller, or from a manager who has to answer.
    for (const actor of [seller(), boss()]) {
      const both = { ...actor, roles: [...actor.roles, "readonly" as const], permissions: new Set([...actor.permissions, ...as(agent, "readonly").permissions]) };
      expect((await service.forOrder(both, s.id))[0]!.open!.details).toBe(opened.details);
    }
    expect((await service.forOrder(ops(), s.id))[0]).toMatchObject({ canAsk: false, canAnswer: true, answerHref: `/admin/bookings/${s.reference}#change-${s.itemId}` });

    const closed = await service.close(boss(), { id: opened.id, outcome: "refused", reason: ` ${REASON} `, newReference: "zz-dropped", evidenceRef: "zz-dropped" });
    expect(closed.closed).toMatchObject({ outcome: "refused", by: "Fixture manager", mine: true, reason: REASON, newReference: null });
    expect((await rowsOf(s))[0]).toMatchObject({ status: "refused", evidenceRef: null, resolvedBy: manager.id });
    expect((await service.forOrder(seller(), s.id))[0]).toMatchObject({ open: null, last: { id: opened.id, closed: { reason: REASON, mine: false } }, canAsk: true });
    expect(await service.ofOrders([s.id])).toEqual(new Map([[s.id, { mark: expect.stringMatching(new RegExp(`^${opened.id}:(?!open)`)), answerBy: null }]]));
    expect(await state()).toEqual(before);

    const trail = await audits(s.fileId);
    expect(trail).toEqual([
      { action: "desk.change_requested", entityType: "desk_file", actorId: agent.id, before: null, after: { kind: "name", detailsLength: WORDS.length } },
      { action: "desk.change_closed", entityType: "desk_file", actorId: manager.id, before: null, after: { kind: "name", outcome: "refused", reasonLength: REASON.length, newReferenceLength: 0, evidenceRefLength: 0 } },
    ]);
    expect(JSON.stringify(trail)).not.toMatch(/zz/);
  });

  it("a website order: recorded and closed with the order rights, on the order's own trail", async () => {
    const o = await online("web");
    await expect(ask(seller(), o)).rejects.toMatchObject({ status: 403 });
    await expect(service.forOrder(seller(), o.id)).rejects.toMatchObject({ status: 403 });
    // Reading orders is not a right to write on them.
    for (const role of ["readonly", "finance"] as const) {
      await expect(ask(as(lead, role), o)).rejects.toMatchObject({ status: 403 });
      expect((await service.forOrder(as(lead, role), o.id))[0]).toMatchObject({ canAsk: false });
    }
    const opened = await ask(as(lead, "agent"), o);
    expect((await service.forOrder(ops(), o.id))[0]!.open!.details).toBe(opened.details);
    // The words often name the client, whom Read-only does not see on this page either.
    expect((await service.forOrder(as(lead, "readonly"), o.id))[0]!.open).toMatchObject({ kind: opened.kind, details: "Hidden for your role" });
    expect((await rowsOf(o))[0]).toMatchObject({ inquiryId: null });
    // Changing an order, or sending refunds, is not enough. A Desk manager cannot open a website order.
    for (const actor of [as(lead, "agent"), as(lead, "finance"), boss()]) await expect(service.close(actor, { id: opened.id, outcome: "withdrawn" })).rejects.toMatchObject({ status: 403 });
    expect((await service.close(ops(), { id: opened.id, outcome: "rebooked", newReference: " OUT-ZZ-2 " })).closed).toMatchObject({ outcome: "rebooked", newReference: "OUT-ZZ-2", reason: null });
    const hidden = (await service.forOrder(as(lead, "readonly"), o.id))[0]!.last!;
    expect(hidden.details).toBe("Hidden for your role");
    expect(JSON.stringify(hidden)).not.toContain("OUT-ZZ-2");
    expect((await audits(o.id)).map((a) => [a.action, a.entityType])).toEqual([
      ["booking.change_requested", "order"],
      ["booking.change_closed", "order"],
    ]);
  });

  it("two presses give one request, on both kinds of order", async () => {
    const pairs = [
      { sale: await sold("twice"), actor: seller() },
      { sale: await online("twice-web"), actor: ops() },
    ];
    for (const { sale, actor } of pairs) {
      const both = await Promise.all([ask(actor, sale), ask(actor, sale)]);
      expect(both[0].id).toBe(both[1].id);
      expect((await ask(actor, sale)).id).toBe(both[0].id);
      expect(await rowsOf(sale)).toHaveLength(1);
      const entity = "fileId" in sale ? (sale as DeskSale).fileId : sale.id;
      expect(await audits(entity)).toHaveLength(1);
    }
  });

  it("is closed once: the same press again answers it, another answer is refused", async () => {
    const s = await sold("once");
    const { id } = await ask(seller(), s);
    const both = await Promise.all([service.close(boss(), { id, outcome: "withdrawn" }), service.close(boss(), { id, outcome: "withdrawn" })]);
    expect(both[0]).toEqual(both[1]);
    await expect(service.close(ops(), { id, outcome: "refused", reason: REASON })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Fixture manager already closed this request") });
    expect((await rowsOf(s))[0]).toMatchObject({ status: "withdrawn", outcomeNote: null, resolvedBy: manager.id });
    expect(await audits(s.fileId)).toHaveLength(2);
  });

  it("two managers with different answers at the same moment: one is stored, the other is told", async () => {
    const s = await sold("race");
    const { id } = await ask(seller(), s);
    const both = await Promise.allSettled([service.close(boss(), { id, outcome: "withdrawn" }), service.close(ops(), { id, outcome: "refused", reason: REASON })]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    const row = (await rowsOf(s))[0]!;
    expect(row).toMatchObject(both[0]!.status === "fulfilled" ? { status: "withdrawn", outcomeNote: null } : { status: "refused", outcomeNote: REASON });
    expect(await audits(s.fileId)).toHaveLength(2);
  });

  it("stays with the people of the file", async () => {
    const s = await sold("mine");
    const other = as(colleague, "desk_agent");
    await expect(ask(other, s)).rejects.toMatchObject({ status: 403 });
    await expect(service.forOrder(other, s.id)).rejects.toMatchObject({ status: 403 });
    // Every order right, but not the Desk: may close, may not record.
    await expect(ask(ops(), s)).rejects.toMatchObject({ status: 403 });
    expect(await rowsOf(s)).toEqual([]);
  });

  it("an unknown or broken id is not found", async () => {
    for (const id of ["nope", uuidv7()]) {
      await expect(ask(boss(), { itemId: id })).rejects.toMatchObject({ status: 404 });
      await expect(service.close(boss(), { id, outcome: "withdrawn" })).rejects.toMatchObject({ status: 404 });
      await expect(service.forOrder(ops(), id)).rejects.toMatchObject({ status: 404 });
    }
  });

  it("only for a booking that stands, before its travel day is over", async () => {
    const over = await online("over", { serviceDate: "2026-01-10" });
    const gone = await online("gone", { bookingState: "cancelled" });
    const waiting = await online("waiting");
    await prisma.cancellationRequest.create({ data: { id: uuidv7(), orderId: waiting.id, orderItemId: waiting.itemId, supplierBookingId: waiting.bookingId, kind: "supported", status: "requested", requestedVia: "staff" } });
    const nothing = await online("nothing", { bookingState: null });
    for (const o of [over, gone, waiting, nothing]) {
      await expect(ask(ops(), o)).rejects.toMatchObject({ status: 409 });
      expect((await service.forOrder(ops(), o.id))[0].canAsk).toBe(false);
      expect(await rowsOf(o)).toEqual([]);
    }
    // A question to our team cancels nothing, so a change can still be asked for.
    const question = await online("question");
    await prisma.cancellationRequest.create({ data: { id: uuidv7(), orderId: question.id, orderItemId: question.itemId, supplierBookingId: question.bookingId, kind: "exception", status: "exception_open", requestedVia: "guest" } });
    expect((await service.forOrder(ops(), question.id))[0].canAsk).toBe(true);
  });

  it("checks what was typed", async () => {
    const o = await online("typed");
    const open = (over: object) => service.open(ops(), { orderItemId: o.itemId, kind: "date", details: WORDS, ...over });
    for (const over of [{ kind: "price" }, { details: "  ab  " }, { details: "x".repeat(501) }, { wantedDate: "2026-02-30" }, { wantedDate: "2020-01-01" }]) await expect(open(over), JSON.stringify(over)).rejects.toMatchObject({ status: 422 });
    const { id, wantedDate } = await open({ wantedDate: "2030-01-16" });
    expect(wantedDate).toBe("2030-01-16");
    const close = (over: object) => service.close(ops(), { id, outcome: "refused", ...over });
    // We cannot ask the operator for a change yet, so nobody can say that it was made.
    for (const over of [{ outcome: "changed", evidenceRef: "zz-1" }, { outcome: "open" }, {}, { reason: "  " }, { reason: "x".repeat(301) }, { outcome: "rebooked", newReference: "x".repeat(41) }]) {
      await expect(close(over), JSON.stringify(over)).rejects.toMatchObject({ status: 422 });
    }
    expect((await rowsOf(o))[0].status).toBe("open");
  });

  it("the queue: every open request, oldest deadline first, for the people who see all", async () => {
    const viewer: Actor = { type: "admin", id: lead.id, roles: ["ops"], permissions: new Set(["tickets.view", "orders.view_all"]) };
    for (const actor of [seller(), ops()]) {
      await expect(service.listOpen(actor, 1)).rejects.toMatchObject({ status: 403 });
      await expect(service.countOpen(actor)).rejects.toMatchObject({ status: 403 });
    }
    const desk = await sold("queue");
    const web = await online("queue-web");
    const before = await service.countOpen(viewer);
    await ask(seller(), desk);
    await ask(ops(), web);
    // The first one waits longer than anything else.
    await prisma.bookingChangeRequest.deleteMany({ where: { orderId: web.id } });
    await prisma.bookingChangeRequest.create({ data: { id: uuidv7(), orderId: web.id, orderItemId: web.itemId, kind: "date", details: WORDS, requestedBy: lead.id, requestedAt: new Date(0), dueAt: new Date(1) } });
    expect(await service.countOpen(viewer)).toBe(before + 2);

    const all = async (actor: Actor) => {
      const rows: ChangeQueueRow[] = [];
      for (let page = 1; ; page++) {
        const part = await service.listOpen(actor, page);
        rows.push(...part.rows);
        if (page * part.pageSize >= part.total) return rows;
      }
    };
    const seen = await all(viewer);
    expect(seen).toHaveLength(before + 2);
    expect(seen[0]).toMatchObject({ reference: web.reference, href: `/admin/bookings/${web.reference}#change-${web.itemId}`, travelDate: "2030-01-15", cancelledSince: false, request: { askedBy: "Fixture lead" } });
    const row = seen.find((r) => r.reference === desk.reference)!;
    expect(row.clientName).toContain("queue");
    const { leadPhone } = await prisma.order.findUniqueOrThrow({ where: { id: desk.id }, select: { leadPhone: true } });
    expect(JSON.stringify(row)).not.toContain(leadPhone);
    expect(row.phoneMasked).toContain(leadPhone.slice(-4));
    // Past the end it answers the last page.
    expect((await service.listOpen(viewer, 999)).page).toBe(Math.max(1, Math.ceil((before + 2) / 25)));

    // A Desk manager without the Bookings page goes to the file, and gets no link to a website order.
    const mine = await all(boss());
    expect(mine.find((r) => r.reference === desk.reference)?.href).toBe(`/admin/desk/${desk.fileId}`);
    expect(mine.find((r) => r.reference === web.reference)?.href).toBeNull();

    await prisma.supplierBooking.update({ where: { id: desk.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
    expect((await all(viewer)).find((r) => r.reference === desk.reference)?.cancelledSince).toBe(true);
    expect((await service.forOrder(boss(), desk.id))[0]).toMatchObject({ cancelledSince: true, canAnswer: true, open: { kind: "name" } });
  });

  it("data deletion clears the words of an erased order, and keeps those of an order still to be fulfilled", async () => {
    const phone = syntheticPhone(run, 39);
    phones.push(phone);
    const verified = { channel: "phone" as const, contact: phone };
    const past = await online("erase", { verified, capturedMinor: 0n, serviceDate: "2026-01-10" });
    const future = await online("keep", { verified });
    const base = { kind: "name", details: WORDS, requestedBy: lead.id, dueAt: new Date() };
    const [openId, closedId, keptId] = [uuidv7(), uuidv7(), uuidv7()];
    await prisma.bookingChangeRequest.createMany({
      data: [
        { ...base, id: openId, orderId: past.id, orderItemId: past.itemId },
        { ...base, id: closedId, orderId: past.id, orderItemId: past.itemId, status: "refused", resolvedBy: lead.id, resolvedAt: new Date(), outcomeNote: REASON, evidenceRef: "zz-ref", newOrderReference: "ZZ Name" },
        { ...base, id: keptId, orderId: future.id, orderItemId: future.itemId },
      ],
    });
    const { privacyService } = await import("@/server/services/privacy.service");
    const done = await privacyService.requestErasure({ ...ops(), permissions: new Set(["privacy.anonymise"]) }, { phoneE164: phone });
    expect(done.deferredOrders.map((d) => d.orderId)).toEqual([future.id]);
    const row = (id: string) => prisma.bookingChangeRequest.findUniqueOrThrow({ where: { id } });
    // Still open: only a person closes it.
    expect(await row(openId)).toMatchObject({ status: "open", kind: "name", details: `[deleted-${done.token}]`, outcomeNote: null });
    expect(await row(closedId)).toMatchObject({ status: "refused", details: `[deleted-${done.token}]`, outcomeNote: null, evidenceRef: null, newOrderReference: null, resolvedBy: lead.id });
    expect(await row(keptId)).toMatchObject({ details: WORDS });
  });
});
