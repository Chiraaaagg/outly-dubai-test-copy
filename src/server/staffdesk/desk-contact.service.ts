import "server-only";
import { requirePermission, customerActor, type Actor } from "../lib/actor";
import { audit } from "../lib/audit";
import { sha256Hex } from "../lib/crypto";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { Errors } from "../lib/errors";
import { deskEmailCodes, type DeskCodeSender } from "../services/contact-verification.service";
import type { DeskActor, DeskContactService, DeskDeliveryChoice } from "./contracts";
import { deskEmailChecked, isFileId, loadDeskFile, lockDeskFile } from "./desk-access";
import { deskDeliveryService } from "./desk-delivery.service";
import { deskRefusal } from "./desk-refusal";

/**
 * How the ticket reaches the client (doc 31 §2.8, §2.26): by email to an address the client
 * confirmed with a code, or from the hands of staff. No email but the code ever goes to an
 * address that was not checked.
 *
 * The address is always the one typed on the file. Neither a code nor the client's payment
 * page can name another, so someone holding a forwarded link cannot send the ticket to
 * themselves. An address checked after payment reaches the order through
 * `deskDeliveryService.onEmailChecked`, which is safe to call at any time.
 */

const FILE = (fileId: string) => ({ type: "desk_file", id: fileId });
/** What the rate limits of the code check use, for the message only. */
const RETRY_SECONDS = 900;

interface Addressed {
  email: string;
  checked: boolean;
}

/** The typed address and whether the last code still covers it. Refused when no address was typed. */
async function addressOf(db: Tx | typeof prisma, fileId: string): Promise<Addressed> {
  const file = await db.deskFile.findUnique({
    where: { inquiryId: fileId },
    select: { contactChannel: true, contactHash: true, contactVerifiedAt: true, inquiry: { select: { leadEmail: true } } },
  });
  if (!file) throw deskRefusal("file_not_found");
  const email = file.inquiry.leadEmail?.trim().toLowerCase();
  if (!email) throw Errors.validation({ email: "Type the client's email address first" });
  return { email, checked: deskEmailChecked(file, email) };
}

async function send(actor: Actor, fileId: string, sender: DeskCodeSender, linkId: string | null): Promise<void> {
  const { email, checked } = await addressOf(prisma, fileId);
  if (checked) {
    // Nothing to prove again. If an earlier hand-over to the order failed, this completes it.
    await deskDeliveryService.onEmailChecked(fileId);
    return;
  }
  await deskEmailCodes.send({ fileId, email, sender });
  await audit(actor, "desk.email_code_sent", FILE(fileId), { after: linkId ? { linkId } : {} });
}

/** `mayWrite` runs under the file lock, so a handover or a closed link between the two reads is seen. */
async function check(actor: Actor, fileId: string, code: string, linkId: string | null, mayWrite: (tx: Tx) => Promise<unknown>): Promise<void> {
  const { email } = await addressOf(prisma, fileId);
  const verdict = await deskEmailCodes.verify({ fileId, email, code }, async (tx, proof) => {
    await lockDeskFile(tx, fileId);
    await mayWrite(tx);
    // The address may have been changed while the client typed: this code proved the old one.
    if (sha256Hex((await addressOf(tx, fileId)).email) !== proof.contactHash) throw deskRefusal("code_expired");
    await tx.deskFile.update({
      where: { inquiryId: fileId },
      data: { deliveryChoice: "email", contactChannel: "email", contactHash: proof.contactHash, contactVerifiedAt: proof.at },
    });
    await audit(actor, "desk.email_checked", FILE(fileId), { after: { deliveryChoice: "email", ...(linkId ? { linkId } : {}) } }, tx);
  });
  if (!verdict.ok) {
    if (verdict.reason === "limit") throw Errors.rateLimited(RETRY_SECONDS);
    throw deskRefusal(verdict.reason === "wrong" ? "code_wrong" : "code_expired");
  }
  await deskDeliveryService.onEmailChecked(fileId);
}

/** Stores the choice under the lock. Answers the choice now in force. */
async function choose(actor: DeskActor, fileId: string, choiceOf: (tx: Tx) => Promise<DeskDeliveryChoice | null>): Promise<DeskDeliveryChoice | null> {
  return prisma.$transaction(async (tx) => {
    await lockDeskFile(tx, fileId);
    const file = await loadDeskFile(tx, actor, fileId, "act");
    const choice = await choiceOf(tx);
    if (choice === file.deliveryChoice) return choice;
    await tx.deskFile.update({ where: { inquiryId: fileId }, data: { deliveryChoice: choice } });
    await audit(actor, "desk.delivery_chosen", FILE(fileId), { before: { deliveryChoice: file.deliveryChoice }, after: { deliveryChoice: choice } }, tx);
    return choice;
  }, TX_OPTIONS);
}

/** The link behind a client's page: open, or paid through (`spent`). Any other one answers like an unknown link. */
async function linkOf(db: Tx | typeof prisma, linkId: string) {
  const link = isFileId(linkId) ? await db.deskPayLink.findUnique({ where: { id: linkId }, select: { id: true, inquiryId: true, issuedAt: true, expiresAt: true, closedAt: true, closeReason: true } }) : null;
  const usable = link && (link.closedAt === null ? link.expiresAt.getTime() > Date.now() : link.closeReason === "spent");
  if (!usable) throw deskRefusal("file_not_found");
  return link;
}

export const deskContactService: DeskContactService = {
  async sendCode(actor, fileId) {
    requirePermission(actor, "desk.use");
    await loadDeskFile(prisma, actor, fileId, "act");
    await send(actor, fileId, { staffId: actor.id }, null);
  },

  async checkCode(actor, fileId, code) {
    requirePermission(actor, "desk.use");
    await loadDeskFile(prisma, actor, fileId, "act");
    await check(actor, fileId, code, null, (tx) => loadDeskFile(tx, actor, fileId, "act"));
  },

  async giveMyself(actor, fileId) {
    requirePermission(actor, "desk.use");
    await choose(actor, fileId, async () => "by_staff");
  },

  /** Back to the email: chosen at once when the address is already checked, open until the code is typed otherwise. */
  async useEmail(actor, fileId) {
    requirePermission(actor, "desk.use");
    const choice = await choose(actor, fileId, async (tx) => ((await addressOf(tx, fileId)).checked ? "email" : null));
    if (choice === "email") await deskDeliveryService.onEmailChecked(fileId);
  },

  async sendCodeForLink(linkId) {
    const link = await linkOf(prisma, linkId);
    await send(customerActor(), link.inquiryId, { link }, link.id);
  },

  async checkCodeForLink(linkId, code) {
    const link = await linkOf(prisma, linkId);
    await check(customerActor(), link.inquiryId, code, link.id, (tx) => linkOf(tx, linkId));
  },
};
