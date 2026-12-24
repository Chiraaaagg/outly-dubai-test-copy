import "server-only";
import type { DeskFile, DeskSaleApproval } from "@prisma/client";
import type { Tx, prisma } from "../lib/db";
import { hasPermission, requirePermission } from "../lib/actor";
import { sha256Hex } from "../lib/crypto";
import { deskRefusal } from "./desk-refusal";
import type { DeskActor, DeskDraft, DeskLineDraft } from "./contracts";

/**
 * Who may open a booking file and act on it (plan 2.5, 2.8, 2.11, 2.26). Every Desk
 * service asks here, so the rule is written once.
 *
 *  - A holder of `desk.approve` may see and act on every file.
 *  - Anyone else needs to be the file's preparer: the person who made it, who asked for
 *    its approval, who took one of its payments, or whom it is handed to now.
 *
 * Someone it was handed to earlier, and handed on from, is no longer a preparer.
 *
 * Below the access rules are the three readings of a file that several services must make
 * in the same way: its draft, its approval, and its checked email. The hash of a
 * draft is `draftHashOf` in desk-commit.ts.
 */

export type DeskDb = Tx | typeof prisma;
export type DeskNeed = "see" | "act";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** File ids arrive from the address bar: a malformed one is "not found", never a database error. */
export function isFileId(fileId: string): boolean {
  return typeof fileId === "string" && UUID.test(fileId);
}

/** True for the preparer of the file. Being a manager does not make someone the preparer. */
export async function isPreparer(db: DeskDb, actor: DeskActor, fileId: string): Promise<boolean> {
  if (!actor.id || !isFileId(fileId)) return false;
  const file = await db.deskFile.findUnique({ where: { inquiryId: fileId }, select: { createdBy: true, approvalRequestedBy: true } });
  if (!file) return false;
  if (file.createdBy === actor.id || file.approvalRequestedBy === actor.id) return true;
  const handler = await db.deskFileHandler.findFirst({ where: { inquiryId: fileId, staffUserId: actor.id, removedAt: null }, select: { inquiryId: true } });
  if (handler) return true;
  const sold = await db.staffBookingAuthorisation.findFirst({ where: { order: { sourceInquiryId: fileId }, authorisedBy: actor.id }, select: { id: true } });
  return sold !== null;
}

/**
 * The file, for someone who may use it. Throws `file_not_found` or `not_your_file`.
 * `see` and `act` answer alike today; callers say which they mean so that a read-only
 * role can be added here alone. In a write, call it again inside the transaction after
 * `lockDeskFile`: a handover may have happened since the screen was drawn.
 */
export async function loadDeskFile(db: DeskDb, actor: DeskActor, fileId: string, _need: DeskNeed): Promise<DeskFile> {
  requirePermission(actor, "desk.use");
  if (!actor.id || !isFileId(fileId)) throw deskRefusal("file_not_found");
  const file = await db.deskFile.findUnique({ where: { inquiryId: fileId } });
  if (!file) throw deskRefusal("file_not_found");
  if (hasPermission(actor, "desk.approve") || (await isPreparer(db, actor, fileId))) return file;
  throw deskRefusal("not_your_file");
}

/**
 * The desk-file lock (plan 2.5): the lead's row, taken first in every transaction that
 * changes a file, its approval, its link or its payment, so one of two presses wins and
 * the other sees the result.
 */
export async function lockDeskFile(tx: Tx, fileId: string): Promise<void> {
  if (!isFileId(fileId)) throw deskRefusal("file_not_found");
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "inquiries" WHERE "id" = ${fileId}::uuid FOR UPDATE`;
  if (!rows.length) throw deskRefusal("file_not_found");
}

/** Who holds the file now: the person it was last handed to, else the person who made it. */
export async function currentHolder(db: DeskDb, file: Pick<DeskFile, "inquiryId" | "createdBy">): Promise<string> {
  const handler = await db.deskFileHandler.findFirst({ where: { inquiryId: file.inquiryId, removedAt: null }, orderBy: { addedAt: "desc" }, select: { staffUserId: true } });
  return handler?.staffUserId ?? file.createdBy;
}

/* ------------------------------------------------------------------- draft */

/** The stored draft. An empty or unreadable value is an empty draft, never an error on opening the file. */
export function deskDraftOf(file: Pick<DeskFile, "draft">): DeskDraft {
  const raw = file.draft as { lines?: unknown } | null;
  return { lines: Array.isArray(raw?.lines) ? (raw.lines as DeskLineDraft[]) : [] };
}

/* ---------------------------------------------------------------- approval */

export interface DeskApprovalState {
  /** Sent for approval and not answered yet. While it is open, `approve` is the only way (no "approve own" at payment). */
  requestOpen: boolean;
  /** The newest approval that can still be used: not used, not withdrawn, not expired. */
  live: DeskSaleApproval | null;
  /** The newest approval whatever became of it. */
  latest: DeskSaleApproval | null;
}

/**
 * The file's approval now. `approval_requested_at` stays on the file after a manager
 * approves (the screen shows who asked), so a request counts as open only when no
 * approval was given after it.
 */
export async function deskApprovalState(db: DeskDb, file: Pick<DeskFile, "inquiryId" | "approvalRequestedAt">, now: Date = new Date()): Promise<DeskApprovalState> {
  const latest = await db.deskSaleApproval.findFirst({ where: { inquiryId: file.inquiryId }, orderBy: { approvedAt: "desc" } });
  const answered = latest !== null && file.approvalRequestedAt !== null && latest.approvedAt.getTime() >= file.approvalRequestedAt.getTime();
  const live = latest && !latest.usedOrderId && !latest.usedPayLinkId && !latest.withdrawnAt && latest.expiresAt.getTime() > now.getTime() ? latest : null;
  return { requestOpen: file.approvalRequestedAt !== null && !answered, live, latest };
}

/* ------------------------------------------------------------ checked email */

/** A checked address counts for this long before payment (plan 2.8). After payment the order holds the address. */
export const EMAIL_CHECK_TTL_MS = 12 * 60 * 60_000;

/** True while the code check covers exactly this address. A changed address or an old check does not count. */
export function deskEmailChecked(file: Pick<DeskFile, "contactChannel" | "contactHash" | "contactVerifiedAt">, leadEmail: string | null | undefined, now: Date = new Date()): boolean {
  const email = leadEmail?.trim().toLowerCase();
  if (!email || file.contactChannel !== "email" || !file.contactHash || !file.contactVerifiedAt) return false;
  return file.contactHash === sha256Hex(email) && now.getTime() - file.contactVerifiedAt.getTime() < EMAIL_CHECK_TTL_MS;
}
