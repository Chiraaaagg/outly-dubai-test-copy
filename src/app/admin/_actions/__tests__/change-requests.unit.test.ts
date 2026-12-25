import { beforeEach, describe, expect, it, vi } from "vitest";
import { Errors } from "@/server/lib/errors";

/** The two change request actions at the edge the browser calls: who is let in, and what reaches the service. */

const h = vi.hoisted(() => ({ requireCookies: vi.fn(), open: vi.fn(), close: vi.fn() }));
vi.mock("@/server/wiring", () => ({}));
vi.mock("@/server/services/auth.service", () => ({ authService: { requireCookies: h.requireCookies } }));
vi.mock("@/server/staffdesk/change-request.service", () => ({ changeRequestService: { open: h.open, close: h.close } }));

const { openChangeRequest, closeChangeRequest } = await import("../change-requests");

const ID = "0190a000-0000-7000-8000-000000000001";
const actor = { id: "staff" };
const ask = { orderItemId: ID, kind: "name" as const, details: "  Test Client to Test Guest " };

beforeEach(() => {
  vi.resetAllMocks();
  h.requireCookies.mockResolvedValue({ actor });
  h.open.mockResolvedValue({ id: ID });
  h.close.mockResolvedValue({ id: ID });
});

describe("change request actions", () => {
  it("pass the signed-in person and the trimmed words on", async () => {
    expect(await openChangeRequest(ask)).toMatchObject({ ok: true, data: { id: ID } });
    expect(h.open).toHaveBeenCalledWith(actor, { ...ask, details: "Test Client to Test Guest" });
    expect(await closeChangeRequest({ id: ID, outcome: "refused", reason: " No seats left " })).toMatchObject({ ok: true });
    expect(h.close).toHaveBeenCalledWith(actor, { id: ID, outcome: "refused", reason: "No seats left" });
  });

  it.each([
    ["a broken id", { ...ask, orderItemId: "nope" }, "orderItemId"],
    ["an unknown kind", { ...ask, kind: "price" }, "kind"],
    ["too few words", { ...ask, details: "  ab  " }, "details"],
    ["too many words", { ...ask, details: "x".repeat(501) }, "details"],
    ["a broken date", { ...ask, kind: "date", wantedDate: "2026-02-30" }, "wantedDate"],
  ])("refuses %s before the service", async (_what, input, field) => {
    expect(await openChangeRequest(input as never)).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fields: { [field]: expect.any(String) } });
    expect(h.open).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown outcome", { id: ID, outcome: "open" }, "outcome"],
    ["a too long reason", { id: ID, outcome: "refused", reason: "x".repeat(301) }, "reason"],
  ])("refuses %s before the service", async (_what, input, field) => {
    expect(await closeChangeRequest(input as never)).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fields: { [field]: expect.any(String) } });
    expect(h.close).not.toHaveBeenCalled();
  });

  it("stop a person who is not signed in", async () => {
    h.requireCookies.mockRejectedValue(Errors.unauthorized());
    expect(await openChangeRequest(ask)).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect(await closeChangeRequest({ id: ID, outcome: "withdrawn" })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect(h.open).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  });
});
