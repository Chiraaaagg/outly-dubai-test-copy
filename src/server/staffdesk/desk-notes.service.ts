import "server-only";
import type { Prisma } from "@prisma/client";
import { requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { prisma, TX_OPTIONS } from "../lib/db";
import { Errors } from "../lib/errors";
import { cleanText } from "../domain/spam";
import { NOTE_MAX, NOTES_SHOWN, type DeskNotesService, type TeamNote } from "./after-sale-contracts";
import { loadDeskFile, lockDeskFile } from "./desk-access";
import { staffNames } from "./desk-status.service";

/**
 * Notes for the team on a booking file (doc 34 §3.2, §4.2). They are the lead's own timeline
 * notes: the rows `inquiryService.addNote` writes, so the lead page and the Desk show the same
 * ones. Append-only, never sent to the client, and like there not a reason for a CRM write.
 */

/** A lead whose client did not have their data deleted (privacy.repo.ts writes the marker). */
export const NOT_ERASED = { NOT: { leadPhone: { startsWith: "[deleted-" } } } satisfies Prisma.InquiryWhereInput;

/**
 * The file's notes written by staff, newest first. One more than is shown, so that the screen
 * can say that there are older ones. None once the client's data was deleted: the rows are
 * append-only, so the words cannot be cleared, but no screen of ours shows them any more.
 * No access check: the caller has opened the file.
 */
export async function notesOf(fileId: string): Promise<TeamNote[]> {
  const rows = await prisma.inquiryEvent.findMany({
    where: { inquiryId: fileId, kind: "note", actorType: { in: ["agent", "admin"] }, note: { not: null }, inquiry: { is: NOT_ERASED } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: NOTES_SHOWN + 1,
    select: { id: true, actorId: true, note: true, createdAt: true },
  });
  const name = await staffNames(rows.map((r) => r.actorId));
  return rows.map((r) => ({ id: String(r.id), who: name(r.actorId), at: r.createdAt.toISOString(), text: r.note ?? "" }));
}

const SAME_NOTE_MS = 10 * 60_000;

export const deskNotesService: DeskNotesService = {
  async list(actor, fileId) {
    await loadDeskFile(prisma, actor, fileId, "see");
    return (await notesOf(fileId)).slice(0, NOTES_SHOWN);
  },

  async add(actor, fileId, text) {
    requirePermission(actor, "desk.use");
    // One character over the limit is kept, so a long note is refused and never cut.
    const note = cleanText(text, NOTE_MAX + 1);
    if (!note) throw Errors.validation({ text: "Write something first" });
    if (note.length > NOTE_MAX) throw Errors.validation({ text: `Keep the note to ${NOTE_MAX} characters` });
    const row = await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      await loadDeskFile(tx, actor, fileId, "act");
      // The same words again within minutes are a second press, or a try after an answer that was lost.
      const last = await tx.inquiryEvent.findFirst({ where: { inquiryId: fileId, kind: "note", actorId: actor.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true, note: true } });
      if (last?.note === note && Date.now() - last.createdAt.getTime() < SAME_NOTE_MS) return last;
      const event = await tx.inquiryEvent.create({
        data: { inquiryId: fileId, kind: "note", actorType: actor.type, actorId: actor.id, note },
        select: { id: true, createdAt: true },
      });
      // The words stay on the timeline, where a deletion request hides them. Audit rows are read as they were written.
      await audit(actor, "desk.note_added", { type: "desk_file", id: fileId }, { after: { length: note.length } }, tx);
      return event;
    }, TX_OPTIONS);
    const name = await staffNames([actor.id]);
    return { id: String(row.id), who: name(actor.id), at: row.createdAt.toISOString(), text: note };
  },
};
