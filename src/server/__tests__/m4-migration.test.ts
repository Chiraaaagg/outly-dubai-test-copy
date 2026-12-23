import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { isSupabaseLocalTarget } from "../../../vitest.suites.mjs";
import { dbEnabled, runId } from "./helpers/fixtures";
import { catalogSnapshot, createScratchDb, deploy, migrationNames, resolveRolledBack, type ScratchDb } from "./helpers/scratch-db";

/**
 * Audit M4 (20261203120000_m4_explicit_rls_sensitive_tables) where the state
 * is NOT what the history leaves behind. migration-safety.test.ts covers the
 * normal case, where M4 has nothing to do, takes no lock and changes nothing.
 *
 * Each case gets its own scratch database next to the guarded test database
 * (helpers/scratch-db.ts, the migration safety suite's guards), built from
 * every migration before M4, sets up its own state, and is dropped after.
 *
 * Production migrates as a non-superuser that owns the tables. The test user
 * is a superuser, and a superuser may alter any table, so the cases that need
 * Postgres's own ownership and grantor rules run M4 as `zz_m4_mig_<run>`: a
 * NOLOGIN, non-superuser role that inherits the test user's privileges (so it
 * acts as the owner of everything the migrations created, `_prisma_migrations`
 * included). The connection still logs in as the test user, which then takes
 * that role for the session (`options=-c role=...`, the same channel the
 * migration safety suite uses for lock_timeout); each such case first proves
 * the session really is that role and not a superuser.
 *
 *  (c) a named table is missing: refused, nothing changed;
 *  (b) a table with RLS off belongs to a role the migrator has no privileges
 *      of: refused and rolled back whole (orders, also RLS off and fixable,
 *      stays off);
 *  (d) a table with RLS on, belonging to that role, carries an `anon` grant
 *      made by it: refused in the pre-check, before any ALTER or REVOKE
 *      (orders stays RLS off, a revocable grant elsewhere stays);
 *  (a) RLS off on orders, table, column and sequence grants held by the API
 *      roles: M4 applies, enables RLS without FORCE, revokes everything.
 *
 * Roles are cluster-wide: afterAll drops them even when a database drop fails.
 * Every value is synthetic.
 */

const M4 = "20261203120000_m4_explicit_rls_sensitive_tables";
const ALL = migrationNames();
const BEFORE_M4 = ALL.slice(0, ALL.indexOf(M4));
const WITH_M4 = ALL.slice(0, ALL.indexOf(M4) + 1);
const RUN = runId();
/** Owns one table in cases (b) and (d); the migrator has no privileges of it. */
const OWNER = `zz_m4_owner_${RUN}`;
/** The non-superuser migrator. */
const MIG = `zz_m4_mig_${RUN}`;

/** PG17 only (vitest.suites.mjs PG17_ONLY_SUITES): creates scratch databases and roles. */
const excludedHere = isSupabaseLocalTarget();

