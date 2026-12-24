import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { setupCustomerFixtures, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { fakeConfig, fakeEnv, fieldCode } from "@/server/crm/__tests__/_memory-store";
import { resetEnvCache } from "@/server/lib/env";
import { addVoucher, cleanupDeskSales, deskActor, deskSale, testEmail, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";

/**
 * A Desk sale in the CRM, on the disposable database (doc 31 §2.13, §2.18
 * "CRM and delivery" and "Bitrix never blocks", push side): the order reaches
 * its lead's deal before the supplier confirms it, one deal per sale, no
 * margin, and a CRM that is missing or broken changes nothing for the booking.
 * Nothing is sent: the outbox rows are the end of this suite.
 */

const run = runId();
const HOST = `crm-desk-${run}.bitrix24.test`;
const saved = { ...process.env };
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let agent: StaffFixture;
let load: typeof import("@/server/crm/crm.snapshot").loadSubjectState;
let outbox: typeof import("@/server/crm/crm.outbox");
let mapDeal: typeof import("@/server/crm/crm.mapping").mapDeal;
const sales: DeskSale[] = [];
let n = 0;

async function sale(label: string, over: Partial<DeskSaleOptions> = {}): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n: 60 + n++, createdBy: agent.id, ...over });
  sales.push(s);
  return s;
}
const rows = (entityId: string) => prisma.crmOutbox.findMany({ where: { portal: HOST, entityId }, orderBy: { version: "asc" } });

