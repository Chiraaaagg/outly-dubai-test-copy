import type { OrderStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, syntheticPhone, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { guestSession, instantOrder, setupCustomerFixtures, type CustomerFixtures, type InstantOrder } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, makeInquiry, makeOrder, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { uuidv7 } from "@/server/lib/ids";
import type { DeskActor, DeskLineDraft } from "../contracts";
import { cleanupDeskSales, deskActor, deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";

/**
 * What the client booked before, and the same activity on the same date (doc 34 §3.2, §4.2),
 * on the disposable database: which orders count, whose they are, and what a person who may
 * not open a booking is told about it. Each test has its own client number. Synthetic data.
 */

const run = runId();
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let historyFor: typeof import("../desk-history").historyFor;
let agent: StaffFixture;
let colleague: StaffFixture;
let manager: StaffFixture;
const sales: DeskSale[] = [];
const files: string[] = [];
let n = 10;
let day = 0;

const DATE = "2030-01-15";
const title = (label: string) => `zz-sec-${run} instant ${label}`;
const me = () => deskActor(agent, "desk_agent");
const boss = () => deskActor(manager, "desk_approver");
/** An agent who may also open the bookings page. */
const withBookings = (): DeskActor => ({ ...me(), permissions: new Set([...me().permissions, "orders.view_all" as const]) });

const line = (over: Partial<DeskLineDraft> = {}): DeskLineDraft => ({ productId: fx.product.id, variantId: "std", mappingId: uuidv7(), serviceDate: DATE, slotRef: null, units: { adult: 2 }, pickup: null, ...over });

/** A new client: a number of their own and the booking file on screen. */
async function client(): Promise<{ phone: string; fileId: string }> {
  const phone = syntheticPhone(run, n++);
  const lead = await makeInquiry(run, { leadPhone: phone, product: fx.product, label: `file-${n}` });
  await prisma.deskFile.create({ data: { inquiryId: lead.id, createdBy: agent.id, deliveryChoice: "by_staff" } });
  files.push(lead.id);
  return { phone, fileId: lead.id };
}
/** Puts the order under the client's number, each one placed a day after the one before. */
const give = (id: string, phone: string, status?: OrderStatus) =>
  prisma.order.update({ where: { id }, data: { leadPhone: phone, placedAt: new Date(Date.UTC(2026, 0, ++day)), ...(status ? { status } : {}) } });

async function sold(phone: string, label: string, over: Partial<DeskSaleOptions> & { status?: OrderStatus } = {}): Promise<DeskSale> {
  const { status, ...o } = over;
  const s = await deskSale(prisma, run, fx, { label, n: 9, createdBy: agent.id, ticket: false, ...o });
  sales.push(s);
  await give(s.id, phone, status);
  return s;
}
async function web(phone: string, label: string): Promise<InstantOrder> {
  const guest = await guestSession(prisma, fx);
  const o = await instantOrder(prisma, run, fx, { label, owner: { kind: "guest", guestSessionId: guest.id }, sagaState: "fulfilled", capturedMinor: 45_000n, bookingState: "confirmed", orderStatus: "confirmed" });
  await give(o.id, phone);
  return o;
}
async function manual(phone: string, label: string): Promise<{ id: string; reference: string }> {
  const o = await makeOrder(run, { leadPhone: phone, label });
  await prisma.orderItem.create({
    data: {
      id: uuidv7(),
      orderId: o.id,
      productId: fx.product.id,
      titleSnapshot: title(label),
      tierSnapshot: fx.product.tier,
      slugSnapshot: fx.product.slug,
      kindSnapshot: "activity",
      confirmationSnapshot: "manual",
      fulfilmentModeSnapshot: "inquiry",
      freeCancellationHoursSnapshot: 24,
      durationMinutesSnapshot: 120,
      serviceDate: new Date(`${DATE}T00:00:00.000Z`),
      pax: { adult: 2 },
      unitInr: 777_700n,
      unitAed: 31_100n,
      totalInr: 777_700n,
      totalAed: 31_100n,
    },
  });
  await give(o.id, phone);
  return o;
}
const same = async (actor: DeskActor, c: { phone: string; fileId: string }, lines = [line()]) => (await historyFor(actor, { ...c, lines })).same;
const history = async (actor: DeskActor, c: { phone: string; fileId: string }, lines = [line()]) => (await historyFor(actor, { ...c, lines })).history;

describe.skipIf(!dbEnabled)("Client history", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    ({ historyFor } = await import("../desk-history"));
    agent = await createStaff(run, "agent", ["desk_agent"]);
    colleague = await createStaff(run, "colleague", ["desk_agent"]);
    manager = await createStaff(run, "manager", ["desk_approver"]);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!prisma) return;
    await cleanupDeskSales(prisma, fx, sales);
    await prisma.deskFile.deleteMany({ where: { inquiryId: { in: files } } });
    await cleanupBusinessRows(run);
    await cleanupPeople(run);
  });

  it("a new client has no history", async () => {
    expect(await historyFor(me(), { ...(await client()), lines: [line()] })).toEqual({ history: null, same: null });
  });

  it("counts paid orders of every kind by phone, and names the last one", async () => {
    const c = await client();
    await web(c.phone, "h-web");
    await manual(c.phone, "h-manual");
    const last = await sold(c.phone, "h-desk");
    // None of these was booked.
    await sold(c.phone, "h-unpaid", { orderStatus: "pending_payment", capturedMinor: 0n, bookingState: null });
    await sold(c.phone, "h-failed", { status: "payment_failed", capturedMinor: 0n, bookingState: null });
    await sold(c.phone, "h-refunded", { status: "refunded", bookingState: "rejected" });
    // Another client's.
    await web(syntheticPhone(run, 98), "h-other");
    expect(await history(me(), c)).toEqual({ count: 3, last: { title: title("h-desk"), date: DATE, href: `/admin/desk/${last.fileId}` } });
  });

  it("a booking cancelled later was booked, and still counts", async () => {
    const c = await client();
    await sold(c.phone, "h-cancelled", { bookingState: "cancelled" });
    expect(await history(me(), c)).toMatchObject({ count: 1 });
  });

  it("leaves out the file's own order and whatever came after it", async () => {
    const c = await client();
    await web(c.phone, "o-before");
    const own = await sold(c.phone, "o-own");
    await web(c.phone, "o-after");
    expect(await history(me(), { phone: c.phone, fileId: own.fileId }, [])).toMatchObject({ count: 1, last: { title: title("o-before") } });
  });

  it("links the last booking only for someone who may open it", async () => {
    const c = await client();
    const s = await sold(c.phone, "l-desk", { createdBy: colleague.id });
    const href = async (actor: DeskActor) => (await history(actor, c))?.last.href;
    expect(await href(me())).toBeNull();
    expect(await href(deskActor(colleague, "desk_agent"))).toBe(`/admin/desk/${s.fileId}`);
    expect(await href(boss())).toBe(`/admin/desk/${s.fileId}`);
    expect(await href(withBookings())).toBe(`/admin/bookings/${s.reference}`);

    const w = await web(c.phone, "l-web");
    expect(await href(boss())).toBeNull();
    expect(await href(withBookings())).toBe(`/admin/bookings/${w.reference}`);
  });

  it("warns about the same activity on the same date, with the reference only for someone who may open it", async () => {
    const c = await client();
    const s = await sold(c.phone, "s-desk", { createdBy: colleague.id });
    expect(await same(me(), c)).toEqual({ reference: null });
    expect(await same(boss(), c)).toEqual({ reference: s.reference });
    expect(await same(withBookings(), c)).toEqual({ reference: s.reference });
    // Another date, another activity, no date yet, a broken product id, and a paid file.
    for (const lines of [[line({ serviceDate: "2030-01-16" })], [line({ productId: uuidv7() })], [line({ serviceDate: null })], [line({ productId: "nope" })], []]) {
      expect(await same(boss(), c, lines)).toBeNull();
    }
    // Nor the file's own order.
    expect(await same(boss(), { phone: c.phone, fileId: s.fileId })).toBeNull();
  });

  it("finds it on an order without a lead", async () => {
    const c = await client();
    const m = await manual(c.phone, "s-manual");
    expect(await same(withBookings(), c)).toEqual({ reference: m.reference });
  });

  it("does not warn about an activity the client no longer holds", async () => {
    const c = await client();
    await sold(c.phone, "g-cancelled", { bookingState: "cancelled" });
    await sold(c.phone, "g-failed", { status: "payment_failed", capturedMinor: 0n, bookingState: null });
    await sold(c.phone, "g-refunded", { status: "refunded", bookingState: "rejected" });
    const item = await sold(c.phone, "g-item");
    await prisma.orderItem.update({ where: { id: item.itemId }, data: { status: "rejected" } });
    expect(await same(boss(), c)).toBeNull();
    // A payment still open does warn: the client may be paying it now.
    const open = await sold(c.phone, "g-open", { orderStatus: "pending_payment", capturedMinor: 0n, bookingState: null });
    expect(await same(boss(), c)).toEqual({ reference: open.reference });
  });

  it("an order without a phone, or an erased client's, belongs to nobody", async () => {
    const c = await client();
    for (const phone of ["", "erased"]) {
      await web(phone, `e-${phone || "none"}`);
      expect(await historyFor(boss(), { fileId: c.fileId, phone, lines: [line()] })).toEqual({ history: null, same: null });
    }
  });
});
