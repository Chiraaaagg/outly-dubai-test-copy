import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { DESK_APPROVAL_TTL_MS } from "../contracts";
import type { DeskFile } from "@prisma/client";
import { auditActions, clientName, deskLink, deskOrder, deskProduct, deskStaff, draftOf, retire, staffQuote, switchDesk, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";

/**
 * The life of an approval (doc 31 §2.8, §2.18) and the handover of a booking (§2.11).
 *
 * The rows, locks and triggers are real. The quote facts, the comparison and the sale gates
 * belong to `desk-commit.ts` and have their own tests; here they are stand-ins, so a test
 * decides what a quote says. A price is the only term that moves.
 */

const h = vi.hoisted(() => ({
  facts: new Map<string, Record<string, unknown>>(),
  gates: vi.fn(async (_input: { purpose: string; chargedStaffId: string }) => {}),
  daily: vi.fn(async (_tx: unknown, _input: { staffId: string }) => {}),
  lockStaff: vi.fn(async (_tx: unknown, _staffId: string) => {}),
}));
vi.mock("../desk-commit", async (original) => {
  const total = (t: unknown) => (t as { total: string }).total;
  const diff = (a: unknown, b: unknown) => (total(a) === total(b) ? [] : [{ field: "total", from: total(a), to: total(b) }]);
  return {
    ...(await original<typeof import("../desk-commit")>()),
    readDeskQuote: async (_db: unknown, id: string) => h.facts.get(id) ?? null,
    deskTermsOf: (q: { totalMinor: bigint }) => ({ total: String(q.totalMinor) }),
    diffDeskTerms: diff,
    sameDeskTerms: (a: unknown, b: unknown) => diff(a, b).length === 0,
    deskGates: h.gates,
    assertDailyLimit: h.daily,
    lockStaffUser: h.lockStaff,
  };
});
vi.mock("../desk-limits", async (original) => ({ ...(await original<typeof import("../desk-limits")>()), readDeskLimits: async () => ({}) }));

const run = runId();
const saved = { ...process.env };
let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("../desk-file.service").deskFileService;
let approvals: typeof import("../desk-approval.service").deskApprovalService;
let handover: typeof import("../desk-handover.service").deskHandoverService;
let draftHashOf: typeof import("../desk-commit").draftHashOf;
let agent: DeskStaff;
let colleague: DeskStaff;
let manager: DeskStaff;
let product: DeskProduct;
let n = 40;

async function newFile(by: DeskStaff = agent): Promise<string> {
  const { fileId } = await files.create(by.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), idempotencyKey: `zz-${uuidv7()}` });
  await files.updateDraft(by.actor, fileId, draftOf(product));
  return fileId;
}
/** A price check: a stored quote of the file's draft with this total. */
async function check(fileId: string, totalMinor = 260_000n, over: Record<string, unknown> = {}): Promise<string> {
  const draftHash = draftHashOf(draftOf(product));
  const quoteId = await staffQuote(agent.id, fileId, draftHash, totalMinor);
  h.facts.set(quoteId, { quoteId, fileId, draftHash, status: "active", expiresAt: new Date(Date.now() + 15 * 60_000), currency: "AED", totalMinor, totalAedMinor: totalMinor, netAedMinor: 100_000n, ...over });
  return quoteId;
}
const fileRow = (id: string): Promise<DeskFile> => prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: id } });
const approvalRows = (id: string) => prisma.deskSaleApproval.findMany({ where: { inquiryId: id }, orderBy: { approvedAt: "asc" } });