describe.skipIf(!dbEnabled || excludedHere)("migration M4: explicit RLS on the 38 sweep-only tables, off the normal path", () => {
  let main: PrismaClient;

  /** The same URL, with the session taking the non-superuser migrator role. */
  const asMig = (url: string) => {
    const u = new URL(url);
    u.searchParams.set("options", `-c role=${MIG}`);
    return u.toString();
  };

  const q = <T>(db: ScratchDb, sql: string, ...args: unknown[]) => db.client.$queryRawUnsafe<T>(sql, ...args);
  const applied = async (db: ScratchDb) => {
    const [r] = await q<{ n: bigint }[]>(db, `SELECT count(*) AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`, M4);
    return Number(r.n);
  };
  /** Ordinary tables in public with RLS off. */
  const rlsOff = async (db: ScratchDb) =>
    (await q<{ t: string }[]>(db, `SELECT relname::text AS t FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relrowsecurity ORDER BY 1`)).map(
      (r) => r.t,
    );
  /** Privileges `role` holds directly on public.<rel>: table or sequence ACL plus every column ACL. */
  const grantsOf = async (db: ScratchDb, role: string, rel: string) => {
    const [r] = await q<{ n: bigint }[]>(
      db,
      `SELECT (SELECT count(*) FROM pg_class c, LATERAL aclexplode(c.relacl) e WHERE c.oid = to_regclass($1) AND e.grantee = $2::regrole)
            + (SELECT count(*) FROM pg_attribute a, LATERAL aclexplode(a.attacl) e
               WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped AND e.grantee = $2::regrole) AS n`,
      `public.${rel}`,
      role,
    );
    return Number(r.n);
  };
  /** The migrator session is MIG, not a superuser, and has the test user's privileges. */
  const expectRunsAsMig = async (db: ScratchDb, testUser: string) => {
    const client = new PrismaClient({ datasources: { db: { url: asMig(db.url) } } });
    try {
      const [s] = await client.$queryRawUnsafe<{ who: string; sup: boolean; inherits: boolean }[]>(
        `SELECT current_user::text AS who, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS sup,
                pg_has_role(current_user, $1, 'USAGE') AS inherits`,
        testUser,
      );
      expect(s).toEqual({ who: MIG, sup: false, inherits: true });
    } finally {
      await client.$disconnect();
    }
  };
  /** M4 must fail naming `message`, change nothing, and be marked rolled back so it may run again. */
  const expectRefused = async (db: ScratchDb, url: string, message: RegExp) => {
    const before = await catalogSnapshot(db.client);
    const r = deploy(url, WITH_M4);
    expect(r.status, r.output).not.toBe(0);
    expect(r.output).toMatch(/M4: \d+ problem\(s\), nothing changed/);
    expect(r.output).toMatch(message);
    expect(await catalogSnapshot(db.client)).toEqual(before);
    expect(await applied(db)).toBe(0);
    const resolved = resolveRolledBack(db.url, WITH_M4, M4);
    expect(resolved.status, resolved.output).toBe(0);
  };

  /**
   * A fresh scratch database with every migration before M4, for one case,
   * dropped afterwards whether the case passed or not.
   */
  async function withFreshDb(label: string, fn: (db: ScratchDb, testUser: string) => Promise<void>) {
    const db = await createScratchDb(main, label);
    try {
      const r = deploy(db.url, BEFORE_M4);
      expect(r.status, r.output).toBe(0);
      expect(await applied(db)).toBe(0);
      expect(await rlsOff(db)).toEqual([]);
      const [{ u }] = await q<{ u: string }[]>(db, `SELECT current_user::text AS u`);
      await fn(db, u);
    } finally {
      // Best effort: dropping the database removes all of it anyway; this only keeps OWNER droppable
      // in afterAll should the drop below fail.
      await db.client.$executeRawUnsafe(`REASSIGN OWNED BY ${OWNER} TO CURRENT_USER`).catch(() => {});
      await db.drop();
    }
  }

  beforeAll(async () => {
    ({ prisma: main } = (await import("../lib/db")) as unknown as { prisma: PrismaClient });
    const [{ u }] = await main.$queryRawUnsafe<{ u: string }[]>(`SELECT current_user::text AS u`);
    await main.$executeRawUnsafe(`CREATE ROLE ${OWNER} NOLOGIN NOSUPERUSER`);
    await main.$executeRawUnsafe(`CREATE ROLE ${MIG} NOLOGIN NOSUPERUSER NOBYPASSRLS INHERIT`);
    await main.$executeRawUnsafe(`GRANT "${u}" TO ${MIG} WITH INHERIT TRUE`);
    const roles = await main.$queryRawUnsafe<{ r: string }[]>(`SELECT rolname::text AS r FROM pg_roles WHERE rolname IN ('anon', 'authenticated') ORDER BY 1`);
    expect(roles.map((x) => x.r)).toEqual(["anon", "authenticated"]);
  }, 60_000);

  afterAll(async () => {
    // Each role on its own: one failure (or a database that would not drop) never leaves the other behind.
    const errors: unknown[] = [];
    for (const role of [MIG, OWNER]) {
      try {
        await main?.$executeRawUnsafe(`DROP ROLE IF EXISTS ${role}`);
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length) throw errors[0];
  }, 60_000);

  it("(c) a named table that does not exist: refused, nothing changed", async () => {
    await withFreshDb("m4_missing", async (db) => {
      await db.client.$executeRawUnsafe(`ALTER TABLE "webhook_events" RENAME TO "zz_m4_webhook_events"`);
      await expectRefused(db, db.url, /public\.webhook_events does not exist/);
    });
  }, 240_000);

  it("(b) RLS off on a table of a role the migrator has no privileges of: refused, rolled back whole", async () => {
    await withFreshDb("m4_owner", async (db, testUser) => {
      await expectRunsAsMig(db, testUser);
      await db.client.$executeRawUnsafe(`ALTER TABLE "settings" OWNER TO ${OWNER}`);
      await db.client.$executeRawUnsafe(`ALTER TABLE "settings" DISABLE ROW LEVEL SECURITY`);
      // Fixable on its own, and listed before settings: the refusal must leave it too.
      await db.client.$executeRawUnsafe(`ALTER TABLE "orders" DISABLE ROW LEVEL SECURITY`);
      await expectRefused(db, asMig(db.url), new RegExp(`public\\.settings has row level security off and belongs to role ${OWNER}, which ${MIG} may not alter`));
      expect(await rlsOff(db)).toEqual(["orders", "settings"]);
    });
  }, 240_000);

  it("(d) an anon grant the migrator cannot revoke, on a table with RLS on: refused before any ALTER or REVOKE", async () => {
    await withFreshDb("m4_grantor", async (db, testUser) => {
      await expectRunsAsMig(db, testUser);
      await db.client.$executeRawUnsafe(`ALTER TABLE "consents" OWNER TO ${OWNER}`);
      // Issued by a superuser, so recorded as granted by the table's owning role (OWNER).
      await db.client.$executeRawUnsafe(`GRANT SELECT ON "consents" TO anon`);
      const [g] = await q<{ grantor: string }[]>(
        db,
        `SELECT e.grantor::regrole::text AS grantor FROM pg_class c, LATERAL aclexplode(c.relacl) e WHERE c.oid = 'public.consents'::regclass AND e.grantee = 'anon'::regrole`,
      );
      expect(g.grantor).toBe(OWNER);
      // Fixable on their own: neither may change, since the refusal comes first.
      await db.client.$executeRawUnsafe(`ALTER TABLE "orders" DISABLE ROW LEVEL SECURITY`);
      await db.client.$executeRawUnsafe(`GRANT SELECT ON "customers" TO anon`);
      await expectRefused(db, asMig(db.url), new RegExp(`anon holds SELECT on public\\.consents granted by ${OWNER}, which ${MIG} may not revoke`));
      expect(await rlsOff(db)).toEqual(["orders"]);
      expect(await grantsOf(db, "anon", "customers")).toBeGreaterThan(0);
      expect(await grantsOf(db, "anon", "consents")).toBeGreaterThan(0);
    });
  }, 240_000);

  it("(a) RLS off and table, column and sequence grants held by the API roles: M4 applies, enables RLS without FORCE, revokes them all", async () => {
    await withFreshDb("m4_fix", async (db, testUser) => {
      await expectRunsAsMig(db, testUser);
      await db.client.$executeRawUnsafe(`ALTER TABLE "orders" DISABLE ROW LEVEL SECURITY`);
      await db.client.$executeRawUnsafe(`GRANT SELECT, UPDATE ON "customers" TO anon`);
      // Column level only: no table-level grant for this role on this table.
      await db.client.$executeRawUnsafe(`GRANT SELECT ("email") ON "customers" TO authenticated`);
      await db.client.$executeRawUnsafe(`GRANT SELECT ("full_name"), UPDATE ("full_name") ON "guests" TO anon`);
      await db.client.$executeRawUnsafe(`GRANT USAGE ON SEQUENCE "order_ref_seq" TO authenticated`);
      const held = [
        ["anon", "customers"],
        ["authenticated", "customers"],
        ["anon", "guests"],
        ["authenticated", "order_ref_seq"],
      ] as const;
      for (const [role, rel] of held) expect(await grantsOf(db, role, rel), `${role} on ${rel}`).toBeGreaterThan(0);

      const r = deploy(asMig(db.url), WITH_M4);
      expect(r.status, r.output).toBe(0);
      expect(await applied(db)).toBe(1);
      expect(await rlsOff(db)).toEqual([]);
      const [orders] = await q<{ force: boolean }[]>(db, `SELECT relforcerowsecurity AS force FROM pg_class WHERE oid = 'public.orders'::regclass`);
      expect(orders.force).toBe(false);
      for (const [role, rel] of held) expect(await grantsOf(db, role, rel), `${role} on ${rel}`).toBe(0);
      const [cols] = await q<{ n: bigint }[]>(
        db,
        `SELECT count(*) AS n FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
           AND (has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
             OR has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))`,
      );
      expect(Number(cols.n)).toBe(0);
      // No policy anywhere: RLS on, zero policies, deny-all for the API roles.
      const [p] = await q<{ n: bigint }[]>(db, `SELECT count(*) AS n FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = 'public'::regnamespace`);
      expect(Number(p.n)).toBe(0);
    });
  }, 240_000);
});
