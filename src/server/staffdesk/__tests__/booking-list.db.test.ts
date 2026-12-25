import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assertDisposableDb, cleanupPeople, dbEnabled, runId } from "@/server/__tests__/helpers/fixtures";
import { guestSession, instantOrder, setupCustomerFixtures, type CustomerFixtures, type InstantOrder, type InstantOrderOptions } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { dubaiToday } from "@/lib/utils";
import type { Actor } from "@/server/lib/actor";
import { resetEnvCache } from "@/server/lib/env";
import { uuidv7 } from "@/server/lib/ids";
import type { Permission } from "@/server/lib/permissions";
import type { BookingFilters, BookingRow, BookingStateFilter } from "../after-sale-contracts";
import { cleanupDeskSales, deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";
import { deskStaff, switchDesk, type DeskStaff } from "./_desk-file-fixtures";

/**
 * "All bookings" on the disposable database (doc 34 sections 3.1 and 4.1): whose bookings a person sees,
 * whatever they type or pick, the search rules, the filter beside the pill, and pages that never overlap.
 * Every name holds the run id, so a search for it finds the rows of this run only. Synthetic people only.
 */

const run = runId();
const saved = { ...process.env };
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let service: typeof import("../booking-list.service").bookingListService;
let agent: DeskStaff;
let colleague: DeskStaff;
let manager: DeskStaff;
const sales: DeskSale[] = [];

/** A name search, for its space. */
const RUN = `zz-sec-${run} `;
const ALL: BookingFilters = { q: "", from: null, to: null, state: "all", source: "all", soldBy: null, noPickupTime: false, page: 1 };
/** Every page of the list. */
async function find(actor: Actor, over: Partial<BookingFilters> = {}): Promise<BookingRow[]> {
  const rows: BookingRow[] = [];
  for (let page = 1; ; page++) {
    const got = await service.list(actor, { ...ALL, ...over, page });
    rows.push(...got.rows);
    if (rows.length >= got.total || !got.rows.length) return rows;
  }
}
const refs = (rows: { reference: string }[]) => rows.map((r) => r.reference).sort();
const viewer = (...permissions: Permission[]): Actor => ({ type: "agent", id: manager.id, roles: [], permissions: new Set(permissions) });
const dateOf = (key: string) => new Date(`${key}T00:00:00Z`);

async function authorise(s: DeskSale, by: DeskStaff): Promise<void> {
  await prisma.staffBookingAuthorisation.create({
    data: {
      id: uuidv7(),
      orderId: s.id,
      orderItemId: s.itemId,
      quoteId: s.quoteId,
      quoteLineIndex: 0,
      environment: "test",
      mappingId: s.mappingId,
      approvedOfferHash: "zz-hash",
      expectedNetAedMinor: 30_000n,
      floorMinor: 1n,
      marginBps: 3_000,
      marginPolicyVersion: 1,
      basis: "gateway",
      paymentId: s.paymentId,
      preparedBy: by.id,
      authorisedBy: by.id,
      sessionId: by.sessionId,
      approvalFromMinor: 80_000n,
      intakeExpiresAt: new Date(Date.now() + 600_000),
      requestHash: "zz-request",
      sellCurrency: "AED",
      sellMinor: 45_000n,
      listMinor: 45_000n,
      orderTotalMinor: 45_000n,
      orderTotalAedMinor: 45_000n,
    },
  });
}

let n = 10;
async function sale(label: string, by: DeskStaff, over: Partial<DeskSaleOptions> = {}): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n: n++, createdBy: by.id, ...over });
  sales.push(s);
  await authorise(s, by);
  return s;
}
async function website(label: string, over: Partial<InstantOrderOptions> = {}): Promise<InstantOrder> {
  const guest = await guestSession(prisma, fx);
  return instantOrder(prisma, run, fx, { label, owner: { kind: "guest", guestSessionId: guest.id }, sagaState: "fulfilled", capturedMinor: 45_000n, bookingState: "confirmed", orderStatus: "confirmed", ...over });
}
const setSaga = (s: InstantOrder, state: string) => prisma.paymentSaga.update({ where: { id: s.sagaId }, data: { state } });
/** The supplier once confirmed it. The fixtures write no events. */
const confirmedOnce = (o: DeskSale) => prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: o.bookingId!, kind: "state_change", fromState: "awaiting_payment", toState: "confirmed" } });
async function travel(s: InstantOrder, key: string): Promise<void> {
  await prisma.orderItem.update({ where: { id: s.itemId }, data: { serviceDate: dateOf(key) } });
  if (s.bookingId) await prisma.supplierBooking.update({ where: { id: s.bookingId }, data: { serviceDate: dateOf(key) } });
}

