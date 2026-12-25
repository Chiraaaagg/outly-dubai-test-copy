import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { NOTE_MAX, NOTES_SHOWN } from "../after-sale-contracts";
import { clientName, deskStaff, retire, switchDesk, type DeskStaff } from "./_desk-file-fixtures";

/**
 * Notes for the team (doc 34 §3.2, §4.2): one timeline shared with the lead page, only what
 * staff wrote, the file rule at the moment of writing, and an audit row without the words.
 * Synthetic people; nothing leaves the process.
 */

const run = runId();
const saved = { ...process.env };
let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("../desk-file.service").deskFileService;
let handover: typeof import("../desk-handover.service").deskHandoverService;
let notes: typeof import("../desk-notes.service").deskNotesService;
let notesOf: typeof import("../desk-notes.service").notesOf;
let agent: DeskStaff;
let colleague: DeskStaff;
let manager: DeskStaff;
let n = 10;

const newFile = async () => (await files.create(agent.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), idempotencyKey: `zz-${uuidv7()}` })).fileId;
const event = (inquiryId: string, actorType: "agent" | "admin" | "customer" | "system", note: string | null, over: { kind?: "contact"; actorId?: string; createdAt?: Date } = {}) =>
  prisma.inquiryEvent.create({ data: { inquiryId, kind: over.kind ?? "note", actorType, actorId: over.actorId ?? null, note, ...(over.createdAt ? { createdAt: over.createdAt } : {}) } });
const texts = async (fileId: string) => (await notes.list(agent.actor, fileId)).map((x) => x.text);
const noteRows = (fileId: string) => prisma.inquiryEvent.count({ where: { inquiryId: fileId, kind: "note" } });
const noteAudits = (fileId: string) => prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId, action: "desk.note_added" } });