describe.skipIf(!dbEnabled)("Desk orders in the CRM", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    for (const [k, v] of Object.entries(fakeEnv({ APP_ENV: "development", CRM_BITRIX_PORTAL_HOST: HOST }))) if (v !== undefined) process.env[k] = String(v);
    process.env.CRM_SYNC_ENABLED = "true";
    resetEnvCache();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    agent = await createStaff(run, "crm-agent", ["desk_agent"]);
    load = (await import("@/server/crm/crm.snapshot")).loadSubjectState;
    outbox = await import("@/server/crm/crm.outbox");
    mapDeal = (await import("@/server/crm/crm.mapping")).mapDeal;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (prisma) {
      await prisma.crmOutbox.deleteMany({ where: { portal: HOST } });
      await prisma.crmLink.deleteMany({ where: { portal: HOST } });
      await prisma.crmPortalState.deleteMany({ where: { portal: HOST } });
      await cleanupDeskSales(prisma, fx, sales);
      await cleanupBusinessRows(run);
      await cleanupPeople(run);
    }
    process.env = { ...saved };
    resetEnvCache();
  });

  it("paid and not confirmed yet: on the lead's deal, waiting for its ticket, not won, margin empty", async () => {
    const s = await sale("paid", { orderStatus: "paid", bookingState: null });
    expect((await prisma.inquiry.findUniqueOrThrow({ where: { id: s.fileId } })).convertedOrderId).toBeNull();
    const state = await load({ type: "inquiry", id: s.fileId });
    expect(state.order).toMatchObject({ reference: s.reference, status: "paid", capturedMinor: 45_000n, marginAedMinor: null });
    expect(state.order!.items).toMatchObject([{ needsDocument: true, documentReady: false }]);
    // The order holds no address until it is checked; the deal keeps the one on the lead.
    expect(state.contact?.email).toBe(testEmail(run, "paid"));

    const cfg = fakeConfig({ CRM_BITRIX_PORTAL_HOST: HOST });
    const deal = mapDeal(state, cfg);
    if (!deal.visible) throw new Error("the deal should be visible");
    expect(deal.stage).toBe("paid_awaiting_supplier");
    expect(deal.fields[fieldCode("margin")]).toBe("");
    expect(deal.fields[fieldCode("ticket_status")]).toBe("pending");
    expect(JSON.stringify(deal.fields)).not.toMatch(/walk-?in/i);
  });

  it("the ticket counts once its file is ready", async () => {
    const s = await sale("ready", { ticket: false });
    expect((await load({ type: "inquiry", id: s.fileId })).order!.items[0]).toMatchObject({ needsDocument: true, documentReady: false });
    await addVoucher(prisma, s);
    expect((await load({ type: "inquiry", id: s.fileId })).order!.items[0]).toMatchObject({ needsDocument: true, documentReady: true });
  });

  it("an attempt nobody paid for leaves the deal where the lead is", async () => {
    const s = await sale("declined", { orderStatus: "pending_payment", capturedMinor: 0n, bookingState: null });
    await prisma.payment.update({ where: { id: s.paymentId }, data: { status: "failed", authorizedAt: null } });
    await prisma.order.update({ where: { id: s.id }, data: { status: "payment_failed" } });
    expect((await load({ type: "inquiry", id: s.fileId })).order).toBeNull();
  });

  it("an order of another kind that names the lead is not taken for a Desk order", async () => {
    const s = await sale("other", { orderStatus: "paid", bookingState: null });
    await prisma.orderItem.update({ where: { id: s.itemId }, data: { fulfilmentOrigin: "instant_checkout" } });
    expect((await load({ type: "inquiry", id: s.fileId })).order).toBeNull();
  });

  it("a payment change queues the lead's own deal, never a second one for the order", async () => {
    const s = await sale("subject", { orderStatus: "paid", bookingState: null });
    expect(await prisma.$transaction((tx) => outbox.enqueueCrmSyncForOrders(tx, [s.id]))).toBe(1);
    expect(await rows(s.fileId)).toHaveLength(1);
    expect(await rows(s.id)).toEqual([]);
  });

  it("a consent change by the order's checked address reaches the lead's deal before confirmation", async () => {
    const checked = testEmail(run, "consent-checked");
    const s = await sale("consent", { checkedEmail: checked, orderStatus: "paid", bookingState: null });
    // The lead's own address differs, so only the order can match.
    await prisma.inquiry.update({ where: { id: s.fileId }, data: { leadEmail: testEmail(run, "consent-typed") } });
    await prisma.$transaction((tx) => outbox.enqueueCrmSync(tx, [{ type: "inquiry", id: s.fileId }]));
    expect(await prisma.$transaction((tx) => outbox.enqueueCrmSyncForContact(tx, { email: checked }))).toBe(1);
    expect(await rows(s.fileId)).toHaveLength(2);
  });

  describe("the CRM never blocks", () => {
    it("a broken push rolls back alone: the change to the sale commits", async () => {
      const s = await sale("broken", { orderStatus: "paid", bookingState: null });
      await prisma.$transaction(async (tx) => {
        await tx.order.update({ where: { id: s.id }, data: { status: "confirmed" } });
        expect(await outbox.enqueueCrmSyncForOrders(tx, [s.id], { environment: "development", portal: "NOT A HOST" })).toBe(0);
      });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("confirmed");
      expect(await rows(s.fileId)).toEqual([]);
    });

    it("no CRM at all: a new address is still saved", async () => {
      const s = await sale("none");
      process.env.CRM_BITRIX_PORTAL_HOST = "";
      resetEnvCache();
      try {
        const { deskDeliveryService } = await import("../desk-delivery.service");
        await deskDeliveryService.changeEmail(deskActor(agent, "desk_agent"), s.fileId, testEmail(run, "none-new"));
      } finally {
        process.env.CRM_BITRIX_PORTAL_HOST = HOST;
        resetEnvCache();
      }
      expect((await prisma.inquiry.findUniqueOrThrow({ where: { id: s.fileId } })).leadEmail).toBe(testEmail(run, "none-new"));
      expect(await rows(s.fileId)).toEqual([]);
    });

    it("a push waiting for half an hour is one alert while the sync is on, and none while it is off", async () => {
      const { deskEventIncidents } = await import("../desk-alerts");
      const s = await sale("waiting");
      await prisma.$transaction((tx) => outbox.enqueueCrmSync(tx, [{ type: "inquiry", id: s.fileId }]));
      const mine = async (minutes: number) => {
        const now = new Date(Date.now() + minutes * 60_000);
        return (await deskEventIncidents(new Date(now.getTime() - 15 * 60_000), now)).filter((i) => i.entityId === `inquiry:${s.fileId}`);
      };
      expect(await mine(20)).toEqual([]);
      expect(await mine(31)).toMatchObject([{ kind: "desk_crm_pending", entityKind: "crm_subject", adminPath: `/admin/desk/${s.fileId}` }]);
      process.env.CRM_SYNC_ENABLED = "false";
      resetEnvCache();
      try {
        expect(await mine(31)).toEqual([]);
      } finally {
        process.env.CRM_SYNC_ENABLED = "true";
        resetEnvCache();
      }
    });
  });
});
