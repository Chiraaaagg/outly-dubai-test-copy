import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertDisposableDb, createStaff, dbEnabled, runId, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { setupCustomerFixtures, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { uuidv7 } from "@/server/lib/ids";
import { deskActor, deskSale, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";

/**
 * "Sales to review" on the disposable database (doc 31 §2.18, row "Review
 * list"): every Desk order with an approved card once, the split mark, a
 * review that changes nothing else, and no access for an agent. Each sale is
 * AED 450; the limit stored on it is AED 800. Synthetic people and amounts.
 */

const run = runId();
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let review: typeof import("../desk-review.service").deskReviewService;
let agent: StaffFixture;
let manager: StaffFixture;
const mine = new Set<string>();

/** Midday in Dubai today, so that two sales never fall on two days. */
const NOON = new Date(`${new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10)}T08:00:00.000Z`);

async function sale(label: string, phoneN: number, kind: "direct" | "approved" | "self_approved", over: Partial<DeskSaleOptions> = {}): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n: phoneN, createdBy: agent.id, ...over });
  mine.add(s.id);
  const captured = (over.capturedMinor ?? 45_000n) > 0n;
  await prisma.payment.update({ where: { id: s.paymentId }, data: { authorizedAt: captured ? NOON : null, capturedAt: captured ? NOON : null } });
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
      sellCurrency: "AED",
      sellMinor: 45_000n,
      listMinor: 45_000n,
      floorMinor: 1n,
      marginBps: 3_000,
      marginPolicyVersion: 1,
      basis: "gateway",
      paymentId: s.paymentId,
      preparedBy: agent.id,
      authorisedBy: agent.id,
      sessionId: agent.sessionId,
      orderTotalMinor: 45_000n,
      orderTotalAedMinor: 45_000n,
      approvalFromMinor: 80_000n,
      intakeExpiresAt: new Date(Date.now() + 600_000),
      requestHash: "zz-request",
    },
  });
  await prisma.deskSaleReview.create({ data: { orderId: s.id, kind } });
  return s;
}
const boss = () => deskActor(manager, "desk_approver");
const list = async (reviewed: boolean) => (await review.sales(boss(), { reviewed })).filter((r) => mine.has(r.orderId));

describe.skipIf(!dbEnabled)("Sales to review", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    review = (await import("../desk-review.service")).deskReviewService;
    agent = await createStaff(run, "agent", ["desk_agent"]);
    manager = await createStaff(run, "manager", ["desk_approver"]);
  });

  afterAll(async () => {
    // Authorisations are append-only and name their order and staff: access is taken away, the rows stay.
    if (prisma) await prisma.adminUser.updateMany({ where: { email: { startsWith: `zz-sec-${run}-` } }, data: { status: "suspended" } });
  });

  it("lists each paid sale once, marks a split, and leaves everything but the review as it was", async () => {
    const approved = await sale("approved", 60, "approved");
    const first = await sale("first", 61, "direct");
    const second = await sale("second", 61, "direct");
    await sale("unpaid", 62, "direct", { capturedMinor: 0n, orderStatus: "pending_payment", bookingState: null, ticket: false });

    const rows = await list(false);
    expect(rows.map((r) => r.orderId).sort()).toEqual([approved.id, first.id, second.id].sort());
    // Nobody else saw the two direct sales: they come first.
    expect(rows.map((r) => r.kind)).toEqual(["direct", "direct", "approved"]);
    expect(Object.fromEntries(rows.map((r) => [r.orderId, r.split]))).toEqual({ [approved.id]: false, [first.id]: true, [second.id]: true });
    expect(rows[0]).toMatchObject({ soldBy: "Fixture agent", totalMinor: 45_000, currency: "AED", reviewed: null });

    const state = () =>
      Promise.all([
        prisma.order.findUniqueOrThrow({ where: { id: first.id } }),
        prisma.payment.findUniqueOrThrow({ where: { id: first.paymentId } }),
        prisma.paymentSaga.findUniqueOrThrow({ where: { id: first.sagaId } }),
        prisma.supplierBooking.findUniqueOrThrow({ where: { id: first.bookingId! } }),
      ]);
    const before = await state();
    await review.markReviewed(boss(), first.id, " Checked with the agent ");
    await review.markReviewed(boss(), first.id, "Second press");
    expect(await state()).toEqual(before);

    const [done] = await list(true);
    expect(done).toMatchObject({ orderId: first.id, split: true, reviewed: { by: "Fixture manager", note: "Checked with the agent" } });
    expect((await list(false)).map((r) => r.orderId)).not.toContain(first.id);
    const audits = await prisma.auditLog.findMany({ where: { action: "desk.sale_reviewed", entityType: "desk_file", entityId: first.fileId } });
    expect(audits.map((a) => a.after)).toEqual([{ orderId: first.id, split: true, noted: true }]);
  });

  it("refuses an agent, and an order that is not a paid Desk sale", async () => {
    const [row] = await list(false);
    const me = deskActor(agent, "desk_agent");
    await expect(review.sales(me, { reviewed: false })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(review.markReviewed(me, row.orderId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(review.markReviewed(boss(), uuidv7())).rejects.toMatchObject({ code: "file_not_found" });
  });

  it("leaves the cost out for someone without the permission", async () => {
    const actor = boss();
    const rows = await review.sales({ ...actor, permissions: new Set([...actor.permissions].filter((p) => p !== "desk.costs.view")) }, { reviewed: false });
    expect(rows.every((r) => r.cost === null)).toBe(true);
  });
});
