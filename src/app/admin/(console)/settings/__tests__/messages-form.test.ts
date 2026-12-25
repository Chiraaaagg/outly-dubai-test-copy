import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The section "Messages" on Settings (doc 34 §3.6): the field, and what its action hands to the service. */

const mocks = vi.hoisted(() => ({ requireCookies: vi.fn(), update: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/services/auth.service", () => ({ authService: { requireCookies: mocks.requireCookies } }));
vi.mock("@/server/services/settings.service", async (original) => ({ ...(await original<object>()), settingsService: { update: mocks.update } }));

const { MessagesForm } = await import("../messages-form");
const { updateSettingAction } = await import("@/app/admin/_actions/settings");

const ACTOR = { id: "0190a000-0000-7000-8000-000000000001" };
const post = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return updateSettingAction(null, fd);
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireCookies.mockResolvedValue({ actor: ACTOR });
});

describe("Messages on Settings", () => {
  it("one labelled field that stops at 160 and says where the line goes", () => {
    const html = renderToStaticMarkup(createElement(MessagesForm, { line: "Synthetic line." }));
    expect(html).toContain('<label for="after-ticket"');
    expect(html).toMatch(/<textarea[^>]*id="after-ticket"[^>]*>Synthetic line\.<\/textarea>/);
    expect(html).toMatch(/<textarea[^>]*maxLength="160"/i);
    expect(html).toMatch(/<textarea[^>]*aria-describedby="after-ticket-hint"/);
    expect(html).toContain("Added to the WhatsApp ticket message only, not to the email. Leave empty for none.");
    expect(html).not.toMatch(/[–—]/);
  });

  it("asks for settings.edit and passes the line on, an empty one too", async () => {
    expect(await post({ key: "messages", line: "New line." })).toEqual({ ok: true, data: { key: "messages" } });
    expect(mocks.requireCookies).toHaveBeenCalledWith("settings.edit");
    expect(mocks.update).toHaveBeenLastCalledWith(ACTOR, "messages", { line: "New line." });
    await post({ key: "messages", line: "" });
    expect(mocks.update).toHaveBeenLastCalledWith(ACTOR, "messages", { line: "" });
  });

  it("a post without the field does not read as an empty line", async () => {
    await post({ key: "messages" });
    expect(mocks.update).toHaveBeenLastCalledWith(ACTOR, "messages", { line: null });
  });
});
