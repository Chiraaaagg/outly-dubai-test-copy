import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "../../lib/actor";
import { ROLE_PERMISSIONS, type RoleCode } from "../../lib/permissions";

/**
 * A person added later sells only after both steps the owner takes: the Desk role under
 * Users and the tick in Settings, in either order (doc 31 §2.11, §2.12). The person, the
 * limits and the sale's first gates are the real code over a small in-memory store; a
 * complete sale is desk-commit.db.test.ts. Synthetic people and amounts.
 */

const NEW = "0190a000-0000-7000-8000-0000000000c1";
const OWNER = "0190a000-0000-7000-8000-0000000000c2";
const SESSION = "0190a000-0000-7000-8000-0000000000c3";
const FILE = "0190a000-0000-7000-8000-0000000000c4";
const QUOTE = "0190a000-0000-7000-8000-0000000000c5";

const store = vi.hoisted(() => ({ roles: [] as string[], status: "active", totpEnabled: true, limits: null as unknown }));

vi.mock("../../lib/db", async () => {
  const { ROLE_PERMISSIONS: bundles } = await import("../../lib/permissions");
  const none = async () => null;
  const db = {
    adminUser: {
      findFirst: async ({ where }: { where: { id?: string } }) => ({
        id: where.id,
        email: "new@example.test",
        fullName: "Test New",
        status: store.status,
        totpEnabled: store.totpEnabled,
        whatsappDisplayName: null,
        photoUrl: null,
        lastLoginAt: null,
        createdAt: new Date(0),
        availability: null,
        roles: store.roles.map((code) => ({ role: { code, permissions: bundles[code as RoleCode].map((permission) => ({ permission })) } })),
      }),
    },
    setting: {
      findUnique: async () => (store.limits ? { value: store.limits } : null),
      upsert: async ({ update }: { update: { value: unknown } }) => void (store.limits = update.value),
    },
    // The file is the new person's own and has no sale yet; no quote is stored, which is the first thing asked after the person.
    deskFile: { findUnique: async () => ({ inquiryId: "0190a000-0000-7000-8000-0000000000c4", createdBy: "0190a000-0000-7000-8000-0000000000c1", approvalRequestedBy: null, movedToManualAt: null }) },
    inquiry: { findUniqueOrThrow: async () => ({ convertedOrderId: null }) },
    order: { findFirst: none },
    deskPayLink: { findFirst: none },
    quote: { findUnique: none },
    $queryRaw: async () => [],
  };
  return { prisma: { ...db, $transaction: (fn: (tx: typeof db) => unknown) => fn(db) }, TX_OPTIONS: {} };
});
vi.mock("../../lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("../../services/approval.service", () => ({ hasFullRights: () => true }));
vi.mock("../../services/auth.service", () => ({ requireFreshTotp: async () => undefined }));

const { createDeskCommit } = await import("../desk-commit");
const { loadDeskActor } = await import("../desk-actor");
const { readDeskLimits, updateDeskLimits } = await import("../desk-limits");
const { deskStatusService } = await import("../desk-status.service");

const owner = { type: "admin", id: OWNER, roles: ["admin"], permissions: new Set(ROLE_PERMISSIONS.admin) } as Actor;
const LIMITS = { maxOrderSellAedMinor: 350_000, approvalFromTotalAedMinor: 250_000, maxNetPerBookingMinor: 50_000, maxNetPerStaffPerDayMinor: 250_000, minWalletAfterMinor: 0, maxItemsPerOrder: 1, maxDeskUncapturedHolds: 3, maxDeskRiskyPaymentsPer15Min: 5, staffReadsPerMinute: 6 };
const tick = (...ids: string[]) => updateDeskLimits(owner, { ...LIMITS, pilotStaffIds: ids }, "000000");

type Deps = Parameters<typeof createDeskCommit>[0];
const desk = createDeskCommit({ enabled: () => true, linksEnabled: () => true, limits: () => readDeskLimits(), now: () => new Date() } as unknown as Deps);

const person = async () => {
  const actor = await loadDeskActor(NEW, SESSION);
  if (!actor) throw new Error("the person cannot sign in");
  return actor;
};
const sell = async () => desk.commit({ actor: await person(), fileId: FILE, quoteId: QUOTE, approveOwn: false, payLinkId: null });
/** Past every question about the person: the sale now asks for the checked price, and this store has none. */
const PERSON_ACCEPTED = { code: "quote_mismatch" };

beforeEach(() => Object.assign(store, { roles: ["agent"], status: "active", totpEnabled: true, limits: null }));

describe("a newly added agent", () => {
  it.each<RoleCode>(["desk_agent", "desk_approver"])("%s, given on top of an existing role: sells after the role and the tick, not after one of them", async (role) => {
    await tick();
    await expect(sell()).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    store.roles = ["agent", role];
    await expect(sell()).rejects.toMatchObject({ code: "not_pilot_user" });
    expect(await deskStatusService.sellStop(await person())).toBe("not_pilot_user");

    await tick(NEW);
    await expect(sell()).rejects.toMatchObject(PERSON_ACCEPTED);
    expect(await deskStatusService.sellStop(await person())).toBeNull();
  });

  it("the tick alone sells nothing", async () => {
    await tick(NEW);
    await expect(sell()).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("stops at once when the role, the tick or the account is taken away", async () => {
    store.roles = ["desk_agent"];
    await tick(NEW);
    await expect(sell()).rejects.toMatchObject(PERSON_ACCEPTED);

    await tick();
    await expect(sell()).rejects.toMatchObject({ code: "not_pilot_user" });

    await tick(NEW);
    store.roles = ["agent"];
    await expect(sell()).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    store.roles = ["desk_agent"];
    store.status = "suspended";
    expect(await loadDeskActor(NEW, SESSION)).toBeNull();
  });
});

describe("saving the limits", () => {
  it("works with nobody ticked, and with the id of someone who left", async () => {
    expect((await tick()).pilotStaffIds).toEqual([]);
    const LEFT = "0190a000-0000-7000-8000-0000000000c9";
    expect((await tick(LEFT, NEW)).pilotStaffIds).toEqual([LEFT, NEW]);
    expect((await readDeskLimits())?.pilotStaffIds).toEqual([LEFT, NEW]);
  });
});
