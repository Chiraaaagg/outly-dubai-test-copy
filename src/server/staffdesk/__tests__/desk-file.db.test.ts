import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork, makeInquiry } from "../../__tests__/security/_mercury-fixtures";
import { fakeEnv } from "../../crm/__tests__/_memory-store";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { auditActions, clientName, deskLink, deskOrder, deskProduct, deskStaff, draftOf, retire, SERVICE_DATE, staffQuote, switchDesk, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";

/**
 * The booking file (doc 31 §2.18): new booking, an opened lead, client and draft changes,
 * the move to the manual process with its refusals on both sides, the sweeps, erasure, and
 * a CRM that is down. All data is synthetic and nothing leaves the process.
 */

const run = runId();
const HOST = `desk-${run}.bitrix24.test`;
const saved = { ...process.env };
let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("../desk-file.service").deskFileService;
let inquiries: typeof import("../../services/inquiry.service").inquiryService;
let agent: DeskStaff;
let other: DeskStaff;
let ops: DeskStaff;
let product: DeskProduct;
let n = 10;
const phone = () => syntheticPhone(run, n++);

async function newFile(email?: string, leadPhone = phone()): Promise<string> {
  return (await files.create(agent.actor, { name: clientName(run), phoneE164: leadPhone, email, idempotencyKey: `zz-${uuidv7()}` })).fileId;
}
const fileRow = (id: string) => prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: id } });
const lead = (id: string) => prisma.inquiry.findUniqueOrThrow({ where: { id }, include: { items: true, events: { orderBy: { id: "asc" } } } });

