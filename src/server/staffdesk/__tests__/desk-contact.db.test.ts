import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { emailAdapter } from "../../notifications/email.adapter";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { auditActions, clientName, deskLink, deskStaff, retire, switchDesk, type DeskStaff } from "./_desk-file-fixtures";

/**
 * How the ticket will reach the client (doc 31 §2.8, §2.18 "Ticket delivery", the choice
 * side): the code to the typed address, "Give the ticket myself", and the same code from
 * the client's payment page. The email goes through a stand-in; what happens on the order
 * once an address is checked is the delivery service's own test.
 */

const h = vi.hoisted(() => ({ onEmailChecked: vi.fn(async (_fileId: string) => {}) }));
vi.mock("../desk-delivery.service", () => ({ deskDeliveryService: { onEmailChecked: h.onEmailChecked } }));

const run = runId();
const saved = { ...process.env };
let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("../desk-file.service").deskFileService;
let contact: typeof import("../desk-contact.service").deskContactService;
let agent: DeskStaff;
let other: DeskStaff;
let n = 70;
const sent: { to: string; code: string }[] = [];
const address = () => `zz-desk-${run}-${n}@outlyy.test`;

async function newFile(email?: string): Promise<string> {
  return (await files.create(agent.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), email, idempotencyKey: `zz-${uuidv7()}` })).fileId;
}
const fileRow = (id: string) => prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: id } });
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe.skipIf(!dbEnabled)("Desk contact check and delivery choice", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchDesk(true);
    prisma = await db();
    vi.spyOn(emailAdapter, "provider").mockReturnValue("log");
    vi.spyOn(emailAdapter, "send").mockImplementation((async (msg: { to: string; text: string }) => {
      sent.push({ to: msg.to, code: /\b(\d{6})\b/.exec(msg.text)?.[1] ?? "" });
      return { kind: "sent", providerId: "zz" };
    }) as never);
    files = (await import("../desk-file.service")).deskFileService;
    contact = (await import("../desk-contact.service")).deskContactService;
    agent = await deskStaff(run, "contact-agent", ["desk_agent"]);
    other = await deskStaff(run, "contact-other", ["desk_agent"]);
  });
  beforeEach(async () => {
    sent.length = 0;
    h.onEmailChecked.mockClear();
    // The Desk's own counters only. Disposable database.
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "desk_code" } } });
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.otpChallenge.deleteMany({ where: { phoneE164: { startsWith: "dsk:v1:" } } });
    await retire(run);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  it("the right code chooses email and stores only a hash", async () => {
    const email = address();
    const id = await newFile(email);
    await contact.sendCode(agent.actor, id);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    await expect(contact.checkCode(agent.actor, id, wrong(sent[0].code))).rejects.toMatchObject({ code: "code_wrong" });
    expect((await fileRow(id)).deliveryChoice).toBeNull();
    await contact.checkCode(agent.actor, id, sent[0].code);
    const row = await fileRow(id);
    expect(row).toMatchObject({ deliveryChoice: "email", contactChannel: "email" });
    expect(row.contactHash).toMatch(/^[0-9a-f]{64}$/);
    expect(h.onEmailChecked).toHaveBeenCalledWith(id);
    // Spent: the same code does not work again.
    await expect(contact.checkCode(agent.actor, id, sent[0].code)).rejects.toMatchObject({ code: "code_expired" });
    expect(await auditActions(id)).toEqual(["desk.file_created", "desk.email_code_sent", "desk.email_checked"]);
    const audits = await prisma.auditLog.findMany({ where: { entityId: id } });
    expect(JSON.stringify(audits, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(new RegExp(`${email}|${sent[0].code}`));
  });

  it("a code for the old address does not check the new one", async () => {
    const id = await newFile(address());
    await contact.sendCode(agent.actor, id);
    const { leadPhone } = await prisma.inquiry.findUniqueOrThrow({ where: { id } });
    await files.updateClient(agent.actor, id, { name: clientName(run), phoneE164: leadPhone, email: `zz-changed-${run}@outlyy.test` });
    await expect(contact.checkCode(agent.actor, id, sent[0].code)).rejects.toMatchObject({ code: "code_expired" });
    expect((await fileRow(id)).deliveryChoice).toBeNull();
  });

  it("staff can give the ticket themselves at any time, and go back to the email", async () => {
    const id = await newFile(address());
    await contact.giveMyself(agent.actor, id);
    expect((await fileRow(id)).deliveryChoice).toBe("by_staff");
    // Not checked yet: the choice is open again, never "email" on trust.
    await contact.useEmail(agent.actor, id);
    expect((await fileRow(id)).deliveryChoice).toBeNull();
    await contact.sendCode(agent.actor, id);
    await contact.checkCode(agent.actor, id, sent[0].code);
    await contact.giveMyself(agent.actor, id);
    await contact.useEmail(agent.actor, id);
    expect((await fileRow(id)).deliveryChoice).toBe("email");
  });

  it("without an address there is nothing to send or choose; someone else's booking is refused", async () => {
    const id = await newFile();
    await expect(contact.sendCode(agent.actor, id)).rejects.toMatchObject({ status: 422 });
    await expect(contact.useEmail(agent.actor, id)).rejects.toMatchObject({ status: 422 });
    expect((await fileRow(id)).deliveryChoice).toBe("by_staff");
    await expect(contact.giveMyself(other.actor, id)).rejects.toMatchObject({ code: "not_your_file" });
    await expect(contact.sendCode(other.actor, id)).rejects.toMatchObject({ code: "not_your_file" });
    expect(sent).toHaveLength(0);
  });

  it("from the payment page: the typed address only, before payment, and at most three codes for the link", async () => {
    const email = address();
    const id = await newFile(email);
    const link = await deskLink(agent, id);
    for (let i = 0; i < 3; i++) await contact.sendCodeForLink(link);
    await expect(contact.sendCodeForLink(link)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(sent.map((s) => s.to)).toEqual([email, email, email]);
    // Only the newest code counts.
    if (sent[0].code !== sent[2].code) await expect(contact.checkCodeForLink(link, sent[0].code)).rejects.toMatchObject({ code: "code_wrong" });
    await contact.checkCodeForLink(link, sent[2].code);
    expect((await fileRow(id)).deliveryChoice).toBe("email");
    const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: "desk.email_checked" } });
    expect(row).toMatchObject({ actorType: "customer", after: { linkId: link } });
  });

  it("a cancelled, replaced or ended link sends and checks nothing", async () => {
    const id = await newFile(address());
    const link = await deskLink(agent, id);
    await contact.sendCodeForLink(link);
    await prisma.deskPayLink.update({ where: { id: link }, data: { closedAt: new Date(), closedBy: agent.id, closeReason: "cancelled" } });
    await expect(contact.sendCodeForLink(link)).rejects.toMatchObject({ code: "file_not_found" });
    await expect(contact.checkCodeForLink(link, sent[0].code)).rejects.toMatchObject({ code: "file_not_found" });
    await expect(contact.sendCodeForLink(uuidv7())).rejects.toMatchObject({ code: "file_not_found" });
    expect(sent).toHaveLength(1);
    expect((await fileRow(id)).deliveryChoice).toBeNull();
  });
});
