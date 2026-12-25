import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { forbiddenKeys, setupCustomerFixtures, sha, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "@/server/lib/env";
import { uuidv7 } from "@/server/lib/ids";
import { SYSTEM_ACTOR } from "@/server/lib/actor";
import { AFTER_TICKET_LINE_DEFAULT, AFTER_TICKET_LINE_KEY, CHANGE_LINE_CHAT } from "@/lib/ticket-lines";
import { addVoucher, cleanupDeskSales, deskActor, deskSale, markChecked, testEmail, type DeskSale, type DeskSaleOptions } from "./_delivery-fixtures";

/**
 * Giving the ticket to the client, on the disposable database (doc 31 §2.18,
 * rows "Ticket delivery" and "Ticket at the desk"; §2.20 alerts): what is
 * offered and when, no email of any kind to an unchecked address, exactly one
 * ticket email once the address is checked, the corrected address, the resend
 * limit, and the alert reads. The email provider is a spy.
 */

const run = runId();
const saved = { ...process.env };
type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let delivery: typeof import("../desk-delivery.service").deskDeliveryService;
let notifications: typeof import("@/server/services/notification.service").notificationService;
let agent: StaffFixture;
let colleague: StaffFixture;
let manager: StaffFixture;
const sales: DeskSale[] = [];
const sent: { to: string; subject: string; text: string }[] = [];
let n = 0;

async function sale(label: string, over: Partial<DeskSaleOptions> = {}): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n: 20 + n++, createdBy: agent.id, ...over });
  sales.push(s);
  return s;
}
const me = () => deskActor(agent, "desk_agent");
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);
const mailRows = (s: DeskSale) => prisma.notification.findMany({ where: { OR: [{ orderId: s.id }, { inquiryId: s.fileId }], channel: "email" }, orderBy: { createdAt: "asc" } });
const mailTo = (address: string) => sent.filter((m) => m.to === address);

