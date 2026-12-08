import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Actor } from "../../lib/actor";
import { ROLE_PERMISSIONS } from "../../lib/permissions";
import { assertDisposableDb, cleanupPeople, createStaff, dbEnabled, runId, type StaffFixture } from "../../__tests__/helpers/fixtures";

/**
 * Audit L1 on the disposable database: the last-admin guard in
 * authService.updateUser holds under concurrency.
 *
 * Two active, MFA-enabled admins A and B. A demotes B while B suspends A, at
 * the same time. Exactly one request may win; the other must be refused
 * (never a 500), and at least one active admin must be left.
 *
 *  - "forced overlap" holds a row lock on both admin rows so both requests
 *    run their guard reads before either can write, then releases it. Both
 *    guards see one other admin and pass, so only SERIALIZABLE (the SSI
 *    read/write cycle) can stop the second write: the loser's error is the
 *    retryable serialization conflict.
 *  - "plain race" fires both requests with no help. Whichever way the timing
 *    falls (SSI abort, the guard seeing zero other admins, or the suspended
 *    admin failing its own fresh TOTP check with a 403), the outcome is the
 *    same: one change lands, one admin is left.
 *
 * The guard counts every active MFA admin in the database, so each scenario
 * makes its pair the only ones: active MFA admins not created by this run are
 * suspended for the scenario and restored in afterAll. Staff are synthetic
 * (`zz-sec-<run>-`) with random TOTP secrets for this run only. Rows are
 * removed in afterAll; audit rows stay (append-only).
 */

const RUN = runId();

/** RFC 6238 code for `at`, as an authenticator app would show it (as in n2-approvals.db.test.ts). */
function totpAt(secretB32: string, at: Date): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secretB32.replace(/=+$/, "")) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 30_000)));
  const h = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

