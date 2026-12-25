import { beforeEach, describe, expect, it, vi } from "vitest";
import { Errors } from "@/server/lib/errors";
import { NOTE_MAX } from "@/server/staffdesk/after-sale-contracts";

/** The note action at the edge the browser calls: who is let in, and what reaches the service. */

const h = vi.hoisted(() => ({ requireCookies: vi.fn(), add: vi.fn() }));
vi.mock("@/server/wiring", () => ({}));
vi.mock("@/server/services/auth.service", () => ({ authService: { requireCookies: h.requireCookies } }));
vi.mock("@/server/staffdesk/desk-actor", () => ({ deskActorFrom: (session: unknown) => session }));
vi.mock("@/server/staffdesk/desk-notes.service", () => ({ deskNotesService: { add: h.add } }));

const { addTeamNote } = await import("../desk-notes");

const FILE = "0190a000-0000-7000-8000-000000000001";
const actor = { id: "staff" };

beforeEach(() => {
  vi.resetAllMocks();
  h.requireCookies.mockResolvedValue(actor);
  h.add.mockResolvedValue({ id: "1", who: "Test Agent", at: "2026-12-25T08:00:00.000Z", text: "hello" });
});

describe("addTeamNote", () => {
  it("asks for the Desk permission and passes the trimmed words on", async () => {
    expect(await addTeamNote({ fileId: FILE, text: "  one\ntwo " })).toMatchObject({ ok: true, data: { id: "1" } });
    expect(h.requireCookies).toHaveBeenCalledWith("desk.use");
    expect(h.add).toHaveBeenCalledWith(actor, FILE, "one\ntwo");
  });

  it.each([
    ["an empty note", { fileId: FILE, text: " \n " }, "text"],
    ["a too long note", { fileId: FILE, text: "x".repeat(NOTE_MAX + 1) }, "text"],
    ["a broken id", { fileId: "nope", text: "hello" }, "fileId"],
  ])("refuses %s before the service", async (_what, input, field) => {
    const result = await addTeamNote(input);
    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fields: { [field]: expect.any(String) } });
    expect(h.add).not.toHaveBeenCalled();
  });

  it("stops a person without the Desk", async () => {
    h.requireCookies.mockRejectedValue(Errors.forbidden());
    expect(await addTeamNote({ fileId: FILE, text: "hello" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(h.add).not.toHaveBeenCalled();
  });
});
