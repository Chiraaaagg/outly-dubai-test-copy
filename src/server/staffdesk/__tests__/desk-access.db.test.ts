import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/app/admin/_actions/result";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { ROLE_PERMISSIONS } from "../../lib/permissions";
import type { DeskActor } from "../contracts";
import { clientName, deskLink, deskProduct, deskStaff, draftOf, retire, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";
import { linkOrder, linkQuote, switchLinks } from "./_pay-link-fixtures";

/**
 * Who gets in (doc 31 §2.11, §2.18 "Access"). The real Desk actions behind a real session
 * row: a session that ended, a person without an authenticator and an agent without the
 * Desk are all stopped before anything is read or written. Then the file rule: asking for
 * an approval or taking a payment on a colleague's booking keeps it open to that person.
 * Only the cookie jar is a stand-in. Synthetic people and amounts.
 */

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));

const run = runId();
const saved = { ...process.env };
let prisma: Awaited<ReturnType<typeof db>>;
let actions: Record<string, (...args: unknown[]) => Promise<ActionResult<unknown>>>;
let files: typeof import("../desk-file.service").deskFileService;
let approvals: typeof import("../desk-approval.service").deskApprovalService;
let contact: typeof import("../desk-contact.service").deskContactService;
let handover: typeof import("../desk-handover.service").deskHandoverService;
let status: typeof import("../desk-status.service").deskStatusService;
let draftHashOf: typeof import("../desk-commit").draftHashOf;
let maker: DeskStaff;
let product: DeskProduct;
let n = 10;

async function newFile(by: DeskStaff = maker): Promise<string> {
  const { fileId } = await files.create(by.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), idempotencyKey: `zz-${uuidv7()}` });
  await files.updateDraft(by.actor, fileId, draftOf(product));
  return fileId;
}

/** The browser of this person: nothing but their session cookie. */
async function signIn(staff: DeskStaff | null): Promise<void> {
  const { sessionCookieName } = await import("../../lib/session");
  jar.cookies.clear();
  if (staff) jar.cookies.set(sessionCookieName(), staff.token);
}

/** Every Desk action on this file, with arguments it accepts, so only the person can be the reason for a refusal. */
function everyAction(fileId: string): Record<string, unknown[]> {
  const other = uuidv7();
  const client = { name: clientName(run), phoneE164: syntheticPhone(run, 99), email: `zz-${run}@outlyy.test` };
  const offer = { productId: product.id, variantId: "std" };
  const press = { fileId, idempotencyKey: `zz-${uuidv7()}` };
  return {
    createBooking: [{ ...client, idempotencyKey: `zz-${uuidv7()}` }],
    openLead: [fileId],
    leadForPhone: [client.phoneE164],
    searchLeads: [run],
    updateClient: [fileId, client],
    updateDraft: [fileId, { lines: [] }],
    moveToManual: [fileId, "No seats"],
    colleagues: [fileId],
    handOver: [fileId, maker.id],
    searchOffers: ["zz"],
    getOffer: [offer],
    startTimes: [{ ...offer, serviceDate: "2030-01-15" }],
    pickupHotels: [offer, "zz"],
    checkPrice: [fileId],
    requestApproval: [fileId, other],
    refreshForApproval: [fileId],
    reviewChange: [fileId, other],
    approve: [fileId, other],
    withdrawApproval: [fileId],
    sendEmailCode: [fileId],
    checkEmailCode: [fileId, "4821"],
    giveTicketMyself: [fileId],
    useEmail: [fileId],
    ticketChatOpened: [fileId],
    resendTicket: [fileId],
    changeTicketEmail: [fileId, client.email],
    takePayment: [{ fileId, quoteId: other }],
    cancelPayment: [fileId],
    sendPaymentLink: [{ ...press, quoteId: other }],
    cancelLink: [fileId],
    replaceLink: [press],
    linkCopied: [fileId],
    closeDeskOrder: [other, "123456"],
    deskList: [],
    deskFile: [fileId],
    deskStatus: [fileId],
    deskSellStop: [],
    deskUnread: [],
    deskSales: [{ reviewed: false }],
    markReviewed: [other, "zz"],
  };
}

/** What each action answered: its name with the refusal code, or "let in". */
async function answers(fileId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [name, args] of Object.entries(everyAction(fileId))) {
    const answer = await actions[name](...args);
    out[name] = answer.ok ? "let in" : answer.code;
  }
  return out;
}
const allWith = (code: string) => Object.fromEntries(Object.keys(actions).map((name) => [name, code]));

