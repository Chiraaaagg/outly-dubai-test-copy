import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiRequest, assertDisposableDb, dbEnabled, params, runId } from "@/server/__tests__/helpers/fixtures";
import { setupCustomerFixtures, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { uuidv7 } from "@/server/lib/ids";
import { deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";
import { deskLink, deskStaff, type DeskStaff } from "./_desk-file-fixtures";

/**
 * Sales by agent, and the review list in pages, on the disposable database (doc 34 sections
 * 3.4 and 4.4). Each sale is AED 450; the limit stored on it is AED 800. Every seller belongs to
 * this run, so their figures are exact whatever else the database holds. Synthetic people only.
 */

const run = runId();
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let summary: typeof import("../desk-sales-summary.service").deskSalesSummaryService;
let review: typeof import("../desk-review.service").deskReviewService;
let seller: DeskStaff;
let gone: DeskStaff;
let pager: DeskStaff;
let manager: DeskStaff;

/** Long ago, so no other suite sells on it. */
const DAY = { from: "2024-03-10", to: "2024-03-10" };
const NOON = new Date("2024-03-10T08:00:00.000Z");

interface SaleSpec extends Partial<DeskSaleOptions> {
  by: DeskStaff;
  at?: Date;
  kind?: "direct" | "approved";
  viaLink?: boolean;
  /** Sold in rupees at 25 to the dirham, with this AED value stored. */
  inrAsAed?: bigint;
}

/** What lets the item be booked: one row, as the payment writes it. */
async function authorise(s: DeskSale, spec: SaleSpec): Promise<string> {
  const id = uuidv7();
  const money = spec.inrAsAed
    ? ({ sellCurrency: "INR", sellMinor: 1_125_000n, listMinor: 1_125_000n, orderTotalMinor: 1_125_000n, orderTotalAedMinor: spec.inrAsAed, fxInrPerAed: "25", fxVersion: 1 } as const)
    : ({ sellCurrency: "AED", sellMinor: 45_000n, listMinor: 45_000n, orderTotalMinor: 45_000n, orderTotalAedMinor: 45_000n } as const);
  const payLinkId = spec.viaLink ? await deskLink(spec.by, s.fileId, { totalMinor: 45_000n, totalAedMinor: 45_000n, approvalFromMinor: 80_000n }) : null;
  await prisma.staffBookingAuthorisation.create({
    data: {
      id,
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
      payLinkId,
      preparedBy: spec.by.id,
      authorisedBy: spec.by.id,
      sessionId: spec.by.sessionId,
      approvalFromMinor: 80_000n,
      intakeExpiresAt: new Date(Date.now() + 600_000),
      requestHash: "zz-request",
      ...money,
    },
  });
  return id;
}

async function sale(label: string, n: number, spec: SaleSpec): Promise<DeskSale> {
  const { by, at = NOON, kind = "direct", viaLink: _link, inrAsAed, ...over } = spec;
  const s = await deskSale(prisma, run, fx, { label, n, createdBy: by.id, ticket: false, ...over });
  const captured = (over.capturedMinor ?? 45_000n) > 0n;
  await prisma.payment.update({ where: { id: s.paymentId }, data: { authorizedAt: at, capturedAt: captured ? at : null } });
  if (inrAsAed) await prisma.order.update({ where: { id: s.id }, data: { currency: "INR", subtotalInr: 1_125_000n, totalInr: 1_125_000n } });
  await authorise(s, spec);
  await prisma.deskSaleReview.create({ data: { orderId: s.id, kind } });
  return s;
}

describe.skipIf(!dbEnabled)("Desk sales in numbers", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    summary = (await import("../desk-sales-summary.service")).deskSalesSummaryService;
    review = (await import("../desk-review.service")).deskReviewService;
    seller = await deskStaff(run, "seller", ["desk_agent"]);
    gone = await deskStaff(run, "gone", ["desk_agent"]);
    pager = await deskStaff(run, "pager", ["desk_agent"]);
    manager = await deskStaff(run, "manager", ["desk_approver"]);
  });

  afterAll(async () => {
    // Authorisations are append-only and name their order and staff: access is taken away, the rows stay.
    if (prisma) await prisma.adminUser.updateMany({ where: { email: { startsWith: `zz-sec-${run}-` } }, data: { status: "suspended" } });
  });

  it("counts a sale once, on the Dubai day it was paid, at its stored AED value", async () => {
    const twice = await sale("twice", 10, { by: seller });
    await sale("link", 11, { by: seller, viaLink: true });
    await sale("rupees", 12, { by: seller, inrAsAed: 46_000n });
    await sale("cancelled", 13, { by: seller, bookingState: "cancelled" });
    const partly = await sale("partly", 14, { by: seller });
    await sale("late", 15, { by: seller, at: new Date("2024-03-10T19:59:59.000Z") });
    // Midnight in Dubai: the next day.
    await sale("next-day", 16, { by: seller, at: new Date("2024-03-10T20:00:00.000Z") });
    await sale("hold", 17, { by: seller, capturedMinor: 0n, orderStatus: "pending_payment", bookingState: null });
    await sale("colleague", 18, { by: gone });

    // A second authorisation on the same order carries the same order total.
    await prisma.staffBookingAuthorisation.updateMany({ where: { orderId: twice.id }, data: { revokedAt: new Date(), revokeReason: "zz_test" } });
    await authorise(twice, { by: seller });
    await prisma.payment.update({ where: { id: partly.paymentId }, data: { refundedMinor: 10_000n, status: "partially_refunded" } });
    await prisma.adminUser.update({ where: { id: gone.id }, data: { status: "suspended" } });
    await review.markReviewed(manager.actor, twice.id);

    const { rows, all } = await summary.byAgent(manager.actor, DAY);
    expect(rows.find((r) => r.staffId === seller.id)).toEqual({
      staffId: seller.id,
      name: "Fixture seller",
      sales: 6,
      valueAedMinor: 5 * 45_000 + 46_000,
      byQr: 5,
      byLink: 1,
      cancelled: 2,
      cancelledAedMinor: 90_000,
      notReviewed: 5,
    });
    // Switched off, and still there by name.
    expect(rows.find((r) => r.staffId === gone.id)).toMatchObject({ name: "Fixture gone", sales: 1, valueAedMinor: 45_000 });
    for (const key of ["sales", "valueAedMinor", "byQr", "byLink", "cancelled", "cancelledAedMinor", "notReviewed"] as const) expect(all[key]).toBe(rows.reduce((n, r) => n + r[key], 0));

    const next = await summary.byAgent(manager.actor, { from: "2024-03-11", to: "2024-03-11" });
    expect(next.rows.find((r) => r.staffId === seller.id)).toMatchObject({ sales: 1 });
  });

  it("the link behind Not yet reviewed opens exactly those sales", async () => {
    const open = await review.salesPage(manager.actor, { reviewed: false, range: DAY, soldBy: seller.id });
    expect(open).toMatchObject({ total: 5, page: 1, pageSize: 25 });
    expect(open.rows).toHaveLength(5);
    expect(open.rows.every((r) => r.soldBy === "Fixture seller" && r.reviewed === null)).toBe(true);
    expect(await review.salesPage(manager.actor, { reviewed: true, range: DAY, soldBy: seller.id })).toMatchObject({ total: 1 });
    // Without dates: also the next day's sale and the card that is approved but not charged.
    expect(await review.salesPage(manager.actor, { reviewed: false, soldBy: seller.id })).toMatchObject({ total: 7 });
  });

  it("keeps the review order and the split mark across pages", async () => {
    const made: { id: string; approved: boolean; minute: number }[] = [];
    for (let i = 0; i < 27; i++) {
      const approved = i % 3 === 0;
      // The two oldest went to one phone: one ends on each page.
      const s = await sale(`page-${i}`, 20 + Math.max(1, i), { by: pager, at: new Date(NOON.getTime() + i * 60_000), kind: approved ? "approved" : "direct" });
      made.push({ id: s.id, approved, minute: i });
    }
    const expected = [...made].sort((a, b) => Number(a.approved) - Number(b.approved) || b.minute - a.minute).map((s) => s.id);
    const page = (n: number) => review.salesPage(manager.actor, { reviewed: false, soldBy: pager.id, page: n });
    const [first, second] = [await page(1), await page(2)];
    expect(first).toMatchObject({ total: 27, page: 1 });
    expect([...first.rows, ...second.rows].map((r) => r.orderId)).toEqual(expected);
    expect(second.rows.map((r) => r.orderId)).toEqual([made[3].id, made[0].id]);
    // Past the end: the last page, never an empty one.
    expect(await page(99)).toMatchObject({ page: 2, total: 27 });

    const marked = [...first.rows, ...second.rows].filter((r) => r.split).map((r) => r.orderId);
    expect(marked.sort()).toEqual([made[0].id, made[1].id].sort());
  }, 180_000);

  it("gives a manager the file of these bookings, writes that down, and refuses everyone else", async () => {
    const { GET } = await import("@/app/admin/(console)/bookings/export/route");
    // Every sale of the fixture travels on this day.
    const get = (cookie?: string) => GET(apiRequest(`/admin/bookings/export?from=2030-01-15&to=2030-01-15&by=${pager.id}`, { cookie }), params({}));
    expect((await get()).status).toBe(401);
    expect((await get(pager.cookie)).status).toBe(403);

    const res = await get(manager.cookie);
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines).toHaveLength(28);
    expect(lines.slice(1).every((l) => l.includes(",Desk,2030-01-15,") && l.includes(",450.00,AED,") && l.includes("Fixture pager"))).toBe(true);
    expect(lines.join()).not.toMatch(/\+9199|@outlyy\.test|300\.00/);

    const written = await prisma.auditLog.findMany({ where: { action: "bookings.exported", actorId: { in: [manager.id, pager.id] } } });
    expect(written.map((a) => [a.actorId, a.after])).toEqual([
      [manager.id, { filters: { from: "2030-01-15", to: "2030-01-15", state: "all", source: "all", soldBy: pager.id, noPickupTime: false, searched: false }, rows: 27 }],
    ]);
  });

  it("names everyone who has a sale, also after their account was switched off", async () => {
    const sellers = await summary.sellers(manager.actor);
    expect(sellers).toEqual(expect.arrayContaining([{ id: seller.id, name: "Fixture seller" }, { id: gone.id, name: "Fixture gone" }]));
    expect(sellers.map((s) => s.id)).not.toContain(manager.id);
  });

  it("refuses an agent, a range that is too long, and treats a malformed seller as nobody", async () => {
    const refused = { code: "FORBIDDEN" };
    await expect(summary.byAgent(seller.actor, DAY)).rejects.toMatchObject(refused);
    await expect(summary.sellers(seller.actor)).rejects.toMatchObject(refused);
    await expect(review.salesPage(seller.actor, { reviewed: false })).rejects.toMatchObject(refused);
    await expect(summary.byAgent(manager.actor, { from: "2024-01-01", to: "2024-06-01" })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await review.salesPage(manager.actor, { reviewed: false, soldBy: "x' OR 1=1" })).toMatchObject({ rows: [], total: 0 });
    expect(await review.salesPage(manager.actor, { reviewed: false, soldBy: uuidv7() })).toMatchObject({ rows: [], total: 0 });
  });
});