const s = {} as Record<"booked" | "open" | "failed" | "done" | "cancelled" | "unclear" | "refused" | "theirs", DeskSale>;
let web: InstantOrder;
let manual: InstantOrder;

describe.skipIf(!dbEnabled)("All bookings", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchDesk(true);
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    service = (await import("../booking-list.service")).bookingListService;
    agent = await deskStaff(run, "agent", ["desk_agent"]);
    colleague = await deskStaff(run, "colleague", ["desk_agent"]);
    manager = await deskStaff(run, "manager", ["desk_approver"]);

    s.booked = await sale("booked", agent, { checkedEmail: `zz-sec-${run}-booked@outlyy.test` });
    s.open = await sale("open", agent, { ticket: false, bookingState: "awaiting_payment", orderStatus: "pending_payment", capturedMinor: 0n });
    await setSaga(s.open, "session_created");
    s.failed = await sale("failed", agent, { ticket: false, bookingState: null, orderStatus: "pending_payment", capturedMinor: 0n });
    await prisma.order.update({ where: { id: s.failed.id }, data: { status: "payment_failed" } });
    await setSaga(s.failed, "failed");
    s.done = await sale("done", agent);
    await travel(s.done, "2024-05-02");
    s.cancelled = await sale("cancelled", agent, { ticket: false, bookingState: "cancelled" });
    await confirmedOnce(s.cancelled);
    s.unclear = await sale("unclear", agent, { ticket: false, bookingState: "outcome_unknown", orderStatus: "paid" });
    await setSaga(s.unclear, "confirm_pending");
    s.refused = await sale("refused", agent, { ticket: false });
    await confirmedOnce(s.refused);
    await prisma.supplierBooking.update({ where: { id: s.refused.bookingId! }, data: { state: "cancel_refused" } });
    s.theirs = await sale("theirs", colleague);
    // As the booking engine writes them: in capitals.
    for (const o of [s.booked, s.theirs]) await prisma.supplierBooking.update({ where: { id: o.bookingId! }, data: { clientRef: `ZZC${o.bookingId!.replace(/-/g, "").slice(-12).toUpperCase()}` } });
    web = await website("web");
    // An older order: no payment run and no supplier booking.
    manual = await website("manual", { bookingState: null, orderStatus: "paid" });
    await prisma.paymentSaga.delete({ where: { id: manual.sagaId } });
    await prisma.orderItem.update({ where: { id: manual.itemId }, data: { fulfilmentOrigin: "assisted_conversion" } });
  });

  beforeEach(async () => {
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "bookings.search:" } } });
  });

  afterAll(async () => {
    if (prisma) {
      const orderIds = fx.orders.map((o) => o.id);
      await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "bookings.search:" } } });
      await prisma.bookingChangeRequest.deleteMany({ where: { orderId: { in: orderIds } } });
      // The two append-only tables only, triggers off for this transaction (as in group-c-documents.db.test.ts).
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
        await tx.staffBookingAuthorisation.deleteMany({ where: { orderId: { in: orderIds } } });
        await tx.supplierBookingEvent.deleteMany({ where: { supplierBookingId: { in: fx.orders.flatMap((o) => o.bookingId ?? []) } } });
      });
      await cleanupDeskSales(prisma, fx, sales);
      await cleanupBusinessRows(run);
      await cleanupPeople(run);
    }
    process.env = saved;
    resetEnvCache();
  });

  it("an agent sees their own Desk sales and nothing else, whatever they type or pick", async () => {
    const mine = refs([s.booked, s.open, s.failed, s.done, s.cancelled, s.unclear, s.refused]);
    expect(service.scope(agent.actor)).toBe("own");
    expect(refs(await find(agent.actor))).toEqual(mine);
    // Source and seller are not theirs to pick: they change nothing.
    for (const over of [{ source: "website" }, { source: "manual" }, { soldBy: colleague.id }, { soldBy: "not-an-id" }] as Partial<BookingFilters>[]) expect(refs(await find(agent.actor, over))).toEqual(mine);
    for (const state of ["booked", "waiting", "failed", "done", "cancelled", "person"] as BookingStateFilter[]) for (const row of await find(agent.actor, { state })) expect(mine).toContain(row.reference);

    const { leadPhone } = await prisma.order.findUniqueOrThrow({ where: { id: s.theirs.id }, select: { leadPhone: true } });
    const supplier = await prisma.supplierBooking.findUniqueOrThrow({ where: { id: s.theirs.bookingId! }, select: { clientRef: true } });
    for (const q of [s.theirs.reference, web.reference, manual.reference, leadPhone, supplier.clientRef, `${RUN}theirs`, `zz-sec-${run}-web@outlyy.test`]) expect(await find(agent.actor, { q }), q).toEqual([]);
    expect(refs(await find(colleague.actor))).toEqual([s.theirs.reference]);
    expect(await service.counts(agent.actor)).toBeNull();
  });

  it("a manager and support see every kind, and others are refused", async () => {
    const everything = refs([...Object.values(s), web, manual]);
    for (const actor of [manager.actor, viewer("tickets.view")]) expect(refs(await find(actor, { q: RUN }))).toEqual(everything);
    expect(refs(await find(manager.actor, { q: RUN, source: "website" }))).toEqual([web.reference]);
    expect(refs(await find(manager.actor, { q: RUN, source: "manual" }))).toEqual([manual.reference]);
    expect(refs(await find(manager.actor, { q: RUN, soldBy: colleague.id }))).toEqual([s.theirs.reference]);
    expect(await find(manager.actor, { q: RUN, soldBy: "not-an-id" })).toEqual([]);
    await expect(find(viewer("inquiries.view_own"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Someone without an id has no files, and must not match them all.
    await expect(find({ ...agent.actor, id: null } as unknown as Actor)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("finds by name, whole email, last four or whole phone, and either reference, and by no part of a contact", async () => {
    const { leadPhone } = await prisma.order.findUniqueOrThrow({ where: { id: s.booked.id }, select: { leadPhone: true } });
    const booking = await prisma.supplierBooking.findUniqueOrThrow({ where: { id: s.booked.bookingId! }, select: { clientRef: true, supplierBookingId: true } });
    const email = `zz-sec-${run}-booked@outlyy.test`;
    const digits = leadPhone.replace(/\D/g, "");
    for (const q of [`${RUN}BOOKED`, email, digits.slice(-4), leadPhone, digits.slice(-10), s.booked.reference, s.booked.reference.toLowerCase(), booking.clientRef, booking.supplierBookingId!])
      expect(refs(await find(agent.actor, { q })), q).toContain(s.booked.reference);
    for (const q of [digits.slice(-6), digits.slice(-7), email.slice(1), `${run}-booked@`, `zz%${run} booked`, "zz_sec booked", "b"]) expect(refs(await find(agent.actor, { q })), q).not.toContain(s.booked.reference);
  });

  it("each row stands under one state, the one its pill shows", async () => {
    const group: Record<string, BookingStateFilter> = {};
    for (const state of ["booked", "waiting", "failed", "done", "cancelled"] as BookingStateFilter[])
      for (const row of await find(manager.actor, { q: RUN, state })) {
        expect(group[row.reference], row.reference).toBeUndefined();
        group[row.reference] = state;
      }
    const pill = new Map((await find(manager.actor, { q: RUN })).map((r) => [r.reference, r.state.text]));
    const shown = (o: { reference: string }) => [group[o.reference], pill.get(o.reference)];
    expect(shown(s.booked)).toEqual(["booked", "Confirmed"]);
    expect(shown(s.open)).toEqual(["waiting", "Waiting for payment"]);
    expect(shown(s.failed)).toEqual(["failed", "Payment failed"]);
    expect(shown(s.done)).toEqual(["done", "Done"]);
    expect(shown(s.cancelled)).toEqual(["cancelled", "Cancelled, no refund yet"]);
    expect(shown(s.unclear)).toEqual(["waiting", "Outcome unknown"]);
    expect(group[s.refused.reference]).toBe("booked");
    expect(group[web.reference]).toBe("booked");
    // No payment run at all: a rule that asks for one must not lose the row.
    expect(shown(manual)).toEqual(["booked", "Confirmed"]);
    expect(Object.keys(group)).toHaveLength(10);

    const flagged = (await find(manager.actor, { q: RUN })).filter((r) => r.needsPerson);
    expect(refs(await find(manager.actor, { q: RUN, state: "person" }))).toEqual(refs(flagged));
  });

  it("the pickup filter finds the rows that show no time yet", async () => {
    const day = "2031-03-04";
    const [asked, timed, none] = [await website("pickup-asked"), await website("pickup-timed"), await website("pickup-none")];
    for (const o of [asked, timed, none]) await travel(o, day);
    await prisma.orderItem.updateMany({ where: { id: { in: [asked.itemId, timed.itemId] } }, data: { pickupHotelNameSnapshot: "Test Hotel" } });
    await prisma.supplierBooking.update({ where: { id: timed.bookingId! }, data: { pickupTimeMinutes: 485 } });
    const rows = await find(manager.actor, { from: day, to: day });
    const of = (o: InstantOrder) => rows.find((r) => r.orderItemId === o.itemId);
    expect(of(asked)).toMatchObject({ pickup: { hotel: "Test Hotel", time: null }, pickupTimeMissing: true });
    expect(of(timed)).toMatchObject({ pickup: { hotel: "Test Hotel", time: "08:05" }, pickupTimeMissing: false });
    expect(of(none)).toMatchObject({ pickup: null, pickupTimeMissing: false });
    expect(refs(await find(manager.actor, { from: day, to: day, noPickupTime: true }))).toEqual([asked.reference]);
  });

  it("a day is in order of start, pickup and client, and its pages neither overlap nor lose a row", async () => {
    const day = "2031-03-05";
    const all: InstantOrder[] = [];
    for (let i = 0; i < 27; i++) all.push(await website("same", { serviceDate: day, bookingState: null }));
    const early = await website("early", { serviceDate: day, startMinutes: 545 });
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(await service.list(manager.actor, { ...ALL, from: day, to: day, page }));
    expect(pages.map((p) => [p.page, p.rows.length, p.total])).toEqual([[1, 25, 28], [2, 3, 28], [2, 3, 28]]);
    expect(pages[0]!.rows[0]).toMatchObject({ reference: early.reference, startTime: "09:05" });
    expect(refs([...pages[0]!.rows, ...pages[1]!.rows])).toEqual(refs([...all, early]));
    // Without dates the newest comes first, in pages too.
    const newest = await find(manager.actor, { q: `${RUN}same` });
    expect(refs(newest)).toEqual(refs(all));
    expect(newest[0]!.reference).toBe(all.at(-1)!.reference);
  });

  it("holds no contact, note or cost it should not, and the notes only for one day", async () => {
    const day = "2031-03-06";
    await travel(s.booked, day);
    await prisma.order.update({ where: { id: s.booked.id }, data: { specialRequests: " Vegetarian " } });
    for (const note of ["First note", "Newest note"]) await prisma.inquiryEvent.create({ data: { inquiryId: s.booked.fileId, kind: "note", actorType: "agent", actorId: agent.id, note } });
    const { leadPhone } = await prisma.order.findUniqueOrThrow({ where: { id: s.booked.id }, select: { leadPhone: true } });
    const [row] = await find(agent.actor, { from: day, to: day });
    expect(row).toMatchObject({ specialRequest: "Vegetarian", teamNote: "Newest note", soldBy: "Fixture agent", source: "desk", travelDate: day, startTime: "10:00" });
    expect(row!.phoneMasked.endsWith(leadPhone.slice(-4))).toBe(true);
    const text = JSON.stringify(row);
    for (const secret of [leadPhone, leadPhone.slice(1), "@outlyy.test", "margin"]) expect(text).not.toContain(secret);
    const [wide] = await find(agent.actor, { from: day, to: "2031-03-07" });
    expect(wide).toMatchObject({ specialRequest: null, teamNote: null });
  });

  it("links to the page this person can open", async () => {
    const hrefs = async (actor: Actor) => {
      const rows = await find(actor, { q: RUN });
      const of = (o: { reference: string }): BookingRow | undefined => rows.find((r) => r.reference === o.reference);
      return [of(s.theirs)?.href, of(web)?.href];
    };
    const [file, page] = [`/admin/desk/${s.theirs.fileId}`, (o: { reference: string }) => `/admin/bookings/${o.reference}`];
    expect(await hrefs(viewer("tickets.view"))).toEqual([null, null]);
    expect(await hrefs(viewer("tickets.view", "orders.view_all"))).toEqual([page(s.theirs), page(web)]);
    expect(await hrefs(viewer("desk.use", "desk.approve", "orders.view_all"))).toEqual([file, page(web)]);
    // Sees all, but opens on the Desk only their own files.
    expect(await hrefs(viewer("desk.use", "tickets.view"))).toEqual([null, null]);
    switchDesk(false);
    try {
      expect(await hrefs(viewer("desk.use", "desk.approve", "orders.view_all"))).toEqual([page(s.theirs), page(web)]);
    } finally {
      switchDesk(true);
    }
  });

  it("counts what waits, as the queues do", async () => {
    const { opsQueueService } = await import("../../services/ops-queue.service");
    const before = (await service.counts(manager.actor))!;
    await prisma.refund.create({ data: { id: uuidv7(), paymentId: web.paymentId, orderItemId: web.itemId, provider: "fake_aed_card", idempotencyKey: `zz-list-${run}`, amountMinor: 100n, currency: "AED", status: "failed", reason: "zz_test" } });
    await prisma.cancellationRequest.create({ data: { id: uuidv7(), orderId: web.id, orderItemId: web.itemId, supplierBookingId: web.bookingId, kind: "exception", status: "exception_open", requestedVia: "customer" } });
    await prisma.bookingChangeRequest.create({ data: { id: uuidv7(), orderId: s.theirs.id, orderItemId: s.theirs.itemId, kind: "date", details: "Another day, please", requestedBy: colleague.id, dueAt: new Date(Date.now() + 3_600_000) } });
    const tomorrow = new Date(dateOf(dubaiToday()).getTime() + 86_400_000).toISOString().slice(0, 10);
    await travel(s.refused, tomorrow);
    await prisma.orderItem.update({ where: { id: s.refused.itemId }, data: { pickupHotelNameSnapshot: "Test Hotel" } });

    const after = (await service.counts(manager.actor))!;
    expect(after).toEqual({ refundsWaiting: before.refundsWaiting + 2, changeRequests: before.changeRequests + 1, tomorrowWithoutPickupTime: before.tomorrowWithoutPickupTime + 1 });
    expect((await opsQueueService.counts(viewer("orders.view_all"))).refunds).toBe(after.refundsWaiting);

    const rows = await find(manager.actor, { q: RUN });
    const text = (o: { reference: string }) => rows.find((r) => r.reference === o.reference)?.state.text;
    expect(text(web)).toBe("Cancellation asked");
    expect(text(s.theirs)).toBe("Change asked");
  });

  it("lists who sold on the Desk, by name, for people who see all", async () => {
    const sellers = await service.sellers(manager.actor);
    expect(sellers).toEqual(expect.arrayContaining([{ id: agent.id, name: "Fixture agent" }, { id: colleague.id, name: "Fixture colleague" }]));
    expect(sellers.some((x) => x.id === manager.id)).toBe(false);
    expect(sellers.map((x) => x.name)).toEqual(sellers.map((x) => x.name).sort((a, b) => a.localeCompare(b)));
    await expect(service.sellers(agent.actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the file is for a manager: the same rows, what the client paid, and four digits", async () => {
    for (const actor of [agent.actor, viewer("tickets.view", "orders.view_all")]) await expect(service.exportRows(actor, ALL)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const filters = { ...ALL, q: `${RUN}same`, page: 2 };
    const { rows, total } = await service.exportRows(manager.actor, filters);
    // Every page of the list in one file.
    expect([rows.length, total]).toEqual([27, 27]);
    const [one] = (await service.exportRows(manager.actor, { ...ALL, q: s.theirs.reference })).rows;
    const { leadPhone } = await prisma.order.findUniqueOrThrow({ where: { id: s.theirs.id }, select: { leadPhone: true } });
    const booking = await prisma.supplierBooking.findUniqueOrThrow({ where: { id: s.theirs.bookingId! }, select: { supplierBookingId: true } });
    expect(one).toMatchObject({ reference: s.theirs.reference, saleMinor: 45_000, currency: "AED", phoneLast4: leadPhone.slice(-4), operatorReference: booking.supplierBookingId, soldBy: "Fixture colleague" });
    expect(JSON.stringify(one)).not.toContain(leadPhone.slice(1));
  });

  it("stops the search after 60 in a minute, and never the list without one", async () => {
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    // This minute and the next, so the edge of a minute cannot pass between the two.
    await prisma.rateLimitBucket.createMany({ data: [0, 1].map((i) => ({ key: `bookings.search:${agent.id}`, windowStart: new Date(minute + i * 60_000), count: 60, expiresAt: new Date(minute + (i + 1) * 60_000) })) });
    await expect(find(agent.actor, { q: RUN })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect((await find(agent.actor)).length).toBeGreaterThan(0);
    expect((await find(colleague.actor, { q: RUN })).length).toBe(1);
  });
});