describe.skipIf(!dbEnabled)("L1: concurrent demotion of the last two admins (updateUser)", () => {
  let prisma: typeof import("../../lib/db").prisma;
  let auth: typeof import("../auth.service").authService;
  /** Separate client with its own small pool, for the lock holder and the lock poll only. */
  let side: PrismaClient;
  const secrets = new Map<string, string>();
  const staff: Record<string, StaffFixture> = {};
  /** Active MFA admins from outside this run that a scenario suspended; restored in afterAll. */
  const parked = new Set<string>();

  const actor = (label: string): Actor => ({
    type: "admin",
    id: staff[label].id,
    displayName: `Fixture ${label}`,
    roles: ["admin"],
    permissions: new Set(ROLE_PERMISSIONS.admin),
  });
  const code = (label: string) => totpAt(secrets.get(label)!, new Date());

  const ACTIVE_MFA_ADMIN = { deletedAt: null, status: "active", totpEnabled: true, roles: { some: { role: { code: "admin" } } } } as const;

  /** Two fresh admins with TOTP secrets, made the only active MFA admins in the database. */
  async function adminPair(a: string, b: string): Promise<[string, string]> {
    const { encryptSecret, generateTotpSecret } = await import("../../lib/crypto");
    for (const label of [a, b]) {
      staff[label] = await createStaff(RUN, label, ["admin"]);
      const secret = generateTotpSecret();
      secrets.set(label, secret);
      await prisma.adminUser.update({ where: { id: staff[label].id }, data: { totpSecretEncrypted: encryptSecret(secret) } });
    }
    const pair = [staff[a].id, staff[b].id];
    const others = await prisma.adminUser.findMany({ where: { ...ACTIVE_MFA_ADMIN, id: { notIn: pair } }, select: { id: true, email: true } });
    for (const o of others) if (!o.email.startsWith(`zz-sec-${RUN}-`)) parked.add(o.id);
    await prisma.adminUser.updateMany({ where: { id: { in: others.map((o) => o.id) } }, data: { status: "suspended" } });
    expect(await prisma.adminUser.count({ where: ACTIVE_MFA_ADMIN })).toBe(2);
    return [staff[a].id, staff[b].id];
  }

  const activeAdminsAmong = (ids: string[]) => prisma.adminUser.count({ where: { ...ACTIVE_MFA_ADMIN, id: { in: ids } } });

  /**
   * Poll from a connection of the side client (not the holder's, not the
   * app pool) until `n` backends are blocked on a row lock (not an advisory
   * or relation lock).
   */
  async function waitForLockWaiters(n: number, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const [{ waiting }] = await side.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event IN ('transactionid', 'tuple')
          AND pid <> pg_backend_pid()`;
      if (waiting >= n) return;
      if (Date.now() > deadline) throw new Error(`expected ${n} requests blocked on the held row lock, saw ${waiting}; did a request fail before its write?`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /** Exactly one fulfilled and one rejected; returns the rejection reason. */
  function oneWinnerOneLoser(results: PromiseSettledResult<unknown>[]): { status?: number; code?: string; retryable?: boolean } {
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won, `rejections: ${lost.map((r) => String(r.reason)).join(" | ")}`).toHaveLength(1);
    expect(lost).toHaveLength(1);
    return lost[0].reason;
  }

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    ({ authService: auth } = await import("../auth.service"));

    // Forced overlap needs four connections at once: the holder transaction
    // and the lock poll (side client, below) plus the two updateUser
    // transactions blocked on the held rows (app pool). Prisma's default pool
    // is num_cpus * 2 + 1, which can be 3 on a 1-core runner, so sharing the
    // app pool would time the poll out (P2024). The side client gets its own
    // pool of exactly 2; the app pool only has to hold the 2 blocked requests.
    const url = new URL(process.env.DATABASE_URL!);
    const appLimit = url.searchParams.get("connection_limit");
    if (appLimit !== null && Number(appLimit) < 2) {
      throw new Error(`DATABASE_URL sets connection_limit=${appLimit}; this suite needs at least 2 app connections for the two concurrent updateUser transactions.`);
    }
    url.searchParams.set("connection_limit", "2");
    side = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  });

  afterAll(async () => {
    await side?.$disconnect();
    if (!prisma) return;
    try {
      if (parked.size) await prisma.adminUser.updateMany({ where: { id: { in: [...parked] } }, data: { status: "active" } });
    } finally {
      const ids = Object.values(staff).map((s) => s.id);
      // LOW-1: the re-auth shares the sign-in/step-up replay keys (scope admin_totp) but charges its own
      // `admin_reauth:<id>` attempt bucket; clear both buckets and the replay rows.
      await prisma.rateLimitBucket.deleteMany({ where: { key: { in: ids.flatMap((id) => [`admin_totp:${id}`, `admin_reauth:${id}`]) } } }).catch(() => {});
      await prisma.idempotencyKey.deleteMany({ where: { scope: "admin_totp", OR: ids.map((id) => ({ key: { startsWith: `totp:${id}:` } })) } });
      await cleanupPeople(RUN);
    }
  });

  it("forced overlap: both guards pass, the database aborts one write with a retryable 409, one admin is left", async () => {
    const [a, b] = await adminPair("fa", "fb");
    // A box rather than a bare `let`: the callback assigns it, which control-flow
    // narrowing cannot see, so a plain variable would read as always undefined.
    const inflight: { calls?: Promise<PromiseSettledResult<unknown>[]> } = {};
    // Hold both admin rows so each request gets through its guard read and then
    // blocks on its first write (A's role insert checks B's row; B's update of
    // A's row). Release only once both are waiting. The holder runs on the
    // side client, so it never takes a connection the requests need.
    try {
      await side.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM admin_users WHERE id IN (${a}::uuid, ${b}::uuid) FOR UPDATE`;
          inflight.calls = Promise.allSettled([
            auth.updateUser(actor("fa"), b, { roles: ["ops"], totpCode: code("fa") }),
            auth.updateUser(actor("fb"), a, { status: "suspended", totpCode: code("fb") }),
          ]);
          await waitForLockWaiters(2);
        },
        { maxWait: 10_000, timeout: 30_000 },
      );
    } finally {
      // If the hold failed (for example the poll timed out), the rollback
      // releases the rows and both requests carry on. Let them finish here so
      // they cannot run into the next test or afterAll. allSettled never
      // rejects, so the original error still propagates.
      if (inflight.calls) await inflight.calls;
    }
    if (!inflight.calls) throw new Error("the requests were never started");
    const conflict = oneWinnerOneLoser(await inflight.calls);
    // Both guards saw one other admin, so only the SSI abort can have stopped the loser.
    expect(conflict).toMatchObject({ status: 409, code: "CONFLICT", retryable: true });
    expect(await activeAdminsAmong([a, b])).toBe(1);
    // The loser's audit row rolled back with its change.
    expect(await prisma.auditLog.count({ where: { action: "users.update", entityId: { in: [a, b] } } })).toBe(1);
  });

  it("plain race: exactly one demotion or suspension lands, the other is refused, one admin is left", async () => {
    const [a, b] = await adminPair("ra", "rb");
    const results = await Promise.allSettled([
      auth.updateUser(actor("ra"), b, { roles: ["ops"], totpCode: code("ra") }),
      auth.updateUser(actor("rb"), a, { status: "suspended", totpCode: code("rb") }),
    ]);
    const loser = oneWinnerOneLoser(results);
    // The loser is either a 409 (SSI abort, or the guard seeing no other
    // admin), or, when B's suspension of A commits before A's request
    // re-authenticates, A's own 403: a suspended admin cannot pass the fresh
    // TOTP check. Both refuse the change; neither may be a 500.
    expect([`409 CONFLICT`, `403 TOTP_ENROLMENT_REQUIRED`], `loser: ${String(loser)}`).toContain(`${loser?.status} ${loser?.code}`);
    expect(await activeAdminsAmong([a, b])).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "users.update", entityId: { in: [a, b] } } })).toBe(1);
  });
});
