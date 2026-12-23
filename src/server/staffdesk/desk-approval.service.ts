import "server-only";
import type { DeskFile, Prisma } from "@prisma/client";
import { requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { uuidv7 } from "../lib/ids";
import { DESK_APPROVAL_TTL_MS, type DeskActor, type DeskApprovalService } from "./contracts";
import { deskApprovalState, deskDraftOf, isFileId, loadDeskFile, lockDeskFile, type DeskDb } from "./desk-access";
import { assertDailyLimit, deskGates, deskTermsOf, diffDeskTerms, draftHashOf, lockStaffUser, readDeskQuote, sameDeskTerms, type DeskQuoteFacts, type DeskTerms } from "./desk-commit";
import { deskMoney, endApprovals, NO_REQUEST, refuseInManualProcess, refuseWhileMoneyIsOpen } from "./desk-file.service";
import { readDeskLimits } from "./desk-limits";
import { deskRefusal } from "./desk-refusal";

/**
 * A manager's yes to one sale from the approval limit up (doc 31 §2.8, steps 1 to 7).
 *
 *  - "Send for approval" freezes the terms the agent told the client. Every later price
 *    check is compared with those frozen terms, never with the check before it, so a
 *    reload cannot hide a change. Only `reviewChange`, for exactly the quote on the
 *    screen, moves them.
 *  - An approval creates no order, no payment and no supplier call. It lifts the approval
 *    limit and nothing else: the sale gates of `deskGates` run here too, so a manager
 *    never approves what cannot be sold, and run again when the client pays.
 *  - It covers either way to pay, once, and ends after 30 minutes, with any change to the
 *    booking, or when a manager withdraws it.
 *  - No code is asked. The approval stores the approver and their signed-in session.
 *
 * A manager's own sale in one press is part of the payment step (`approveOwn`), not here.
 */

const FILE = (fileId: string) => ({ type: "desk_file", id: fileId });
const asJson = (terms: DeskTerms) => terms as unknown as Prisma.InputJsonValue;

/** The quote, when it is this file's, for the draft as it is now, and can still be used. */
async function currentQuote(db: DeskDb, file: DeskFile, quoteId: string, now: Date): Promise<DeskQuoteFacts> {
  const quote = isFileId(quoteId) ? await readDeskQuote(db, quoteId) : null;
  if (!quote || quote.fileId !== file.inquiryId || quote.draftHash !== draftHashOf(deskDraftOf(file))) throw deskRefusal("quote_mismatch");
  if (quote.status !== "active" || quote.expiresAt.getTime() <= now.getTime()) throw deskRefusal("quote_expired");
  return quote;
}

/** The terms frozen at "Send for approval". Without an open request there is nothing to approve or review. */
async function openBaseline(db: DeskDb, file: DeskFile, now: Date): Promise<DeskTerms> {
  const { requestOpen } = await deskApprovalState(db, file, now);
  if (!requestOpen || !file.approvalBaseline) throw deskRefusal("approval_ended");
  return file.approvalBaseline as unknown as DeskTerms;
}

/** The file under its lock, with nothing open that takes money. */
async function lockedFile(tx: Tx, actor: DeskActor, fileId: string, now: Date): Promise<DeskFile> {
  await lockDeskFile(tx, fileId);
  const file = await loadDeskFile(tx, actor, fileId, "act");
  refuseInManualProcess(file);
  refuseWhileMoneyIsOpen(await deskMoney(tx, fileId, now));
  return file;
}

export const deskApprovalService: DeskApprovalService = {
  async request(actor, fileId, quoteId) {
    requirePermission(actor, "desk.use");
    await prisma.$transaction(async (tx) => {
      const now = new Date();
      const file = await lockedFile(tx, actor, fileId, now);
      const state = await deskApprovalState(tx, file, now);
      // Pressed twice: the frozen terms must not move.
      if (state.requestOpen) return;
      const quote = await currentQuote(tx, file, quoteId, now);
      if (state.live) {
        if (state.live.currency === quote.currency && sameDeskTerms(state.live.snapshot as unknown as DeskTerms, deskTermsOf(quote))) return;
        // The price or terms moved after the approval, so it covers nothing any more. The new request replaces it.
        await endApprovals(tx, actor, fileId, now);
      }
      await tx.deskFile.update({
        where: { inquiryId: fileId },
        data: { ...NO_REQUEST, approvalBaseline: asJson(deskTermsOf(quote)), approvalRequestedAt: now, approvalRequestedBy: actor.id },
      });
      await audit(actor, "desk.approval_requested", FILE(fileId), { after: { quoteId, currency: quote.currency, totalMinor: quote.totalMinor } }, tx);
    }, TX_OPTIONS);
  },

  async reviewChange(actor, fileId, quoteId) {
    requirePermission(actor, "desk.approve");
    await prisma.$transaction(async (tx) => {
      const now = new Date();
      const file = await lockedFile(tx, actor, fileId, now);
      const baseline = await openBaseline(tx, file, now);
      const quote = await currentQuote(tx, file, quoteId, now);
      if (file.changeReviewedQuoteId === quoteId) return;
      const terms = deskTermsOf(quote);
      const changes = diffDeskTerms(baseline, terms);
      if (!changes.length) return;
      await tx.deskFile.update({
        where: { inquiryId: fileId },
        data: { approvalBaseline: asJson(terms), changeReviewedQuoteId: quoteId, changeReviewedBy: actor.id, changeReviewedAt: now },
      });
      await audit(actor, "desk.change_reviewed", FILE(fileId), { after: { quoteId, fields: changes.map((c) => c.field) } }, tx);
    }, TX_OPTIONS);
  },

  async approve(actor, fileId, quoteId) {
    requirePermission(actor, "desk.approve");
    const seen = await loadDeskFile(prisma, actor, fileId, "act");
    const again = async (db: DeskDb, file: DeskFile, now: Date) => {
      const { live } = await deskApprovalState(db, file, now);
      return live && live.quoteId === quoteId ? { approvalId: live.id, expiresAt: live.expiresAt.toISOString() } : null;
    };
    const given = await again(prisma, seen, new Date());
    if (given) return given;

    // The gates read the supplier control and the wallet, so they run before the lock is taken. The person whose
    // day the sale counts against is the one who asked, because they will take the payment.
    try {
      await openBaseline(prisma, seen, new Date());
    } catch (e) {
      // The other of two presses may have been stored between the two reads: then the answer is that approval.
      const other = await again(prisma, seen, new Date());
      if (other) return other;
      throw e;
    }
    const seller = seen.approvalRequestedBy ?? seen.createdBy;
    const limits = await readDeskLimits(prisma);
    if (!limits) throw deskRefusal("limits_missing");
    await deskGates({ purpose: "approve", quote: await currentQuote(prisma, seen, quoteId, new Date()), limits, chargedStaffId: seller, now: new Date() });

    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const file = await lockedFile(tx, actor, fileId, now);
      // The other of two presses came first.
      const done = await again(tx, file, now);
      if (done) return done;
      const baseline = await openBaseline(tx, file, now);
      const quote = await currentQuote(tx, file, quoteId, now);
      const terms = deskTermsOf(quote);
      if (diffDeskTerms(baseline, terms).length) throw deskRefusal("change_not_reviewed");
      // The request was sent again by someone else since the gates ran: their day was not checked.
      if ((file.approvalRequestedBy ?? file.createdBy) !== seller) throw deskRefusal("quote_mismatch");
      await lockStaffUser(tx, seller);
      await assertDailyLimit(tx, { staffId: seller, netAedMinor: quote.netAedMinor, limits, now });

      const approvalId = uuidv7();
      const expiresAt = new Date(now.getTime() + DESK_APPROVAL_TTL_MS);
      const selfApproved = seller === actor.id;
      await tx.deskSaleApproval.create({
        data: {
          id: approvalId,
          inquiryId: fileId,
          quoteId,
          draftHash: quote.draftHash,
          currency: quote.currency,
          totalMinor: quote.totalMinor,
          totalAedMinor: quote.totalAedMinor,
          snapshot: asJson(terms),
          approvedBy: actor.id,
          approvedAt: now,
          sessionId: actor.sessionId,
          expiresAt,
          selfApproved,
          changeReviewedAt: file.changeReviewedAt,
        },
      });
      await audit(actor, "desk.sale_approved", FILE(fileId), { after: { approvalId, quoteId, currency: quote.currency, totalMinor: quote.totalMinor, selfApproved, expiresAt: expiresAt.toISOString() } }, tx);
      return { approvalId, expiresAt: expiresAt.toISOString() };
    }, TX_OPTIONS);
  },

  /** A manager takes back an approval; a request may also be taken back by the people of the file. */
  async withdraw(actor, fileId) {
    requirePermission(actor, "desk.use");
    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const file = await loadDeskFile(tx, actor, fileId, "act");
      const now = new Date();
      const { requestOpen, live } = await deskApprovalState(tx, file, now);
      // Used, expired or withdrawn already. Once a payment is open the way back is "Cancel this payment".
      if (!requestOpen && !live) throw deskRefusal("approval_ended");
      if (live) requirePermission(actor, "desk.approve");
      await endApprovals(tx, actor, fileId, now);
      await tx.deskFile.update({ where: { inquiryId: fileId }, data: NO_REQUEST });
      await audit(actor, "desk.approval_withdrawn", FILE(fileId), { after: { approvalId: live?.id ?? null, request: requestOpen } }, tx);
    }, TX_OPTIONS);
  },
};