describe.skipIf(!dbEnabled)("Desk booking file", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    for (const [k, v] of Object.entries(fakeEnv({ APP_ENV: "development", CRM_BITRIX_PORTAL_HOST: HOST }))) if (v !== undefined) process.env[k] = String(v);
    process.env.CRM_SYNC_ENABLED = "true";
    switchDesk(true);
    prisma = await db();
    files = (await import("../desk-file.service")).deskFileService;
    inquiries = (await import("../../services/inquiry.service")).inquiryService;
    agent = await deskStaff(run, "file-agent", ["agent", "desk_agent"]);
    other = await deskStaff(run, "file-other", ["desk_agent"]);
    ops = await deskStaff(run, "file-ops", ["ops"]);
    product = await deskProduct(run);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.crmOutbox.deleteMany({ where: { portal: HOST } });
    await prisma.crmLink.deleteMany({ where: { portal: HOST } });
    await retire(run);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  describe("new booking", () => {
    it("makes one assigned lead with its file, consent, audit and CRM row, and no clock or message", async () => {
      const p = phone();
      const id = await newFile(undefined, p);
      const row = await lead(id);
      expect(row).toMatchObject({ status: "assigned", source: "agent_created", leadPhone: p, leadEmail: null, currency: "AED", assignedAgentId: agent.id, whatsappConsent: false, slaDueAt: null, nextFollowupAt: null });
      expect(await fileRow(id)).toMatchObject({ createdBy: agent.id, draft: { lines: [] }, deliveryChoice: "by_staff" });
      expect(await prisma.consent.findMany({ where: { phoneE164: p }, select: { granted: true, source: true } })).toEqual([{ granted: false, source: "agent" }]);
      expect(await auditActions(id)).toEqual(["desk.file_created"]);
      expect(await prisma.crmOutbox.count({ where: { portal: HOST, entityId: id } })).toBe(1);
      expect(await prisma.notification.count({ where: { inquiryId: id } })).toBe(0);
    });

    it("the same press twice gives one booking, also at the same moment", async () => {
      const input = { name: clientName(run), phoneE164: phone(), idempotencyKey: `zz-${uuidv7()}` };
      const [a, b] = await Promise.all([files.create(agent.actor, input), files.create(agent.actor, input)]);
      expect(b).toEqual(a);
      expect(await files.create(agent.actor, input)).toEqual(a);
      expect(await prisma.inquiry.count({ where: { leadPhone: input.phoneE164 } })).toBe(1);
      // The key belongs to the person: a colleague's press is another booking.
      expect(await files.create(other.actor, input)).not.toEqual(a);
    });

    it("an email leaves the delivery open until it is checked", async () => {
      const id = await newFile(`zz-desk-${run}@outlyy.test`);
      expect((await fileRow(id)).deliveryChoice).toBeNull();
    });

    it("does not withdraw a consent the client gave earlier", async () => {
      const p = phone();
      await prisma.consent.create({ data: { id: uuidv7(), phoneE164: p, channel: "whatsapp", purpose: "transactional", granted: true, source: "checkout", evidence: {} } });
      await newFile(undefined, p);
      expect(await prisma.consent.count({ where: { phoneE164: p } })).toBe(1);
    });

    it("refuses a name TravelDesk cannot take, a bad phone, a person without the Desk, and a switched-off Desk", async () => {
      const input = { name: clientName(run), phoneE164: phone(), idempotencyKey: `zz-${uuidv7()}` };
      await expect(files.create(agent.actor, { ...input, name: "Иван Иванов" })).rejects.toMatchObject({ status: 422 });
      await expect(files.create(agent.actor, { ...input, phoneE164: "12" })).rejects.toMatchObject({ status: 422 });
      await expect(files.create(ops.actor, input)).rejects.toMatchObject({ status: 403 });
      switchDesk(false);
      try {
        await expect(files.create(agent.actor, input)).rejects.toMatchObject({ code: "desk_off" });
      } finally {
        switchDesk(true);
      }
      expect(await prisma.inquiry.count({ where: { leadPhone: input.phoneE164 } })).toBe(0);
    });

    it("a CRM that fails never loses the booking", async () => {
      // The outbox refuses every row: its savepoint rolls back alone.
      await prisma.$executeRawUnsafe(`CREATE FUNCTION zz_desk_crm_down() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'zz crm down'; END $$`);
      await prisma.$executeRawUnsafe(`CREATE TRIGGER zz_desk_crm_down BEFORE INSERT ON crm_outbox FOR EACH ROW EXECUTE FUNCTION zz_desk_crm_down()`);
      try {
        const { fileId } = await files.create(agent.actor, { name: clientName(run), phoneE164: phone(), idempotencyKey: `zz-${uuidv7()}` });
        expect((await lead(fileId)).status).toBe("assigned");
        expect(await auditActions(fileId)).toEqual(["desk.file_created"]);
        expect(await prisma.crmOutbox.count({ where: { entityId: fileId } })).toBe(0);
      } finally {
        await prisma.$executeRawUnsafe(`DROP TRIGGER zz_desk_crm_down ON crm_outbox`);
        await prisma.$executeRawUnsafe(`DROP FUNCTION zz_desk_crm_down()`);
      }
    });
  });

  describe("an existing lead", () => {
    async function websiteLead(over: { assignedAgentId?: string } = {}) {
      const q = await makeInquiry(run, { leadPhone: phone(), product: { id: product.id, slug: `zz-desk-${run}`, title: "zz", tier: "A" }, ...over });
      await prisma.inquiryItem.updateMany({ where: { inquiryId: q.id }, data: { variantCode: "std" } });
      return q;
    }

    it("opens once, with the draft from its first bookable item, and takes a lead nobody has", async () => {
      const q = await websiteLead();
      expect(await files.openLead(agent.actor, q.id)).toEqual({ fileId: q.id });
      expect(await files.openLead(agent.actor, q.id)).toEqual({ fileId: q.id });
      expect((await fileRow(q.id)).draft).toEqual({ lines: [{ productId: product.id, variantId: "std", mappingId: product.mappingId, serviceDate: "2027-01-15", slotRef: null, units: { adult: 2 }, pickup: null }] });
      expect(await lead(q.id)).toMatchObject({ status: "assigned", assignedAgentId: agent.id });
      expect(await auditActions(q.id)).toEqual(["desk.lead_opened"]);
      // It is the first person's booking now.
      await expect(files.openLead(other.actor, q.id)).rejects.toMatchObject({ code: "not_your_file" });
    });

    it("leaves an assigned lead with its agent, and refuses a closed one", async () => {
      const q = await websiteLead({ assignedAgentId: other.id });
      await files.openLead(agent.actor, q.id);
      expect((await lead(q.id)).assignedAgentId).toBe(other.id);
      const closed = await websiteLead();
      await prisma.inquiry.update({ where: { id: closed.id }, data: { status: "lost", lostReason: "other", lostAt: new Date() } });
      await expect(files.openLead(agent.actor, closed.id)).rejects.toMatchObject({ status: 409 });
    });

    it("is found by phone and by reference, with the phone masked", async () => {
      const q = await websiteLead();
      const hit = await files.leadForPhone(agent.actor, q.leadPhone);
      expect(hit).toMatchObject({ id: q.id, reference: q.reference, deskFile: false });
      expect(JSON.stringify(hit)).not.toContain(q.leadPhone);
      expect((await files.searchLeads(agent.actor, q.reference)).map((l) => l.id)).toEqual([q.id]);
      expect(await files.searchLeads(agent.actor, "z")).toEqual([]);
      await expect(files.searchLeads(ops.actor, q.reference)).rejects.toMatchObject({ status: 403 });
    });

    it("a masked contact cannot be guessed piece by piece", async () => {
      const q = await websiteLead();
      const found = async (text: string) => (await files.searchLeads(agent.actor, text)).some((l) => l.id === q.id);
      expect(await found(q.leadPhone)).toBe(true);
      expect(await found(q.leadPhone.slice(-10))).toBe(true);
      expect(await found(q.leadPhone.slice(-5))).toBe(false);
      expect(await found(q.leadPhone.slice(1, 7))).toBe(false);
    });

    it("the last four digits find a client, a leading zero included", async () => {
      const q = await websiteLead();
      const leadPhone = `${q.leadPhone.slice(0, -5)}00407`;
      await prisma.inquiry.update({ where: { id: q.id }, data: { leadPhone } });
      const found = async (text: string) => (await files.searchLeads(agent.actor, text)).some((l) => l.id === q.id);
      expect(await found("0407")).toBe(true);
      expect(await found("00407")).toBe(false);
      expect(await found(`0${leadPhone.slice(-10)}`)).toBe(true);
    });

    it("a number typed by staff never puts the booking in a customer's account", async () => {
      const { customerRepo } = await import("../../repositories/customer.repo");
      const { inquiryRepo } = await import("../../repositories/inquiry.repo");
      const [mistyped, right] = [phone(), phone()];
      const stranger = await prisma.customer.create({ data: { id: uuidv7(), phoneE164: mistyped, fullName: clientName(run) } });
      const id = await newFile(undefined, mistyped);
      await customerRepo.linkByPhone(stranger.id, mistyped);
      expect((await lead(id)).customerId).toBeNull();
      expect(await inquiryRepo.listForCustomer(stranger.id, mistyped)).toEqual([]);
      // Linked earlier by the customer's own sign-in: another number is another person.
      await prisma.inquiry.update({ where: { id }, data: { customerId: stranger.id } });
      await files.updateClient(agent.actor, id, { name: clientName(run), phoneE164: right });
      expect(await lead(id)).toMatchObject({ customerId: null, leadPhone: right });
    });

    it("stays out of both sweeps once the Desk has it", async () => {
      const { inquiryRepo } = await import("../../repositories/inquiry.repo");
      const [a, b] = [await websiteLead(), await websiteLead()];
      const past = new Date(Date.now() - 60_000);
      await prisma.inquiry.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { slaDueAt: past } });
      await files.openLead(agent.actor, a.id);
      const due = (await inquiryRepo.dueForSla(new Date())).map((r) => r.id);
      expect(due).toContain(b.id);
      expect(due).not.toContain(a.id);
      await prisma.inquiry.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { status: "contacted", nextFollowupAt: past } });
      const followups = (await inquiryRepo.dueForFollowup(new Date())).map((r) => r.id);
      expect(followups).toContain(b.id);
      expect(followups).not.toContain(a.id);
      // Out of the sweeps of the suites that follow.
      await prisma.inquiry.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { slaDueAt: null, nextFollowupAt: null } });
    });
  });

  describe("changing it", () => {
    it("a changed email needs a new check; the audit names fields, never values", async () => {
      const id = await newFile(`zz-old-${run}@outlyy.test`);
      await prisma.deskFile.update({ where: { inquiryId: id }, data: { deliveryChoice: "email", contactChannel: "email", contactHash: "a".repeat(64), contactVerifiedAt: new Date() } });
      const p = (await lead(id)).leadPhone;
      await files.updateClient(agent.actor, id, { name: clientName(run), phoneE164: p, email: `zz-new-${run}@outlyy.test` });
      expect(await fileRow(id)).toMatchObject({ deliveryChoice: null, contactChannel: null, contactHash: null, contactVerifiedAt: null });
      await files.updateClient(agent.actor, id, { name: clientName(run), phoneE164: p });
      expect((await fileRow(id)).deliveryChoice).toBe("by_staff");
      const rows = await prisma.auditLog.findMany({ where: { entityId: id, action: "desk.client_updated" } });
      expect(rows).toHaveLength(2);
      expect(JSON.stringify(rows.map((r) => [r.before, r.after]))).not.toContain("@outlyy.test");
    });

    it("a changed draft drops the check, the request and a live approval; the same draft changes nothing", async () => {
      const id = await newFile();
      await files.updateDraft(agent.actor, id, draftOf(product));
      await prisma.deskFile.update({ where: { inquiryId: id }, data: { lastCheck: { AED: {} }, approvalBaseline: {}, approvalRequestedAt: new Date(), approvalRequestedBy: agent.id } });
      await files.updateDraft(agent.actor, id, draftOf(product));
      expect((await fileRow(id)).lastCheck).not.toBeNull();
      await files.updateDraft(agent.actor, id, draftOf(product, { units: { adult: 3 } }));
      // Who asked stays: they may still open the booking.
      expect(await fileRow(id)).toMatchObject({ lastCheck: null, approvalBaseline: null, approvalRequestedAt: null, approvalRequestedBy: agent.id });
    });

    it("is refused while a payment or link is open, after payment, and for someone else", async () => {
      const id = await newFile();
      const client = { name: `${clientName(run)} Two`, phoneE164: phone() };
      await expect(files.updateDraft(other.actor, id, draftOf(product))).rejects.toMatchObject({ code: "not_your_file" });

      const link = await deskLink(agent, id);
      await expect(files.updateDraft(agent.actor, id, draftOf(product))).rejects.toMatchObject({ code: "draft_locked" });
      await expect(files.updateClient(agent.actor, id, client)).rejects.toMatchObject({ code: "draft_locked" });
      await prisma.deskPayLink.update({ where: { id: link }, data: { closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" } });

      const order = await deskOrder(run, id, "pending_payment");
      await expect(files.updateDraft(agent.actor, id, draftOf(product))).rejects.toMatchObject({ code: "draft_locked" });
      await prisma.order.update({ where: { id: order }, data: { status: "paid", paidAt: new Date() } });
      await expect(files.updateClient(agent.actor, id, client)).rejects.toMatchObject({ code: "cancel_too_late" });
      for (const status of ["confirmed", "completed"] as const) {
        await prisma.order.update({ where: { id: order }, data: { status } });
        await expect(files.updateDraft(agent.actor, id, draftOf(product))).rejects.toMatchObject({ code: "already_sold" });
        await expect(files.updateClient(agent.actor, id, client)).rejects.toMatchObject({ code: "already_sold" });
      }
      await prisma.order.update({ where: { id: order }, data: { status: "cancelled" } });
      await files.updateDraft(agent.actor, id, draftOf(product));
    });
  });

  describe("manual process", () => {
    it("writes one priced item, ends at quoted, asserts no payment, and is ready for the conversion form", async () => {
      const id = await newFile();
      await files.updateDraft(agent.actor, id, draftOf(product, { units: { adult: 2, child: 1 }, pickup: { hotelRef: "zz-1", hotelName: "Zz Hotel" } }));
      await files.moveToManual(agent.actor, id, "Client will pay cash");
      await files.moveToManual(agent.actor, id, "Client will pay cash");

      const row = await lead(id);
      expect(row).toMatchObject({ status: "quoted", hotel: "Zz Hotel", nextFollowupAt: null });
      expect(row.items).toHaveLength(1);
      expect(row.items[0]).toMatchObject({ productId: product.id, variantCode: "std", timeslot: "15:00", pax: { adult: 2, child: 1, infant: 0, senior: 0 }, confirmedTotalAed: 26_000n, confirmedTotalInr: 650_000n, availabilityCheckedAt: null });
      expect(row.items[0].serviceDate?.toISOString().slice(0, 10)).toBe(SERVICE_DATE);
      expect(row.events.map((e) => e.toStatus)).toEqual(["assigned", "contacted", "quoted"]);
      expect(await fileRow(id)).toMatchObject({ unpaidReason: "Client will pay cash" });
      expect(await prisma.order.count({ where: { sourceInquiryId: id } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { entityId: id, action: "desk.moved_to_manual" } })).toBe(1);
      await expect(files.updateDraft(agent.actor, id, draftOf(product))).rejects.toMatchObject({ status: 409 });

      const { order } = await inquiries.convertToOrder(ops.actor, id, { method: "cash" });
      expect(order.totalAed).toBe(26_000n);
    });

    it("takes the checked price when the check is of this draft", async () => {
      const { draftHashOf } = await import("../desk-commit");
      const id = await newFile();
      const draft = draftOf(product);
      await files.updateDraft(agent.actor, id, draft);
      const checkedAt = new Date().toISOString();
      await prisma.deskFile.update({ where: { inquiryId: id }, data: { lastCheck: { AED: { quoteId: uuidv7(), draftHash: draftHashOf(draft), currency: "AED", totalMinor: 21_500, totalAedMinor: 21_500, checkedAt, expiresAt: checkedAt, cutoffUtc: null } } } });
      await files.moveToManual(agent.actor, id, "No card");
      const [item] = (await lead(id)).items;
      expect(item).toMatchObject({ confirmedTotalAed: 21_500n, confirmedTotalInr: 500_000n });
      expect(item.availabilityCheckedAt?.toISOString()).toBe(checkedAt);
    });

    it("is refused without a full draft, with a link or payment open, and after payment; allowed after a failed one", async () => {
      const id = await newFile();
      await expect(files.moveToManual(agent.actor, id, "x")).rejects.toMatchObject({ code: "draft_incomplete" });
      await files.updateDraft(agent.actor, id, draftOf(product));
      const link = await deskLink(agent, id);
      await expect(files.moveToManual(agent.actor, id, "x")).rejects.toMatchObject({ code: "link_open" });
      await prisma.deskPayLink.update({ where: { id: link }, data: { closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" } });
      const order = await deskOrder(run, id, "pending_payment");
      await expect(files.moveToManual(agent.actor, id, "x")).rejects.toMatchObject({ code: "payment_open" });
      await prisma.order.update({ where: { id: order }, data: { status: "paid", paidAt: new Date() } });
      await expect(files.moveToManual(agent.actor, id, "x")).rejects.toMatchObject({ code: "cancel_too_late" });
      await prisma.order.update({ where: { id: order }, data: { status: "confirmed" } });
      await expect(files.moveToManual(agent.actor, id, "x")).rejects.toMatchObject({ code: "already_sold" });
      expect((await lead(id)).items).toHaveLength(0);
      await prisma.order.update({ where: { id: order }, data: { status: "payment_failed", paidAt: null } });
      await files.moveToManual(agent.actor, id, "Card refused");
      expect((await lead(id)).items).toHaveLength(1);
    });

    it("the old conversion is refused while a Desk link or order is open: one sale, one payment", async () => {
      const id = await newFile();
      await files.updateDraft(agent.actor, id, draftOf(product));
      await files.moveToManual(agent.actor, id, "Cash");
      const link = await deskLink(agent, id);
      await expect(inquiries.convertToOrder(ops.actor, id, {})).rejects.toMatchObject({ status: 409 });
      await prisma.deskPayLink.update({ where: { id: link }, data: { closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" } });
      await deskOrder(run, id, "pending_payment");
      await expect(inquiries.convertToOrder(ops.actor, id, {})).rejects.toMatchObject({ status: 409 });
      expect((await lead(id)).status).toBe("quoted");
      expect(await prisma.payment.count({ where: { order: { sourceInquiryId: id } } })).toBe(0);
    });
  });

  it("an erasure clears the file and closes its link", async () => {
    const { privacyService } = await import("../../services/privacy.service");
    const p = phone();
    const id = await newFile(`zz-erase-${run}@outlyy.test`, p);
    await files.updateDraft(agent.actor, id, draftOf(product, { pickup: { hotelRef: "zz-1", hotelName: "Zz Secret Hotel" } }));
    const hash = "a".repeat(64);
    await prisma.deskFile.update({ where: { inquiryId: id }, data: { contactChannel: "email", contactHash: hash, contactVerifiedAt: new Date(), unpaidReason: "zz private note" } });
    const link = await deskLink(agent, id, { tokenCiphertext: "zz-cipher" });
    // The price check stores the draft in the quote's request, hotel name included.
    const quoteId = await staffQuote(agent.id, id, "h");
    await prisma.quote.update({ where: { id: quoteId }, data: { request: { deskFileId: id, draftHash: "h", lines: [{ index: 0, pickup: { hotelRef: "zz-1", hotelName: "Zz Secret Hotel" } }], currency: "AED", couponCode: null } } });
    await privacyService.requestErasure({ ...ops.actor, permissions: new Set(["privacy.anonymise"]) }, { phoneE164: p });
    const file = await fileRow(id);
    expect(file.contactHash).not.toBe(hash);
    expect(JSON.stringify(file)).not.toMatch(/Secret Hotel|private note/);
    expect((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).request).toMatchObject({ deskFileId: id, lines: [{ pickup: { hotelRef: "zz-1", hotelName: null } }] });
    expect(await prisma.deskPayLink.findUniqueOrThrow({ where: { id: link } })).toMatchObject({ closeReason: "cancelled", tokenCiphertext: null });
  });
});