/** The stored state of a file that any Desk step would change. */
async function stored(fileId: string) {
  return {
    file: await prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: fileId } }),
    lead: await prisma.inquiry.findUniqueOrThrow({ where: { id: fileId } }),
    audits: await prisma.auditLog.count({ where: { entityType: "desk_file", entityId: fileId } }),
    handlers: await prisma.deskFileHandler.count({ where: { inquiryId: fileId } }),
    tried: await prisma.inquiry.count({ where: { leadPhone: syntheticPhone(run, 99) } }),
  };
}

describe.skipIf(!dbEnabled)("Desk access", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchLinks(true);
    prisma = await db();
    actions = (await import("@/app/admin/_actions/desk")) as unknown as typeof actions;
    files = (await import("../desk-file.service")).deskFileService;
    approvals = (await import("../desk-approval.service")).deskApprovalService;
    contact = (await import("../desk-contact.service")).deskContactService;
    handover = (await import("../desk-handover.service")).deskHandoverService;
    status = (await import("../desk-status.service")).deskStatusService;
    ({ draftHashOf } = await import("../desk-commit"));
    maker = await deskStaff(run, "acc-maker", ["desk_agent"]);
    product = await deskProduct(run);
  });
  beforeEach(() => jar.cookies.clear());
  afterAll(async () => {
    if (prisma) await retire(run);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  describe("the session", () => {
    it.each([
      ["revoked", { revokedAt: new Date() }],
      // The cookie is still valid for hours here: the stored row alone decides.
      ["expired", { expiresAt: new Date(Date.now() - 1_000) }],
    ])("%s: every Desk action refuses it, and nothing is written", async (label, ended) => {
      const staff = await deskStaff(run, `acc-${label}`, ["desk_approver"]);
      const fileId = await newFile(staff);
      await signIn(staff);
      // The same cookie works until the session ends.
      expect(await actions.deskStatus(fileId)).toMatchObject({ ok: true });

      await prisma.adminSession.update({ where: { id: staff.sessionId }, data: ended });
      const before = await stored(fileId);
      expect(await answers(fileId)).toEqual(allWith("UNAUTHORIZED"));
      expect(await stored(fileId)).toEqual(before);
    });

    it("no cookie at all is refused the same way", async () => {
      const fileId = await newFile();
      await signIn(null);
      expect(await answers(fileId)).toEqual(allWith("UNAUTHORIZED"));
    });
  });

  it("a person without a set-up authenticator is refused by every action, whatever their role", async () => {
    const staff = await deskStaff(run, "acc-no-totp", ["desk_approver"]);
    const fileId = await newFile(staff);
    await signIn(staff);
    expect(await actions.deskStatus(fileId)).toMatchObject({ ok: true });

    await prisma.adminUser.update({ where: { id: staff.id }, data: { totpEnabled: false } });
    const before = await stored(fileId);
    expect(await answers(fileId)).toEqual(allWith("FORBIDDEN"));
    expect(await stored(fileId)).toEqual(before);
  });

  describe("an agent without a Desk role", () => {
    /** Someone who made a booking while they had the Desk, so being its preparer is not what stops them. */
    async function formerSeller(label: string) {
      const staff = await deskStaff(run, label, ["agent", "desk_agent"]);
      const fileId = await newFile(staff);
      await prisma.adminUserRole.deleteMany({ where: { adminUserId: staff.id, role: { code: "desk_agent" } } });
      const actor: DeskActor = { ...staff.actor, roles: ["agent"], permissions: new Set(ROLE_PERMISSIONS.agent) };
      return { staff, fileId, actor };
    }

    it("is refused by every action, also on a booking they made", async () => {
      const { staff, fileId } = await formerSeller("acc-plain");
      await signIn(staff);
      const before = await stored(fileId);
      expect(await answers(fileId)).toEqual(allWith("FORBIDDEN"));
      expect(await stored(fileId)).toEqual(before);
    });

    it("is refused by the services themselves, when an action forgets to ask", async () => {
      const { fileId, actor } = await formerSeller("acc-direct");
      const { deskCheckoutService: checkout } = await import("../desk-checkout.service");
      const { deskDeliveryService: delivery } = await import("../desk-delivery.service");
      const { deskPayLinkService: links } = await import("../desk-pay-link.service");
      const { deskQuoteService: quotes } = await import("../desk-quote.service");
      const { deskReviewService: review } = await import("../desk-review.service");
      const { deskSearchService: search } = await import("../desk-search.service");
      const quoteId = uuidv7();
      const idempotencyKey = `zz-${uuidv7()}`;
      const calls: Record<string, () => Promise<unknown>> = {
        create: () => files.create(actor, { name: clientName(run), phoneE164: syntheticPhone(run, 99), idempotencyKey }),
        openLead: () => files.openLead(actor, fileId),
        searchLeads: () => files.searchLeads(actor, run),
        updateDraft: () => files.updateDraft(actor, fileId, { lines: [] }),
        colleagues: () => handover.colleagues(actor, fileId),
        handOver: () => handover.handOver(actor, fileId, maker.id),
        offers: () => search.offers(actor, "zz"),
        price: () => quotes.price(actor, fileId),
        request: () => approvals.request(actor, fileId, quoteId),
        approve: () => approvals.approve(actor, fileId, quoteId),
        giveMyself: () => contact.giveMyself(actor, fileId),
        takePayment: () => checkout.start(actor, { fileId, quoteId }),
        cancelPayment: () => checkout.cancelPayment(actor, fileId),
        issueLink: () => links.issue(actor, { fileId, quoteId, idempotencyKey }),
        cancelLink: () => links.cancel(actor, fileId),
        list: () => status.list(actor),
        view: () => status.view(actor, fileId),
        poll: () => status.status(actor, fileId),
        resend: () => delivery.resend(actor, fileId),
        sales: () => review.sales(actor, { reviewed: false }),
      };
      const before = await stored(fileId);
      const got: Record<string, unknown> = {};
      for (const [name, call] of Object.entries(calls)) got[name] = await call().then(() => "let in", (e: { status?: number }) => e.status);
      expect(got).toEqual(Object.fromEntries(Object.keys(calls).map((name) => [name, 403])));
      expect(await stored(fileId)).toEqual(before);
    });
  });

  describe("a colleague's booking", () => {
    /** Sees it in the list, opens it, follows it and can work on it. */
    async function expectOpen(who: DeskStaff, fileId: string) {
      expect((await status.list(who.actor)).map((r) => r.id)).toContain(fileId);
      expect((await status.view(who.actor, fileId)).id).toBe(fileId);
      await expect(status.status(who.actor, fileId)).resolves.toBeDefined();
      await expect(contact.giveMyself(who.actor, fileId)).resolves.toBeUndefined();
    }
    async function expectClosed(who: DeskStaff, fileId: string) {
      expect((await status.list(who.actor)).map((r) => r.id)).not.toContain(fileId);
      for (const call of [() => status.view(who.actor, fileId), () => status.status(who.actor, fileId), () => contact.giveMyself(who.actor, fileId)]) {
        await expect(call()).rejects.toMatchObject({ code: "not_your_file" });
      }
    }

    it("stays open to the person who asked for its approval, after it is handed on", async () => {
      const [asker, holder, next, stranger] = [
        await deskStaff(run, "acc-asker", ["desk_agent"]),
        await deskStaff(run, "acc-holder", ["desk_agent"]),
        await deskStaff(run, "acc-next", ["desk_agent"]),
        await deskStaff(run, "acc-stranger", ["desk_agent"]),
      ];
      const fileId = await newFile();
      await handover.handOver(maker.actor, fileId, holder.id);
      await handover.handOver(holder.actor, fileId, asker.id);
      const { quoteId } = await linkQuote(asker.id, fileId, product, { draftHash: draftHashOf(draftOf(product)), adultAed: 1_300 });
      await approvals.request(asker.actor, fileId, quoteId);
      await handover.handOver(asker.actor, fileId, next.id);

      await expectOpen(asker, fileId);
      // Held it too, and asked for nothing: having had it is not enough.
      await expectClosed(holder, fileId);
      await expectClosed(stranger, fileId);
    });

    it("stays open to the person who took a payment on it, also when that payment failed", async () => {
      const [seller, holder, next, stranger] = [
        await deskStaff(run, "acc-seller", ["desk_agent"]),
        await deskStaff(run, "acc-holder2", ["desk_agent"]),
        await deskStaff(run, "acc-next2", ["desk_agent"]),
        await deskStaff(run, "acc-stranger2", ["desk_agent"]),
      ];
      const fileId = await newFile();
      await handover.handOver(maker.actor, fileId, holder.id);
      await handover.handOver(holder.actor, fileId, seller.id);
      const { quoteId } = await linkQuote(seller.id, fileId, product, { draftHash: draftHashOf(draftOf(product)) });
      const linkId = await deskLink(seller, fileId);
      const { orderId } = await linkOrder(run, { staff: seller, product, fileId, linkId, quoteId, saga: "failed" });
      // Ended with nothing paid, so no later suite finds an open payment or link.
      await prisma.order.update({ where: { id: orderId }, data: { status: "payment_failed" } });
      await prisma.deskPayLink.update({ where: { id: linkId }, data: { closedAt: new Date(), closeReason: "cancelled", closedBy: seller.id } });
      await handover.handOver(seller.actor, fileId, next.id);

      await expectOpen(seller, fileId);
      await expectClosed(holder, fileId);
      await expectClosed(stranger, fileId);
    });
  });

  it("the list of actions above holds every one, so a new action cannot be left out", () => {
    expect(Object.keys(everyAction(uuidv7())).sort()).toEqual(Object.keys(actions).sort());
  });
});
