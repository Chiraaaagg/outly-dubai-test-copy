import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/lib/actor";

/**
 * Final review LOW-1: the privileged re-auth (`requireFreshTotp`) shares the
 * admin TOTP guard with the sign-in step (`completeTotp`) and the approval
 * step-up: one attempt bucket and one replay key per code. A code burned by
 * the sign-in is refused by the re-auth, and the reverse. The database is a
 * small in-memory stand-in for `idempotency_keys` (unique on key, P2002 on a
 * duplicate); the authenticator check is replaced so no real secret is used.
 */

const state = vi.hoisted(() => ({
  /** The one code the synthetic authenticator shows in this window. */
  code: "123456",
  burned: new Map<string, string>(), // key -> scope
  rateLimitCalls: [] as { key: string; limit: number; windowSeconds: number }[],
}));

vi.mock("@/server/lib/db", () => ({
  prisma: {
    idempotencyKey: {
      create: vi.fn(async ({ data }: { data: { key: string; scope: string } }) => {
        if (state.burned.has(data.key)) {
          const { uniqueViolation } = await import("./_prisma-unique-violation");
          throw uniqueViolation();
        }
        state.burned.set(data.key, data.scope);
        return data;
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    adminUser: { update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 0 })) },
  },
  TX_OPTIONS: {},
}));
vi.mock("@/server/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/lib/rate-limit")>()),
  enforceRateLimit: vi.fn(async (opts: { key: string; limit: number; windowSeconds: number }) => {
    state.rateLimitCalls.push({ key: opts.key, limit: opts.limit, windowSeconds: opts.windowSeconds });
    return { allowed: true, remaining: 1, retryAfterSeconds: 0, limit: opts.limit };
  }),
}));
vi.mock("@/server/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/server/repositories/admin.repo", () => ({
  adminRepo: {
    findTotpSecret: vi.fn(async () => ({ totpEnabled: true, totpSecretEncrypted: "synthetic-stored-secret", email: "zz-unit@outlyy.test", status: "active", deletedAt: null })),
  },
}));
vi.mock("@/server/lib/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/lib/crypto")>()),
  openTotpSecret: vi.fn(() => ({ secret: "SYNTHETICSECRET", legacy: false })),
  verifyTotp: vi.fn((_secret: string, code: string) => code.replace(/\s+/g, "") === state.code),
}));

const USER = "0190a000-0000-7000-8000-0000000000aa";
const CODE = state.code;
const actor: Actor = { type: "admin", id: USER, roles: ["admin"], permissions: new Set(), ipHash: "synthetic-ip-hash", userAgent: "vitest" };

async function load() {
  const auth = await import("../auth.service");
  vi.spyOn(auth.authService, "createSession").mockResolvedValue({ token: "synthetic-session", expiresAt: new Date(Date.now() + 3600_000), sessionId: "synthetic-sid" });
  const { signPendingToken } = await import("@/server/lib/session");
  const signIn = async (code: string) => auth.authService.completeTotp({ pendingToken: await signPendingToken({ sub: USER, stage: "totp" }), code });
  return { auth, signIn };
}

describe("shared admin TOTP guard (LOW-1)", () => {
  beforeEach(() => {
    state.burned.clear();
    state.rateLimitCalls.length = 0;
  });

  it("a code consumed by the sign-in cannot be reused for the privileged re-auth", async () => {
    const { auth, signIn } = await load();
    await expect(signIn(CODE)).resolves.toMatchObject({ sessionId: "synthetic-sid" });
    await expect(auth.requireFreshTotp(actor, CODE)).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/already used/) });
    // Spaces in the typed code do not make it a different code.
    await expect(auth.requireFreshTotp(actor, "123 456")).rejects.toMatchObject({ status: 401 });
  });

  it("a code consumed by the re-auth cannot be reused to sign in", async () => {
    const { auth, signIn } = await load();
    await expect(auth.requireFreshTotp(actor, CODE)).resolves.toBeUndefined();
    await expect(signIn(CODE)).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/already used/) });
  });

  it("both paths burn the code under the same key and scope", async () => {
    const { auth } = await load();
    await auth.requireFreshTotp(actor, CODE);
    expect([...state.burned.entries()]).toEqual([[auth.adminTotpReplayKey(USER, CODE), auth.ADMIN_TOTP_REPLAY_SCOPE]]);
    expect(auth.ADMIN_TOTP_REPLAY_SCOPE).toBe("admin_totp");
    expect(auth.adminTotpReplayKey(USER, "123 456")).toBe(auth.adminTotpReplayKey(USER, CODE));
    expect(auth.adminTotpReplayKey(USER, CODE).startsWith(`totp:${USER}:`)).toBe(true);
  });

  it("both paths charge the one attempt bucket with the one budget", async () => {
    const { auth, signIn } = await load();
    await signIn(CODE);
    await auth.requireFreshTotp(actor, "654321").catch(() => {}); // a wrong code still spends an attempt
    const expected = { key: `admin_totp:${USER}`, limit: 8, windowSeconds: 600 };
    expect(state.rateLimitCalls).toEqual([expected, expected]);
    expect(auth.adminTotpAttemptKey(USER)).toBe(expected.key);
    expect(auth.ADMIN_TOTP_ATTEMPTS).toEqual({ limit: 8, windowSeconds: 600 });
  });

  it("a missing code is refused before any attempt is charged", async () => {
    const { auth } = await load();
    await expect(auth.requireFreshTotp(actor, undefined)).rejects.toMatchObject({ code: "TOTP_REQUIRED" });
    await expect(auth.requireFreshTotp(actor, "  ")).rejects.toMatchObject({ code: "TOTP_REQUIRED" });
    expect(state.rateLimitCalls).toEqual([]);
  });
});
