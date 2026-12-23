import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { customerActor, SYSTEM_ACTOR } from "../../lib/actor";
import { audit } from "../../lib/audit";
import { sha256Hex } from "../../lib/crypto";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { log } from "../../lib/logger";
import { OPEN_LIMITS } from "../../payments/__tests__/_b3-harness";
import { FakeStripe, testConfig } from "../../payments/__tests__/_stripe-fake";
import { createGatewayRegistry } from "../../payments/registry";
import { StripeGateway } from "../../payments/stripe/stripe-gateway";
import type { DeskRefusalCode } from "../contracts";
import { deskRefusal } from "../desk-refusal";
import { clientName, deskLink, deskProduct, deskStaff, draftOf, retire, SERVICE_DATE, switchDesk, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";
import { testLimits } from "./_pay-link-fixtures";

/**
 * Pilot alerts of the Desk on Postgres (doc 31): one owner alert per commit, written with the
 * order or not at all, and the team's alerts about a payment link a client pressed in vain.
 *
 * The commit, its rows and the alert readers are real; Stripe is in memory and the supplier is
 * a stand-in. Nothing is sent. Synthetic people and amounts.
 */

/** Stops the transaction right after the alert row was written. */
const h = vi.hoisted(() => ({ stopAfterAlert: false, alertIds: [] as (string | null)[] }));
vi.mock("../../services/owner-alert", async (original) => {
  const real = await original<typeof import("../../services/owner-alert")>();
  return {
    ...real,
    queueDeskSaleAlertInTx: async (...args: Parameters<typeof real.queueDeskSaleAlertInTx>) => {
      const id = await real.queueDeskSaleAlertInTx(...args);
      h.alertIds.push(id);
      if (h.stopAfterAlert) throw new Error("zz stop");
      return id;
    },
  };
});

const run = runId();
const saved = { ...process.env };
const OWNER = `zz-owner-${run}@outlyy.test`;
const NET = 10_000;

let prisma: Awaited<ReturnType<typeof db>>;
let commitModule: typeof import("../desk-commit");
let alerts: typeof import("../desk-alerts");
let ownerAlerts: typeof import("../../services/owner-alert");
let agent: DeskStaff;
let manager: DeskStaff;
let product: DeskProduct;
let n = 10;
const fileIds: string[] = [];

function setOwner(address: string | undefined): void {
  if (address === undefined) delete process.env.OWNER_ALERT_EMAIL;
  else process.env.OWNER_ALERT_EMAIL = address;
  resetEnvCache();
}

/** A Desk of its own. `state` is what the outside world says. */
function world() {
  const now = () => new Date();
  const stripe = new StripeGateway({ config: testConfig({ rails: ["aed_card"] }), client: new FakeStripe(now), now });
  const state = { fundsMinor: 10_000_000n as bigint | null, paused: false, pilot: [agent.id, manager.id] };
  const desk = commitModule.createDeskCommit({
    enabled: () => true,
    linksEnabled: () => true,
    // Wide on purpose: other suites leave Desk payments behind.
    limits: async () => testLimits({ pilotStaffIds: state.pilot, maxDeskUncapturedHolds: 1_000_000, maxDeskRiskyPaymentsPer15Min: 1_000_000 }),
    gateways: createGatewayRegistry([stripe], { production: false }),
    bookable: async () => true,
    supplier: async (line) => ({ supplierId: uuidv7(), code: "zz-desk", environment: "test", accountId: line.supplierAccountId!, paused: state.paused, maxBookingNetMinor: 500_000, minFundsAfterMinor: 0, fundsMinor: state.fundsMinor }),
    queueFits: async () => true,
    exposureLimits: async () => OPEN_LIMITS,
    margin: {
      currentPolicy: async () => ({ version: 1, floorBps: 1_500 }) as never,
      evaluate: async () => ({ ok: true as const, snapshot: { policyVersion: 1, floorBps: 1_500, grossMarginBps: 2_000, costLines: [] } }),
    },
    returnUrl: () => "http://localhost:3000/pay",
    advance: async () => undefined,
    now,
  });
  const commit = (fileId: string, quoteId: string, by: DeskStaff = agent, over: { approveOwn?: boolean; payLinkId?: string } = {}) =>
    desk.commit({ actor: by.actor, fileId, quoteId, approveOwn: over.approveOwn ?? false, payLinkId: over.payLinkId ?? null });
  return { state, commit };
}

async function newFile(by: DeskStaff = agent): Promise<string> {
  const id = uuidv7();
  fileIds.push(id);
  await prisma.inquiry.create({
    data: { id, reference: `INQ-ZZ${id.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: clientName(run), leadPhone: syntheticPhone(run, n++), countryCode: "AE" },
  });
  await prisma.deskFile.create({ data: { inquiryId: id, createdBy: by.id, draft: draftOf(product) as unknown as Prisma.InputJsonValue } });
  return id;
}

/** A price check's quote, as `storedLineJson` writes it. */
async function quote(fileId: string, by: DeskStaff = agent, total = 20_000): Promise<string> {
  const id = uuidv7();
  const now = Date.now();
  await prisma.quote.create({
    data: {
      id,
      fingerprint: sha256Hex(`zz-desk-alert:${id}`),
      ownerKind: "staff",
      staffUserId: by.id,
      currency: "AED",
      totalMinor: BigInt(total),
      request: { deskFileId: fileId, draftHash: hash(), lines: [], currency: "AED", couponCode: null },
      createdAt: new Date(now),
      expiresAt: new Date(now + 15 * 60_000),
      lines: [
        {
          index: 0,
          productId: product.id,
          productVersion: 1,
          variantId: "std",
          mappingId: product.mappingId,
          approvedOfferHash: "zz-hash",
          supplierEnvironment: "test",
          supplierAccountId: "default",
          serviceDate: SERVICE_DATE,
          slotRef: "zz-slot@15:00",
          units: { adult: 2 },
          unitDefinitions: [{ unitId: "adult", label: "Adult", supplierUnit: "adult", price: { aed: 100, inr: 2_500 } }],
          addonIds: [],
          pickup: null,
          chargedMinor: String(total),
          discountAllocMinor: "0",
          taxAllocMinor: "0",
          supplierNetAedMinor: String(NET),
          supplierNetUsdMinor: "1400",
          margin: { policyVersion: 1, floorBps: 1_500, grossMarginBps: 2_000, costLines: [], fx: null },
          freeCancellationUntilUtc: null,
          nonRefundableAfterConfirm: true,
        },
      ],
    },
  });
  return id;
}

const hash = () => commitModule.draftHashOf(draftOf(product));
const alertOf = (orderId: string) => prisma.notification.findMany({ where: { dedupKey: `owner_alert:desk_sale:${orderId}` } });

describe.skipIf(!dbEnabled)("Desk pilot alerts", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchDesk(true);
    prisma = await db();
    commitModule = await import("../desk-commit");
    alerts = await import("../desk-alerts");
    ownerAlerts = await import("../../services/owner-alert");
    agent = await deskStaff(run, "alert-agent", ["desk_agent"]);
    manager = await deskStaff(run, "alert-manager", ["desk_approver"]);
    product = await deskProduct(run);
  });
  beforeEach(() => {
    h.stopAfterAlert = false;
    h.alertIds = [];
    setOwner(OWNER);
  });
  afterAll(async () => {
    if (prisma) {
      // Nothing of this suite may look open, or waiting to be sent, to another suite's job.
      await prisma.notification.deleteMany({ where: { recipient: OWNER } });
      await prisma.paymentSaga.updateMany({ where: { order: { sourceInquiryId: { in: fileIds } }, state: "session_created" }, data: { state: "failed" } });
      await prisma.order.updateMany({ where: { sourceInquiryId: { in: fileIds }, status: "pending_payment" }, data: { status: "payment_failed" } });
      await retire(run);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  describe("owner alert of a sale", () => {
    it("is queued with the order, once, also on a double press, and holds nothing about the client or the cost", async () => {
      const w = world();
      const fileId = await newFile();
      const quoteId = await quote(fileId);
      const [a, b] = await Promise.all([w.commit(fileId, quoteId), w.commit(fileId, quoteId)]);
      await w.commit(fileId, quoteId);
      expect(b.orderId).toBe(a.orderId);

      const rows = await alertOf(a.orderId);
      expect(rows).toMatchObject([{ event: "OWNER_ACTION_ALERT", channel: "email", recipient: OWNER, status: "queued", orderId: null, lockedUntil: null }]);
      expect(rows[0].payload).toEqual({
        operation: "desk.sale",
        orderId: a.orderId,
        orderReference: a.reference,
        total: "AED 200.00",
        soldThrough: "take_payment",
        sellerName: "Fixture alert-agent",
        approverName: null,
        openedAt: expect.any(String),
        adminUrl: expect.stringMatching(new RegExp(`/admin/bookings/${a.reference}$`)),
      });
      const lead = await prisma.inquiry.findUniqueOrThrow({ where: { id: fileId } });
      const stored = JSON.stringify(rows[0].payload);
      expect(stored).not.toContain(lead.leadName);
      expect(stored).not.toContain(lead.leadPhone);
    });

    it("names the manager who approved; a manager's own sale has no second person", async () => {
      const w = world();
      const approved = await newFile();
      const quoteId = await quote(approved, agent, 260_000);
      const facts = (await commitModule.readDeskQuote(prisma, quoteId))!;
      await prisma.deskSaleApproval.create({
        data: {
          id: uuidv7(),
          inquiryId: approved,
          quoteId,
          draftHash: facts.draftHash,
          currency: facts.currency,
          totalMinor: facts.totalMinor,
          totalAedMinor: facts.totalAedMinor,
          snapshot: commitModule.deskTermsOf(facts) as unknown as Prisma.InputJsonValue,
          approvedBy: manager.id,
          sessionId: manager.sessionId,
          approvedAt: new Date(),
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      const one = await w.commit(approved, quoteId);
      expect((await alertOf(one.orderId))[0].payload).toMatchObject({ total: "AED 2,600.00", sellerName: "Fixture alert-agent", approverName: "Fixture alert-manager" });

      const own = await newFile(manager);
      const two = await w.commit(own, await quote(own, manager, 260_000), manager, { approveOwn: true });
      expect((await alertOf(two.orderId))[0].payload).toMatchObject({ sellerName: "Fixture alert-manager", approverName: null });
    });

    it("a client's press on a link is told as a link", async () => {
      const w = world();
      const fileId = await newFile();
      const payLinkId = await deskLink(agent, fileId, { draftHash: hash() });
      const { orderId } = await w.commit(fileId, await quote(fileId), agent, { payLinkId });
      expect((await alertOf(orderId))[0].payload).toMatchObject({ soldThrough: "link", sellerName: "Fixture alert-agent" });
    });

    it("the order and its alert fall together", async () => {
      const w = world();
      const fileId = await newFile();
      h.stopAfterAlert = true;
      await expect(w.commit(fileId, await quote(fileId))).rejects.toThrow("zz stop");
      expect(h.alertIds).toEqual([expect.any(String)]);
      expect(await prisma.notification.count({ where: { id: h.alertIds[0]! } })).toBe(0);
      expect(await prisma.order.count({ where: { sourceInquiryId: fileId } })).toBe(0);
    });

    it.each([undefined, "not an address"])("without an address (%s) the sale goes through, with a warning that holds the order id only", async (address) => {
      const warn = vi.spyOn(log, "warn");
      setOwner(address);
      const fileId = await newFile();
      const { orderId } = await world().commit(fileId, await quote(fileId));
      expect(await alertOf(orderId)).toEqual([]);
      expect(warn.mock.calls.filter(([message]) => message === "desk.owner_alert_unset")).toEqual([["desk.owner_alert_unset", { orderId }]]);
      warn.mockRestore();
    });

    it("one that does not go out becomes an incident of that order", async () => {
      const fileId = await newFile();
      const { orderId, reference } = await world().commit(fileId, await quote(fileId));
      const late = new Date(Date.now() + ownerAlerts.OWNER_ALERT_LATE_MS + 60_000);
      const mine = (await ownerAlerts.ownerAlertIncidents(new Date(Date.now() - 3_600_000), late, 10_000)).filter((i) => i.orderId === orderId);
      expect(mine).toMatchObject([{ kind: "desk_owner_alert_failed", reason: "owner_alert_late", orderReference: reference, adminPath: `/admin/bookings/${reference}` }]);
    });
  });

  describe("payment link alerts", () => {
    const client = customerActor({ ipHash: "zz-ip", userAgent: "vitest" });
    const HOUR = 3_600_000;
    const incidentsOf = async (linkId: string, since = new Date(Date.now() - HOUR)) =>
      (await alerts.deskEventIncidents(since, new Date(Date.now() + 1_000), 10_000)).filter((i) => i.entityId === `desk_link:${linkId}`);

    it("a link that closed because price or seats changed", async () => {
      const fileId = await newFile();
      const closed = { closedAt: new Date(), tokenCiphertext: null };
      const linkId = await deskLink(agent, fileId, { ...closed, closeReason: "changed", changedTo: { totalMinor: 21_000, changes: [], at: new Date().toISOString() } });
      expect(await incidentsOf(linkId)).toMatchObject([{ kind: "desk_link_changed", entityKind: "crm_subject", reason: "desk_link_changed", orderId: null, adminPath: `/admin/desk/${fileId}` }]);
      expect(await incidentsOf(linkId, new Date(Date.now() + 500))).toEqual([]);

      const other = await deskLink(agent, await newFile(), { ...closed, closeReason: "cancelled", closedBy: agent.id });
      expect(await incidentsOf(other)).toEqual([]);
    });

    it("a commit refused for a reason of ours: one incident per link and reason, raised at the first press", async () => {
      const w = world();
      const fileId = await newFile();
      const payLinkId = await deskLink(agent, fileId, { draftHash: hash() });
      const press = async (code: DeskRefusalCode) => expect(w.commit(fileId, await quote(fileId), agent, { payLinkId })).rejects.toMatchObject({ code });

      w.state.fundsMinor = 0n;
      await press("wallet_low");
      const [first, ...rest] = await incidentsOf(payLinkId);
      expect(rest).toEqual([]);
      expect(first).toMatchObject({ kind: "desk_link_blocked", reason: "desk_link_wallet_low", adminPath: `/admin/desk/${fileId}` });

      await press("wallet_low");
      expect(await incidentsOf(payLinkId)).toEqual([first]);

      w.state.paused = true;
      await press("supplier_paused");
      w.state.pilot = [manager.id];
      await press("not_pilot_user");
      expect((await incidentsOf(payLinkId)).map((i) => i.reason).sort()).toEqual(["desk_link_not_pilot_user", "desk_link_supplier_paused", "desk_link_wallet_low"]);
      // The first press is before this window: a later one does not raise it again.
      expect((await incidentsOf(payLinkId, new Date(first.raisedAt.getTime() + 1))).map((i) => i.reason)).not.toContain("desk_link_wallet_low");
    });

    it("the price check's refusals are recorded for the link; a busy moment, a gone activity and other errors are not", async () => {
      const fileId = await newFile();
      const link = { id: await deskLink(agent, fileId), inquiryId: fileId };
      for (const error of [deskRefusal("supplier_unavailable"), deskRefusal("read_budget"), deskRefusal("no_seats"), deskRefusal("over_desk_limit"), new Error("zz")]) await alerts.recordLinkBlocked(link, error, client);
      expect(await prisma.auditLog.count({ where: { entityType: "desk_file", entityId: fileId } })).toBe(0);

      await alerts.recordLinkBlocked(link, deskRefusal("fx_missing"), client);
      await alerts.recordLinkBlocked(link, deskRefusal("fx_missing"), client);
      expect(await prisma.auditLog.findFirst({ where: { entityType: "desk_file", entityId: fileId } })).toMatchObject({ action: "desk.payment_refused", actorType: "customer", after: { code: "fx_missing", linkId: link.id, pressedBy: "client" } });
      expect(await incidentsOf(link.id)).toMatchObject([{ kind: "desk_link_blocked", reason: "desk_link_fx_missing" }]);
    });

    it("the seller or the approver behind the link lost the right: one incident; a cancel by staff and a refusal at the desk raise nothing", async () => {
      const fileId = await newFile();
      const linkId = await deskLink(agent, fileId);
      const history = { type: "desk_file", id: fileId };
      await audit(agent.actor, "desk.link_cancelled", history, { after: { linkId } });
      await audit(agent.actor, "desk.payment_refused", history, { after: { code: "wallet_low", quoteId: uuidv7() } });
      expect(await incidentsOf(linkId)).toEqual([]);

      await audit(SYSTEM_ACTOR, "desk.link_cancelled", history, { after: { linkId, cause: "issuer_cannot_sell", issuedBy: agent.id } });
      expect(await incidentsOf(linkId)).toMatchObject([{ kind: "desk_link_stopped", reason: "desk_link_issuer_cannot_sell", adminPath: `/admin/desk/${fileId}` }]);

      // The commit's own refusal and the close that follows it are one event.
      const other = await newFile();
      const approved = await deskLink(agent, other);
      await audit(agent.actor, "desk.payment_refused", { type: "desk_file", id: other }, { after: { code: "approval_ended", linkId: approved, pressedBy: "client" } });
      await audit(SYSTEM_ACTOR, "desk.link_cancelled", { type: "desk_file", id: other }, { after: { linkId: approved, cause: "approver_cannot_approve", issuedBy: agent.id } });
      expect(await incidentsOf(approved)).toMatchObject([{ kind: "desk_link_stopped", reason: "desk_link_approver_cannot_approve" }]);
    });
  });
});
