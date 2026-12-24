import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "../../lib/actor";

const mocks = vi.hoisted(() => ({
  setting: { findUnique: vi.fn(), upsert: vi.fn() },
  queryRaw: vi.fn(),
  audit: vi.fn(),
  hasFullRights: vi.fn(),
  requireFreshTotp: vi.fn(),
  findById: vi.fn(),
}));
vi.mock("../../lib/db", () => {
  const tx = { setting: mocks.setting, $queryRaw: mocks.queryRaw };
  return { prisma: { ...tx, $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) }, TX_OPTIONS: {} };
});
vi.mock("../../lib/audit", () => ({ audit: mocks.audit }));
vi.mock("../../services/approval.service", () => ({ hasFullRights: mocks.hasFullRights }));
vi.mock("../../services/auth.service", () => ({ requireFreshTotp: mocks.requireFreshTotp }));
vi.mock("../../repositories/admin.repo", () => ({ adminRepo: { findById: mocks.findById } }));

import { DESK_REFUSALS, type DeskRefusalCode } from "../contracts";
import { deskActorFrom, loadDeskActor } from "../desk-actor";
import { parseDeskLimits, readDeskLimits, updateDeskLimits } from "../desk-limits";
import { deskRefusal, deskRefusalCode, isDeskRefusal } from "../desk-refusal";

/** The Desk's shared small parts: limits, refusals and who acts (doc 31 §2.11, §2.12). Synthetic amounts. */

const STAFF = "0190a000-0000-7000-8000-000000000001";
const VALID = {
  maxOrderSellAedMinor: 350_000,
  approvalFromTotalAedMinor: 250_000,
  maxNetPerBookingMinor: 50_000,
  maxNetPerStaffPerDayMinor: 250_000,
  minWalletAfterMinor: 1_000,
  maxItemsPerOrder: 1,
  maxDeskUncapturedHolds: 3,
  maxDeskRiskyPaymentsPer15Min: 5,
  staffReadsPerMinute: 6,
  pilotStaffIds: [STAFF],
};
const admin = { type: "admin", id: STAFF, roles: ["admin"], permissions: new Set() } as unknown as Actor;

beforeEach(() => vi.resetAllMocks());

describe("desk limits", () => {
  it("reads a complete row and fills only the two narrow defaults", () => {
    expect(parseDeskLimits(VALID)).toEqual({ ...VALID, linkCurrencies: ["AED"], linkMaxHours: 24 });
  });

  it("the approval limit may be lower than AED 2,500, never higher", () => {
    expect(parseDeskLimits({ ...VALID, approvalFromTotalAedMinor: 100_000 })?.approvalFromTotalAedMinor).toBe(100_000);
    expect(parseDeskLimits({ ...VALID, approvalFromTotalAedMinor: 250_001 })).toBeNull();
    expect(parseDeskLimits({ ...VALID, approvalFromTotalAedMinor: 0 })).toBeNull();
  });

  it("answers nothing when any amount is missing, the wallet floor included", () => {
    for (const key of Object.keys(VALID)) {
      const { [key as keyof typeof VALID]: _gone, ...rest } = VALID;
      expect(parseDeskLimits(rest), key).toBeNull();
    }
  });

  it("refuses text, fractions, unknown fields and a link longer than 24 hours", () => {
    for (const bad of [null, undefined, [], "x", { ...VALID, maxOrderSellAedMinor: "350000" }, { ...VALID, minWalletAfterMinor: 1.5 }, { ...VALID, maxOrderSell: 1 }, { ...VALID, linkMaxHours: 25 }, { ...VALID, linkCurrencies: [] }]) {
      expect(parseDeskLimits(bad)).toBeNull();
    }
  });

  it("reads the database every time", async () => {
    mocks.setting.findUnique.mockResolvedValueOnce({ value: VALID }).mockResolvedValueOnce(null);
    expect((await readDeskLimits())?.maxOrderSellAedMinor).toBe(350_000);
    expect(await readDeskLimits()).toBeNull();
  });

  it("a change needs full rights, valid values and a fresh code, in that order", async () => {
    mocks.hasFullRights.mockReturnValue(false);
    await expect(updateDeskLimits(admin, VALID, "000000")).rejects.toMatchObject({ status: 403 });

    mocks.hasFullRights.mockReturnValue(true);
    await expect(updateDeskLimits(admin, { ...VALID, approvalFromTotalAedMinor: 300_000 }, "000000")).rejects.toMatchObject({ status: 422 });
    expect(mocks.requireFreshTotp).not.toHaveBeenCalled();

    mocks.requireFreshTotp.mockRejectedValueOnce(new Error("no code"));
    await expect(updateDeskLimits(admin, VALID, undefined)).rejects.toThrow("no code");
    expect(mocks.setting.upsert).not.toHaveBeenCalled();
  });

  it("writes the row and an audit row with the values before and after", async () => {
    mocks.hasFullRights.mockReturnValue(true);
    mocks.queryRaw.mockResolvedValue([{ value: { old: true } }]);
    const saved = await updateDeskLimits(admin, VALID, "000000");
    expect(mocks.requireFreshTotp).toHaveBeenCalledWith(admin, "000000");
    expect(mocks.setting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "staff_desk.limits" }, update: { value: saved, updatedBy: STAFF } }));
    expect(mocks.audit).toHaveBeenCalledWith(admin, "desk.limits_changed", { type: "setting", id: "staff_desk.limits" }, { before: { old: true }, after: saved }, expect.anything());
  });
});

describe("desk refusals", () => {
  it("every code gives its own text and a client-error or unavailable status", () => {
    for (const code of Object.keys(DESK_REFUSALS) as DeskRefusalCode[]) {
      const err = deskRefusal(code);
      expect(err.message).toBe(DESK_REFUSALS[code]);
      expect([403, 404, 409, 422, 429, 503], code).toContain(err.status);
      expect(deskRefusalCode(err)).toBe(code);
      expect(isDeskRefusal(err, code)).toBe(true);
    }
  });

  it("another error is not a Desk refusal", () => {
    expect(deskRefusalCode(new Error("payment_open"))).toBeNull();
    expect(isDeskRefusal(deskRefusal("payment_open"), "desk_off")).toBe(false);
  });
});

describe("desk actor", () => {
  it("is a signed-in person, never the system, a customer or a session without an id", () => {
    expect(deskActorFrom({ actor: admin, sessionId: "s1" })).toMatchObject({ id: STAFF, sessionId: "s1" });
    for (const actor of [{ ...admin, type: "system" }, { ...admin, type: "customer" }, { ...admin, id: null }]) {
      expect(() => deskActorFrom({ actor: actor as unknown as Actor, sessionId: "s1" })).toThrow();
    }
    expect(() => deskActorFrom({ actor: admin, sessionId: "" })).toThrow();
  });

  it("someone who left, is suspended or has no authenticator cannot be acted for", async () => {
    const person = { id: STAFF, email: "zz@outlyy.test", fullName: "ZZ", whatsappDisplayName: null, status: "active", totpEnabled: true, roles: ["agent", "desk_agent"], permissions: ["desk.commit"] };
    mocks.findById.mockResolvedValueOnce(person);
    expect(await loadDeskActor(STAFF, "s1")).toMatchObject({ type: "agent", id: STAFF, sessionId: "s1" });
    for (const row of [null, { ...person, status: "suspended" }, { ...person, totpEnabled: false }]) {
      mocks.findById.mockResolvedValueOnce(row);
      expect(await loadDeskActor(STAFF, "s1")).toBeNull();
    }
  });
});