describe.skipIf(!dbEnabled)("Notes for the team", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchDesk(true);
    prisma = await db();
    files = (await import("../desk-file.service")).deskFileService;
    handover = (await import("../desk-handover.service")).deskHandoverService;
    ({ deskNotesService: notes, notesOf } = await import("../desk-notes.service"));
    agent = await deskStaff(run, "note-agent", ["desk_agent"]);
    colleague = await deskStaff(run, "note-colleague", ["desk_agent"]);
    manager = await deskStaff(run, "note-manager", ["desk_approver"]);
  });

  afterAll(async () => {
    if (prisma) await retire(run);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  it("is kept as the lead page keeps its own, with its line breaks, and the log holds the length only", async () => {
    const id = await newFile();
    const outbox = await prisma.crmOutbox.count({ where: { entityId: id } });
    const note = await notes.add(agent.actor, id, "  Client asks for a window seat.\nCalls back at 18:00.  ");
    const text = "Client asks for a window seat.\nCalls back at 18:00.";
    expect(note.text).toBe(text);
    expect(await notes.list(agent.actor, id)).toEqual([note]);
    const row = await prisma.inquiryEvent.findUniqueOrThrow({ where: { id: BigInt(note.id) } });
    expect(row).toMatchObject({ inquiryId: id, kind: "note", actorType: agent.actor.type, actorId: agent.id, note: text });
    expect(row.createdAt.toISOString()).toBe(note.at);
    const audits = await noteAudits(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: agent.id, after: { length: text.length } });
    expect(JSON.stringify(audits[0], (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toContain("window seat");
    // A plain note on the lead page is no CRM write either.
    expect(await prisma.crmOutbox.count({ where: { entityId: id } })).toBe(outbox);
  });

  it("shows what staff wrote on the lead page, newest first, and never what a client or the system wrote", async () => {
    const id = await newFile();
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 8, minute));
    await event(id, "agent", "first", { actorId: colleague.id, createdAt: at(1) });
    await event(id, "admin", "second", { actorId: manager.id, createdAt: at(2) });
    await event(id, "customer", "from the client", { createdAt: at(3) });
    await event(id, "system", "from a job", { createdAt: at(4) });
    await event(id, "agent", "not a note", { kind: "contact", actorId: agent.id, createdAt: at(5) });
    await event(id, "agent", null, { actorId: agent.id, createdAt: at(6) });
    expect(await texts(id)).toEqual(["second", "first"]);
  });

  it("lists at most the number shown; the screen gets one more, to say there are older ones", async () => {
    const id = await newFile();
    await prisma.inquiryEvent.createMany({
      data: Array.from({ length: NOTES_SHOWN + 3 }, (_, i) => ({ inquiryId: id, kind: "note", actorType: "agent" as const, actorId: agent.id, note: `note ${i}`, createdAt: new Date(Date.UTC(2026, 11, 20, 8, 0, i)) })),
    });
    const list = await notes.list(agent.actor, id);
    expect(list).toHaveLength(NOTES_SHOWN);
    expect(list[0].text).toBe(`note ${NOTES_SHOWN + 2}`);
    expect(await notesOf(id)).toHaveLength(NOTES_SHOWN + 1);
  });

  it("the same words again within minutes are the same note; other words, or a colleague's, are not", async () => {
    const id = await newFile();
    const both = await Promise.all([notes.add(agent.actor, id, "Zz call at 18:00"), notes.add(agent.actor, id, "Zz call at 18:00 ")]);
    expect(both[0]).toEqual(both[1]);
    await notes.add(manager.actor, id, "Zz call at 18:00");
    await notes.add(agent.actor, id, "Zz called");
    expect(await notes.list(agent.actor, id)).toHaveLength(3);
    expect(await noteAudits(id)).toHaveLength(3);
  });

  it("shows nothing once the client's data was deleted", async () => {
    const id = await newFile();
    await notes.add(agent.actor, id, "Zz paid by a relative");
    const { leadPhone } = await prisma.inquiry.findUniqueOrThrow({ where: { id }, select: { leadPhone: true } });
    await prisma.inquiry.update({ where: { id }, data: { leadPhone: "[deleted-0123456789ab]" } });
    expect(await notesOf(id)).toEqual([]);
    // Nor does the lead page, which draws the same rows.
    const { inquiryRepo } = await import("@/server/repositories/inquiry.repo");
    const written = async () => (await inquiryRepo.findById(id))!.events.filter((e) => e.kind === "note").map((e) => e.note ?? null);
    expect(await written()).toEqual([null]);
    await prisma.inquiry.update({ where: { id }, data: { leadPhone } });
    expect(await written()).toEqual(["Zz paid by a relative"]);
    expect(await notesOf(id)).toHaveLength(1);
  });

  it("refuses an empty or a too long note and writes nothing", async () => {
    const id = await newFile();
    await expect(notes.add(agent.actor, id, " \n ")).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(notes.add(agent.actor, id, "x".repeat(NOTE_MAX + 1))).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await noteRows(id)).toBe(0);
    expect(await noteAudits(id)).toHaveLength(0);
    expect((await notes.add(agent.actor, id, "x".repeat(NOTE_MAX))).text).toHaveLength(NOTE_MAX);
  });

  it("opens to the person the booking is with and to a manager, and to no other colleague", async () => {
    const id = await newFile();
    await expect(notes.list(colleague.actor, id)).rejects.toMatchObject({ code: "not_your_file" });
    await expect(notes.add(colleague.actor, id, "not mine")).rejects.toMatchObject({ code: "not_your_file" });
    expect(await noteRows(id)).toBe(0);
    await notes.add(manager.actor, id, "from the manager");
    expect(await texts(id)).toEqual(["from the manager"]);
  });

  it("follows a handover: the new holder writes, and one it was handed on from no longer can", async () => {
    const id = await newFile();
    await handover.handOver(agent.actor, id, colleague.id);
    await notes.add(colleague.actor, id, "taken over");
    await handover.handOver(colleague.actor, id, manager.id);
    await expect(notes.add(colleague.actor, id, "too late")).rejects.toMatchObject({ code: "not_your_file" });
    await expect(notes.list(colleague.actor, id)).rejects.toMatchObject({ code: "not_your_file" });
    // The person who made the booking keeps it.
    await notes.add(agent.actor, id, "still here");
    expect(await texts(id)).toEqual(["still here", "taken over"]);
  });

  it("a malformed or unknown id is not found, and nobody writes without the Desk", async () => {
    for (const id of ["nope", uuidv7()]) {
      await expect(notes.list(agent.actor, id)).rejects.toMatchObject({ code: "file_not_found" });
      await expect(notes.add(agent.actor, id, "text")).rejects.toMatchObject({ code: "file_not_found" });
    }
    const id = await newFile();
    const without = { ...agent.actor, permissions: new Set<never>() };
    await expect(notes.add(without, id, "text")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await noteRows(id)).toBe(0);
  });
});
