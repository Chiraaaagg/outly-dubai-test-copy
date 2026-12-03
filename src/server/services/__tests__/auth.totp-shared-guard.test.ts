import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/lib/actor";

/**
 * Final review LOW-1: the privileged re-auth (`requireFreshTotp`) shares the
 * admin TOTP replay guard with the sign-in step (`completeTotp`) and the
 * approval step-up: one replay key per code. A code burned by the sign-in is
 * refused by the re-auth, and the reverse. Attempt buckets stay separate: the
 * sign-in and the step-up share `admin_totp:<id>` as before, the re-auth has
 * `admin_reauth:<id>`, so re-auths cannot lock an admin out of signing in
 * (rate-limit buckets count successful calls too). The database is a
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

  it("the sign-in and the re-auth charge separate attempt buckets with the same budget", async () => {
    const { auth, signIn } = await load();
    await signIn(CODE);
    await auth.requireFreshTotp(actor, "654321").catch(() => {}); // a wrong code still spends an attempt
    const signInBucket = { key: `admin_totp:${USER}`, limit: 8, windowSeconds: 600 };
    const reauthBucket = { key: `admin_reauth:${USER}`, limit: 8, windowSeconds: 600 };
    expect(state.rateLimitCalls).toEqual([signInBucket, reauthBucket]);
    // The sign-in bucket is the one it had before LOW-1, still shared with the approval step-up.
    expect(auth.adminTotpAttemptKey(USER)).toBe(signInBucket.key);
    expect(auth.ADMIN_TOTP_ATTEMPTS).toEqual({ limit: 8, windowSeconds: 600 });
    expect(auth.adminReauthAttemptKey(USER)).toBe(reauthBucket.key);
    expect(auth.ADMIN_REAUTH_ATTEMPTS).toEqual({ limit: 8, windowSeconds: 600 });
    expect(auth.adminReauthAttemptKey(USER)).not.toBe(auth.adminTotpAttemptKey(USER));
  });

  it("re-auths never spend the sign-in bucket, even many in a row", async () => {
    const { auth } = await load();
    for (let i = 0; i < 10; i++) await auth.requireFreshTotp(actor, "000000").catch(() => {});
    expect(state.rateLimitCalls).toHaveLength(10);
    expect(state.rateLimitCalls.every((c) => c.key === `admin_reauth:${USER}`)).toBe(true);
  });

  it("a code consumed by the approval step-up cannot be reused for the re-auth, and both keep their own bucket", async () => {
    const { auth } = await load();
    const { verifyStepUp } = await import("../approval.service");
    await expect(verifyStepUp(actor, CODE)).resolves.toBeNull();
    await expect(auth.requireFreshTotp(actor, CODE)).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/already used/) });
    expect(state.rateLimitCalls.map((c) => c.key)).toEqual([`admin_totp:${USER}`, `admin_reauth:${USER}`]);
  });

  it("a missing code is refused before any attempt is charged", async () => {
    const { auth } = await load();
    await expect(auth.requireFreshTotp(actor, undefined)).rejects.toMatchObject({ code: "TOTP_REQUIRED" });
    await expect(auth.requireFreshTotp(actor, "  ")).rejects.toMatchObject({ code: "TOTP_REQUIRED" });
    expect(state.rateLimitCalls).toEqual([]);
  });
});
