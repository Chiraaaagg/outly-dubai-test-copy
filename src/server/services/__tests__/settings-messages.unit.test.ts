import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "../../lib/actor";

/** The line after the ticket (doc 34 §4.6): what is read, what is refused, and the audit row. No database. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), audit: vi.fn() }));
vi.mock("../../repositories/settings.repo", () => ({ settingsRepo: { get: mocks.get, set: mocks.set } }));
vi.mock("../../lib/audit", () => ({ audit: mocks.audit }));

import { AFTER_TICKET_LINE_DEFAULT } from "@/lib/ticket-lines";
import { settingKeySchema } from "../../schemas/admin.schemas";
import { settingsService } from "../settings.service";

const KEY = "messages.after_ticket_line";
const actor = (...permissions: string[]) => ({ type: "admin", id: "0190a000-0000-7000-8000-000000000001", roles: ["admin"], permissions: new Set(permissions) }) as unknown as Actor;
const fields = (p: Promise<unknown>) => p.then(() => "saved", (e: { details?: { fields?: unknown } }) => e.details?.fields);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(null);
});

describe("line after the ticket", () => {
  it("no row: the default. A stored empty line: none", async () => {
    expect(await settingsService.messages()).toEqual({ line: AFTER_TICKET_LINE_DEFAULT });
    mocks.get.mockResolvedValue({ line: "" });
    expect(await settingsService.messages()).toEqual({ line: "" });
    expect(mocks.get).toHaveBeenCalledWith(KEY, null);
  });

  it("a bad stored value is left out, never sent and never replaced by the default", async () => {
    for (const bad of ["text", 5, [], {}, { line: null }, { line: "See https://example.test" }, { line: "One\ntwo" }, { line: "<b>x</b>" }, { line: "x".repeat(161) }]) {
      mocks.get.mockResolvedValue(bad);
      expect(await settingsService.messages(), JSON.stringify(bad)).toEqual({ line: "" });
    }
  });

  it("saves the trimmed line, or an empty one, under its own key, with the values before and after in the audit row", async () => {
    const admin = actor("settings.edit");
    mocks.get.mockResolvedValue({ line: "Old line." });
    await settingsService.update(admin, "messages", { line: "  New line.\n" });
    expect(mocks.set).toHaveBeenCalledWith(KEY, { line: "New line." }, admin.id);
    expect(mocks.audit).toHaveBeenCalledWith(admin, "settings.update", { type: "setting", id: KEY }, { before: { line: "Old line." }, after: { line: "New line." } });

    await settingsService.update(admin, "messages", { line: "" });
    expect(mocks.set).toHaveBeenLastCalledWith(KEY, { line: "" }, admin.id);
    expect(settingKeySchema.safeParse("messages").success).toBe(true);
  });

  it("refuses a line break, a link, markup, more than 160 characters and a missing line, and writes nothing", async () => {
    const save = (value: unknown) => fields(settingsService.update(actor("settings.edit"), "messages", value));
    for (const line of ["One\ntwo", "Go to outlyy.com", "*Offer*"]) expect(await save({ line }), line).toEqual({ line: "One sentence, no links." });
    expect(await save({ line: "x".repeat(161) })).toEqual({ line: "160 characters at most." });
    expect(await save({ line: "x".repeat(160) })).toBe("saved");
    mocks.set.mockClear();
    expect(await save({ line: null })).toHaveProperty("line");
    await expect(settingsService.update(actor("reports.view"), "messages", { line: "x" })).rejects.toMatchObject({ status: 403 });
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