describe.skipIf(!dbEnabled)("Desk approval and handover", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchDesk(true);
    prisma = await db();
    files = (await import("../desk-file.service")).deskFileService;
    approvals = (await import("../desk-approval.service")).deskApprovalService;
    handover = (await import("../desk-handover.service")).deskHandoverService;
    ({ draftHashOf } = await import("../desk-commit"));
    agent = await deskStaff(run, "appr-agent", ["agent", "desk_agent"]);
    colleague = await deskStaff(run, "appr-colleague", ["desk_agent"]);
    manager = await deskStaff(run, "appr-manager", ["desk_approver"]);
    product = await deskProduct(run);
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterAll(async () => {
    if (!prisma) return;
    await retire(run);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  describe("approval", () => {
    it("asks, approves and stores who, when and for what; makes no order or payment", async () => {
      const id = await newFile();
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      const before = Date.now();
      const { approvalId, expiresAt } = await approvals.approve(manager.actor, id, quote);

      expect(await approvalRows(id)).toMatchObject([{ id: approvalId, quoteId: quote, totalMinor: 260_000n, currency: "AED", snapshot: { total: "260000" }, approvedBy: manager.id, sessionId: manager.sessionId, selfApproved: false, changeReviewedAt: null, usedOrderId: null }]);
      expect(Date.parse(expiresAt) - before).toBeGreaterThanOrEqual(DESK_APPROVAL_TTL_MS - 5_000);
      expect(Date.parse(expiresAt) - before).toBeLessThanOrEqual(DESK_APPROVAL_TTL_MS + 60_000);
      const { deskApprovalState } = await import("../desk-access");
      expect((await deskApprovalState(prisma, await fileRow(id))).live?.id).toBe(approvalId);
      expect((await deskApprovalState(prisma, await fileRow(id), new Date(Date.parse(expiresAt) + 1))).live).toBeNull();
      // The gates run once, against the day of the person who asked.
      expect(h.gates).toHaveBeenCalledTimes(1);
      expect(h.gates.mock.calls[0][0]).toMatchObject({ purpose: "approve", chargedStaffId: agent.id });
      expect(h.daily.mock.calls[0][1]).toMatchObject({ staffId: agent.id });
      expect(await prisma.order.count({ where: { sourceInquiryId: id } })).toBe(0);
      expect((await auditActions(id)).slice(-2)).toEqual(["desk.approval_requested", "desk.sale_approved"]);
    });

    it("two managers' presses, or one press twice, give one approval", async () => {
      const id = await newFile();
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      const [a, b] = await Promise.all([approvals.approve(manager.actor, id, quote), approvals.approve(manager.actor, id, quote)]);
      expect(b.approvalId).toBe(a.approvalId);
      expect(await approvalRows(id)).toHaveLength(1);
    });

    it("an agent cannot approve or review, and a stranger cannot ask", async () => {
      const id = await newFile();
      const quote = await check(id);
      await expect(approvals.request(colleague.actor, id, quote)).rejects.toMatchObject({ code: "not_your_file" });
      await approvals.request(agent.actor, id, quote);
      await expect(approvals.approve(agent.actor, id, quote)).rejects.toMatchObject({ status: 403 });
      await expect(approvals.reviewChange(agent.actor, id, quote)).rejects.toMatchObject({ status: 403 });
      expect(await approvalRows(id)).toHaveLength(0);
    });

    it("a change since the request must be reviewed, however often the price is checked again", async () => {
      const id = await newFile();
      const asked = await check(id);
      await approvals.request(agent.actor, id, asked);
      const dearer = await check(id, 280_000n);
      await expect(approvals.approve(manager.actor, id, dearer)).rejects.toMatchObject({ code: "change_not_reviewed" });
      // A reload is another check of the same dearer price. It is still a change against what the agent told the client.
      const reloaded = await check(id, 280_000n);
      await expect(approvals.approve(manager.actor, id, reloaded)).rejects.toMatchObject({ code: "change_not_reviewed" });
      // Asking again while the request is open does not move the frozen terms either.
      await approvals.request(agent.actor, id, reloaded);
      expect((await fileRow(id)).approvalBaseline).toEqual({ total: "260000" });

      await approvals.reviewChange(manager.actor, id, reloaded);
      expect(await fileRow(id)).toMatchObject({ approvalBaseline: { total: "280000" }, changeReviewedQuoteId: reloaded, changeReviewedBy: manager.id });
      // Reviewed is not the same as "anything goes": another price needs another review.
      await expect(approvals.approve(manager.actor, id, await check(id, 300_000n))).rejects.toMatchObject({ code: "change_not_reviewed" });
      await approvals.approve(manager.actor, id, reloaded);
      expect((await approvalRows(id))[0].changeReviewedAt).not.toBeNull();
    });

    it("refuses a quote of another file or draft, an ended one, and a sale the gates refuse", async () => {
      const id = await newFile();
      const elsewhere = await check(await newFile());
      await expect(approvals.request(agent.actor, id, elsewhere)).rejects.toMatchObject({ code: "quote_mismatch" });
      await expect(approvals.request(agent.actor, id, await check(id, 260_000n, { draftHash: "zz-other" }))).rejects.toMatchObject({ code: "quote_mismatch" });
      await expect(approvals.request(agent.actor, id, await check(id, 260_000n, { expiresAt: new Date(Date.now() - 1) }))).rejects.toMatchObject({ code: "quote_expired" });
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      const { deskRefusal } = await import("../desk-refusal");
      h.gates.mockRejectedValueOnce(deskRefusal("over_cost_limit"));
      await expect(approvals.approve(manager.actor, id, quote)).rejects.toMatchObject({ code: "over_cost_limit" });
      h.daily.mockRejectedValueOnce(deskRefusal("over_daily_limit"));
      await expect(approvals.approve(manager.actor, id, quote)).rejects.toMatchObject({ code: "over_daily_limit" });
      expect(await approvalRows(id)).toHaveLength(0);
    });

    it("ends with an edit or a withdrawal, and can be asked for again", async () => {
      const id = await newFile();
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      await approvals.approve(manager.actor, id, quote);
      // An agent takes back a request, not a manager's yes.
      await expect(approvals.withdraw(agent.actor, id)).rejects.toMatchObject({ status: 403 });
      await approvals.withdraw(manager.actor, id);
      await expect(approvals.withdraw(manager.actor, id)).rejects.toMatchObject({ code: "approval_ended" });
      await expect(approvals.approve(manager.actor, id, quote)).rejects.toMatchObject({ code: "approval_ended" });

      await approvals.request(agent.actor, id, quote);
      await approvals.approve(manager.actor, id, quote);
      await files.updateDraft(agent.actor, id, draftOf(product, { units: { adult: 3 } }));
      expect((await approvalRows(id)).map((a) => a.withdrawnBy)).toEqual([manager.id, agent.id]);
      expect((await fileRow(id)).approvalRequestedAt).toBeNull();
    });

    it("a request is withdrawn by the agent who sent it", async () => {
      const id = await newFile();
      await approvals.request(agent.actor, id, await check(id));
      await approvals.withdraw(agent.actor, id);
      expect(await fileRow(id)).toMatchObject({ approvalRequestedAt: null, approvalBaseline: null });
    });

    it("after the terms moved, a new request replaces an approval that covers nothing", async () => {
      const id = await newFile();
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      await approvals.approve(manager.actor, id, quote);
      // The same terms: the approval still covers them, so nothing is asked.
      await approvals.request(agent.actor, id, await check(id));
      expect((await approvalRows(id))[0].withdrawnAt).toBeNull();
      const dearer = await check(id, 280_000n);
      await approvals.request(agent.actor, id, dearer);
      expect((await approvalRows(id))[0].withdrawnAt).not.toBeNull();
      await approvals.approve(manager.actor, id, dearer);
      expect(await approvalRows(id)).toHaveLength(2);
    });

    it("nothing is asked or approved while a payment or link is open, or after payment", async () => {
      const id = await newFile();
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      const link = await deskLink(agent, id);
      await expect(approvals.approve(manager.actor, id, quote)).rejects.toMatchObject({ code: "draft_locked" });
      await prisma.deskPayLink.update({ where: { id: link }, data: { closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" } });
      const order = await deskOrder(run, id, "pending_payment");
      await expect(approvals.approve(manager.actor, id, quote)).rejects.toMatchObject({ code: "draft_locked" });
      await expect(approvals.request(agent.actor, id, quote)).rejects.toMatchObject({ code: "draft_locked" });
      for (const [status, code] of [["paid", "cancel_too_late"], ["confirmed", "already_sold"], ["completed", "already_sold"]] as const) {
        await prisma.order.update({ where: { id: order }, data: { status, paidAt: new Date() } });
        await expect(approvals.approve(manager.actor, id, quote)).rejects.toMatchObject({ code });
        await expect(approvals.request(agent.actor, id, quote)).rejects.toMatchObject({ code });
      }
    });

    it("a manager who sent their own sale approves it, and the row says so", async () => {
      const id = await newFile(manager);
      const quote = await check(id);
      await approvals.request(manager.actor, id, quote);
      await approvals.approve(manager.actor, id, quote);
      expect(await approvalRows(id)).toMatchObject([{ selfApproved: true, approvedBy: manager.id }]);
    });
  });

  describe("handover", () => {
    const holders = (id: string) => prisma.deskFileHandler.findMany({ where: { inquiryId: id, removedAt: null }, select: { staffUserId: true, addedBy: true } });

    it("lists only colleagues who can work on the Desk", async () => {
      const suspended = await deskStaff(run, "appr-suspended", ["desk_agent"], { status: "suspended" });
      const noCode = await deskStaff(run, "appr-nototp", ["desk_agent"], { totpEnabled: false });
      const elsewhere = await deskStaff(run, "appr-ops", ["ops"]);
      const id = await newFile();
      const list = await handover.colleagues(agent.actor, id);
      const ids = list.map((c) => c.id);
      expect(ids).toEqual(expect.arrayContaining([colleague.id, manager.id]));
      for (const s of [agent, suspended, noCode, elsewhere]) expect(ids).not.toContain(s.id);
      expect(list.find((c) => c.id === manager.id)?.manager).toBe(true);
      expect(list.find((c) => c.id === colleague.id)?.manager).toBe(false);
      for (const s of [suspended, noCode, elsewhere]) await expect(handover.handOver(agent.actor, id, s.id)).rejects.toMatchObject({ status: 422 });
    });

    it("is given by the holder or a manager, never taken, and is logged", async () => {
      const id = await newFile();
      await expect(handover.handOver(colleague.actor, id, colleague.id)).rejects.toMatchObject({ status: 409 });
      await expect(handover.handOver(colleague.actor, id, manager.id)).rejects.toMatchObject({ code: "not_your_file" });
      await handover.handOver(agent.actor, id, colleague.id);
      expect(await holders(id)).toEqual([{ staffUserId: colleague.id, addedBy: agent.id }]);
      // The colleague works on it now; the agent still sees it but may not pass it on.
      await files.updateDraft(colleague.actor, id, draftOf(product, { units: { adult: 1 } }));
      await expect(handover.handOver(agent.actor, id, manager.id)).rejects.toMatchObject({ code: "not_your_file" });
      await expect(handover.handOver(manager.actor, id, manager.id)).rejects.toMatchObject({ status: 409 });
      await handover.handOver(manager.actor, id, agent.id);
      await handover.handOver(manager.actor, id, agent.id);
      expect(await holders(id)).toEqual([{ staffUserId: agent.id, addedBy: manager.id }]);
      // Whoever only held it has no access once it is handed on.
      await expect(files.updateDraft(colleague.actor, id, draftOf(product))).rejects.toMatchObject({ code: "not_your_file" });
      expect((await auditActions(id)).filter((a) => a === "desk.handed_over")).toHaveLength(2);
    });

    it("leaves an open link, payment and approval as they are", async () => {
      const id = await newFile();
      const quote = await check(id);
      await approvals.request(agent.actor, id, quote);
      await approvals.approve(manager.actor, id, quote);
      const link = await deskLink(agent, id);
      const order = await deskOrder(run, id, "pending_payment");
      await handover.handOver(agent.actor, id, colleague.id);
      expect((await approvalRows(id))[0].withdrawnAt).toBeNull();
      expect((await prisma.deskPayLink.findUniqueOrThrow({ where: { id: link } })).closedAt).toBeNull();
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order } })).status).toBe("pending_payment");
      expect((await prisma.inquiry.findUniqueOrThrow({ where: { id } })).assignedAgentId).toBe(agent.id);
    });
  });
});