describe.skipIf(!dbEnabled)("Desk ticket delivery", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = "@outlyy.test";
    process.env.PAYMENT_RECEIVED_EMAIL_ENABLED = "true";
    delete process.env.RESEND_API_KEY;
    resetEnvCache();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    delivery = (await import("../desk-delivery.service")).deskDeliveryService;
    notifications = (await import("@/server/services/notification.service")).notificationService;
    const { emailAdapter } = await import("@/server/notifications/email.adapter");
    vi.spyOn(emailAdapter, "send").mockImplementation((async (msg: { to: string; subject: string; text: string }, opts?: { idempotencyKey: string }) => {
      sent.push(msg);
      return { kind: "sent", providerId: `fake-${opts?.idempotencyKey}` };
    }) as never);
    agent = await createStaff(run, "agent", ["desk_agent"]);
    colleague = await createStaff(run, "colleague", ["desk_agent"]);
    manager = await createStaff(run, "manager", ["desk_approver"]);
  });

  afterEach(() => {
    sent.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = { ...saved };
    resetEnvCache();
    if (!prisma) return;
    await cleanupDeskSales(prisma, fx, sales);
    await cleanupBusinessRows(run);
    await cleanupPeople(run);
  });

  describe("what is offered", () => {
    it("the operator's file and the chat, with no email on the order; nothing about cost", async () => {
      const s = await sale("offer");
      const view = await delivery.ticket(me(), s.fileId);
      expect(view).toMatchObject({ documents: [{ id: s.docId, kind: "voucher", label: "Voucher", href: `/api/tickets/documents/${s.docId}` }], openedAt: null, chatOpenedAt: null, emailedAt: null });
      const text = new URL(view!.chatHref!).searchParams.get("text")!;
      expect(text).toContain("at 3:00 pm");
      expect(text).toContain(s.reference);
      expect(text).not.toMatch(/https?:|AED|INR|₹/);
      expect(forbiddenKeys(view)).toEqual([]);
    });

    it("the message ends with the change line and the line stored in Settings; a bad stored line is left out", async () => {
      const s = await sale("closing-line");
      const { settingsRepo } = await import("@/server/repositories/settings.repo");
      const before = await prisma.setting.findUnique({ where: { key: AFTER_TICKET_LINE_KEY } });
      const ending = async () => new URL((await delivery.ticket(me(), s.fileId))!.chatHref!).searchParams.get("text")!.split("\n\n")[1];
      try {
        await prisma.setting.deleteMany({ where: { key: AFTER_TICKET_LINE_KEY } });
        settingsRepo.invalidate(AFTER_TICKET_LINE_KEY);
        expect(await ending()).toBe(`${CHANGE_LINE_CHAT} ${AFTER_TICKET_LINE_DEFAULT}`);
        for (const [line, shown] of [["Synthetic line.", " Synthetic line."], ["", ""], ["See https://example.test", ""]]) {
          await settingsRepo.set(AFTER_TICKET_LINE_KEY, { line });
          expect(await ending()).toBe(`${CHANGE_LINE_CHAT}${shown}`);
        }
      } finally {
        await prisma.setting.deleteMany({ where: { key: AFTER_TICKET_LINE_KEY } });
        if (before) await prisma.setting.create({ data: { key: before.key, value: before.value as object, updatedBy: before.updatedBy } });
        settingsRepo.invalidate(AFTER_TICKET_LINE_KEY);
      }
    });

    it("nothing before the ticket is ready, and nothing once the booking is cancelled", async () => {
      const waiting = await sale("waiting", { ticket: false });
      expect(await delivery.ticket(me(), waiting.fileId)).toBeNull();
      expect(await code(delivery.chatOpened(me(), waiting.fileId))).toBe("ticket_not_ready");

      const ended = await sale("ended");
      await prisma.supplierBooking.update({ where: { id: ended.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
      expect(await delivery.ticket(me(), ended.fileId)).toBeNull();
      expect(await code(delivery.chatOpened(me(), ended.fileId))).toBe("ticket_not_ready");
    });

    it("the verified entry file takes the place of its source; a cover page never does", async () => {
      const s = await sale("entry");
      const src = await prisma.supplierDocument.findUniqueOrThrow({ where: { id: s.docId! } });
      const generated = (kind: string) => ({
        id: uuidv7(), kind, orderId: s.id, orderItemId: s.itemId, sourceDocumentId: src.id, sourceSha256: src.sha256!, templateVersion: 1, status: "valid",
        storageKey: `test/${randomBytes(16).toString("hex")}`, contentType: "application/pdf", byteSize: 10, sha256: randomBytes(32).toString("hex"), validatedAt: new Date(),
      });
      const cover = await prisma.generatedDocument.create({ data: generated("cover_page") });
      process.env.BRANDED_ENTRY_PDF_ENABLED = "true";
      process.env.BRANDED_ENTRY_PDF_KINDS = "voucher_pdf";
      resetEnvCache();
      try {
        expect((await delivery.ticket(me(), s.fileId))!.documents.map((d) => d.id)).toEqual([s.docId]);
        const entry = await prisma.generatedDocument.create({ data: { ...generated("entry_pdf"), version: 2 } });
        const { documents } = (await delivery.ticket(me(), s.fileId))!;
        expect(documents).toEqual([{ id: entry.id, kind: "entry", label: "Voucher", href: `/api/tickets/generated/${entry.id}` }]);
        expect(JSON.stringify(documents)).not.toContain(cover.id);
      } finally {
        delete process.env.BRANDED_ENTRY_PDF_ENABLED;
        delete process.env.BRANDED_ENTRY_PDF_KINDS;
        resetEnvCache();
      }
      expect((await delivery.ticket(me(), s.fileId))!.documents.map((d) => d.id)).toEqual([s.docId]);
    });

    it("the preparer, a manager and whoever has the file now; not a colleague, nor someone it was handed on from", async () => {
      const s = await sale("access");
      expect(await code(delivery.ticket(deskActor(colleague, "desk_agent"), s.fileId))).toBe("not_your_file");
      expect(await delivery.ticket(deskActor(manager, "desk_approver"), s.fileId)).not.toBeNull();
      const row = await prisma.deskFileHandler.create({ data: { id: uuidv7(), inquiryId: s.fileId, staffUserId: colleague.id, addedBy: agent.id } });
      expect(await delivery.ticket(deskActor(colleague, "desk_agent"), s.fileId)).not.toBeNull();
      await prisma.deskFileHandler.update({ where: { id: row.id }, data: { removedAt: new Date() } });
      for (const act of [delivery.ticket, delivery.chatOpened, delivery.resend]) expect(await code(act(deskActor(colleague, "desk_agent"), s.fileId))).toBe("not_your_file");
    });

    it("opening the chat is recorded as opened, with the number as a hash only", async () => {
      const s = await sale("chat");
      await delivery.chatOpened(me(), s.fileId);
      const row = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "desk_file", entityId: s.fileId, action: "desk.whatsapp_opened" } });
      expect(row.after).toMatchObject({ orderId: s.id, phone: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(row.actorId).toBe(agent.id);
      expect((await delivery.ticket(me(), s.fileId))!.chatOpenedAt).toBe(row.createdAt.toISOString());
    });
  });

  describe("an address that was not checked", () => {
    it("gets no email of any kind, by order or by lead, and no row that would block a later one", async () => {
      const s = await sale("unchecked", { typedEmail: testEmail(run, "unchecked") });
      // Even if some path writes the typed address on the order.
      await prisma.order.update({ where: { id: s.id }, data: { leadEmail: testEmail(run, "unchecked") } });
      expect(await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 })).toBeNull();
      expect(await notifications.onPaymentCaptured({ orderId: s.id, paymentId: s.paymentId })).toBeNull();
      expect(await notifications.sweepPaymentReceived(new Date(Date.now() + 3_600_000), 25, { orderIds: [s.id] })).toMatchObject({ scanned: 0 });

      const { inquiryService } = await import("@/server/services/inquiry.service");
      const inquiry = await inquiryService.get(SYSTEM_ACTOR, s.fileId);
      const team = { id: "team", name: "Team Member", initials: "TM", role: "Specialist", languages: ["English"], shift: "IST" as const };
      const when = { deadline: new Date(), deadlineLabel: "soon", outOfHours: false };
      await notifications.onInquirySubmitted({ inquiry, agent: team, ...when });
      await notifications.onSlaBreach({ inquiry, agent: team, ...when });
      await notifications.onFollowupDue({ inquiry, agent: team, stage: 1 });
      expect(await notifications.onInquiryWon({ inquiry, agent: team, orderReference: s.reference })).toEqual([]);

      const typed = testEmail(run, "unchecked");
      expect(mailTo(typed)).toEqual([]);
      expect((await mailRows(s)).filter((r) => r.recipient === typed)).toEqual([]);
    });

    it("a row already written for an address that was replaced since is suppressed at the send", async () => {
      const first = testEmail(run, "replaced-a");
      const s = await sale("replaced", { checkedEmail: first });
      const { emailAdapter } = await import("@/server/notifications/email.adapter");
      vi.mocked(emailAdapter.send).mockImplementationOnce((async () => ({ kind: "failed", httpStatus: 503, reason: "unavailable", retryable: true })) as never);
      const r = await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 });
      await prisma.orderContactVerification.updateMany({ where: { orderId: s.id }, data: { contactHash: sha(testEmail(run, "replaced-b")) } });
      await prisma.notification.update({ where: { id: r!.id }, data: { status: "failed", scheduledFor: null, lockedUntil: null } });
      await notifications.retryFailed(5, new Date(Date.now() + 2 * 3_600_000), { ids: [r!.id] });
      expect(mailTo(first)).toEqual([]);
      expect(await prisma.notification.findUniqueOrThrow({ where: { id: r!.id } })).toMatchObject({ status: "suppressed", suppressedReason: "unchecked_address" });
    });
  });

  describe("an address checked by a code", () => {
    it("checked before the ticket: one email from the ticket, none from a repeat", async () => {
      const to = testEmail(run, "before");
      const s = await sale("before", { checkedEmail: to });
      await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 });
      await delivery.onEmailChecked(s.fileId);
      await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 });
      expect(mailTo(to)).toHaveLength(1);
      expect((await delivery.ticket(me(), s.fileId))!.emailedAt).not.toBeNull();
    });

    it("checked after the ticket: the address goes on the order and one email goes out with no staff press", async () => {
      const to = testEmail(run, "after");
      const s = await sale("after", { typedEmail: to });
      await delivery.onEmailChecked(s.fileId);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: s.id } })).leadEmail, "not checked yet").toBeNull();
      await markChecked(prisma, s.fileId, to);
      await Promise.all([delivery.onEmailChecked(s.fileId), delivery.onEmailChecked(s.fileId)]);
      expect(mailTo(to)).toHaveLength(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: s.id } })).leadEmail).toBe(to);
      expect(await prisma.orderContactVerification.findMany({ where: { orderId: s.id } })).toMatchObject([{ channel: "email", contactHash: sha(to), method: "email_code" }]);
    });

    it("checked while the ticket is on its way: nothing yet, then exactly one", async () => {
      const to = testEmail(run, "during");
      const s = await sale("during", { typedEmail: to, ticket: false });
      await markChecked(prisma, s.fileId, to);
      await delivery.onEmailChecked(s.fileId);
      expect(mailTo(to)).toEqual([]);
      await addVoucher(prisma, s);
      await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 });
      await delivery.onEmailChecked(s.fileId);
      expect(mailTo(to)).toHaveLength(1);
    });

    it("the payment email says the booking is being made while it is not confirmed", async () => {
      const to = testEmail(run, "paying");
      const s = await sale("paying", { checkedEmail: to, orderStatus: "paid", bookingState: null });
      await notifications.onPaymentCaptured({ orderId: s.id, paymentId: s.paymentId });
      expect(mailTo(to)).toHaveLength(1);
      expect(mailTo(to)[0].text).toContain("We're booking it with the operator now.");
    });
  });

  describe("a corrected address", () => {
    it("changes nothing on the order until it is checked, then replaces the old one everywhere and sends once", async () => {
      const oldTo = testEmail(run, "old");
      const newTo = testEmail(run, "new");
      const s = await sale("corrected", { checkedEmail: oldTo });
      await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 });
      expect(await prisma.guestCapabilityGrant.count({ where: { orderId: s.id, revokedAt: null } })).toBe(1);

      await delivery.changeEmail(me(), s.fileId, ` ${newTo.toUpperCase()} `);
      expect(await prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: s.fileId } })).toMatchObject({ contactHash: null, contactVerifiedAt: null });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: s.id } })).leadEmail).toBe(oldTo);
      await delivery.onEmailChecked(s.fileId);
      expect(mailTo(newTo)).toEqual([]);

      await markChecked(prisma, s.fileId, newTo);
      await delivery.onEmailChecked(s.fileId);
      expect(mailTo(newTo)).toHaveLength(1);
      // The old address opens nothing any more: no recovery contact, no link.
      const checks = await prisma.orderContactVerification.findMany({ where: { orderId: s.id } });
      expect(checks.map((c) => c.contactHash)).toEqual([sha(newTo)]);
      const live = await prisma.guestCapabilityGrant.findMany({ where: { orderId: s.id, revokedAt: null } });
      expect(live).toHaveLength(1);
      expect(live[0].notificationId).toBe((await mailRows(s)).at(-1)!.id);

      const audits = await prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: s.fileId } });
      expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["desk.email_changed", "desk.email_applied"]));
      expect(JSON.stringify(audits.map((a) => [a.before, a.after]))).not.toMatch(/@/);

      // Back to the first address: its old link is dead, so it needs its own new email.
      sent.length = 0;
      await delivery.changeEmail(me(), s.fileId, oldTo);
      await markChecked(prisma, s.fileId, oldTo);
      await delivery.onEmailChecked(s.fileId);
      await delivery.onEmailChecked(s.fileId);
      expect(mailTo(oldTo)).toHaveLength(1);
      expect(mailTo(newTo)).toEqual([]);
    });

    it("is refused while a payment is open, for a colleague's file, and when it is no address", async () => {
      const s = await sale("open", { orderStatus: "pending_payment", capturedMinor: 0n, bookingState: null });
      expect(await code(delivery.changeEmail(me(), s.fileId, testEmail(run, "x")))).toBe("payment_open");
      expect(await code(delivery.changeEmail(deskActor(colleague, "desk_agent"), s.fileId, testEmail(run, "x")))).toBe("not_your_file");
      expect(await code(delivery.changeEmail(me(), s.fileId, "no address"))).toBe("VALIDATION_FAILED");
    });
  });

  describe("send again", () => {
    it("three times in 24 hours; a double press counts once; a new day opens it again", async () => {
      const to = testEmail(run, "again");
      const s = await sale("again", { checkedEmail: to });
      const actor = me();
      const t0 = Date.now();
      const press = (at: number) => notifications.resendTicketsFromDesk(actor, { fileId: s.fileId, orderId: s.id }, new Date(at));
      expect(await press(t0)).toMatchObject({ ok: true, outcome: "sent" });
      // The ledger holds the database's own time, so a press right after the first is the same press.
      expect(await press(t0 + 1_000)).toMatchObject({ ok: true });
      expect(mailTo(to)).toHaveLength(1);
      expect(await press(t0 + 60_000)).toMatchObject({ ok: true });
      expect(await press(t0 + 120_000)).toMatchObject({ ok: true });
      expect(mailTo(to)).toHaveLength(3);
      expect(await press(t0 + 180_000)).toEqual({ ok: false, reason: "limit" });
      expect(await press(t0 + 25 * 3_600_000)).toMatchObject({ ok: true });
      expect(await prisma.auditLog.count({ where: { entityType: "desk_file", entityId: s.fileId, action: "desk.ticket_resent" } })).toBe(4);
    });

    it("is refused without a checked address, and before the ticket is ready", async () => {
      const unchecked = await sale("again-no");
      expect(await code(delivery.resend(me(), unchecked.fileId))).toBe("email_not_checked");
      const waiting = await sale("again-wait", { checkedEmail: testEmail(run, "again-wait"), ticket: false });
      expect(await code(delivery.resend(me(), waiting.fileId))).toBe("ticket_not_ready");
      expect(sent).toEqual([]);
    });
  });

  it("alerts: a ticket email the outbox gave up on, until a later one goes out; a waiting CRM push only while the sync is on", async () => {
    const { deskEventIncidents } = await import("../desk-alerts");
    const to = testEmail(run, "alert");
    const s = await sale("alert", { checkedEmail: to });
    const r = await notifications.onTicketsReady({ orderId: s.id, orderItemId: s.itemId, documentVersion: 1 });
    await prisma.notification.update({ where: { id: r!.id }, data: { status: "failed", providerError: "definite:bounced", failedAt: new Date() } });
    const mine = async () => (await deskEventIncidents(new Date(Date.now() - 3_600_000), new Date(Date.now() + 1_000))).filter((i) => i.orderId === s.id || i.entityId === `inquiry:${s.fileId}`);
    expect(await mine()).toMatchObject([{ kind: "desk_delivery_failed", entityKind: "order_item", entityId: s.itemId, orderReference: s.reference, adminPath: `/admin/desk/${s.fileId}` }]);
    expect(JSON.stringify(await mine())).not.toContain("@");
    await notifications.resendTicketsFromDesk(me(), { fileId: s.fileId, orderId: s.id });
    expect(await mine()).toEqual([]);
  });
});
