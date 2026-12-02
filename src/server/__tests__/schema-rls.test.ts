import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dbEnabled } from "./helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "./helpers/target-guard";

/**
 * Schema lint (SEC-1): every table in `public` has row level security on, and
 * the Supabase API roles hold no privilege on any table or sequence there.
 *
 * Runs on the disposable database built from the migrations. On plain
 * Postgres, scripts/test-db/up.sh creates `anon` and `authenticated` with
 * Supabase-style default grants, so a migration that forgets the revoke fails
 * here exactly as it would expose the table on a hosted project. The roles are
 * required: without them the grant check would prove nothing.
 */

const API_ROLES = ["anon", "authenticated"];
const TRAVELDESK_TABLES = [
  "supplier_catalogue_items",
  "supplier_price_snapshots",
  "supplier_mapping_candidates",
  "supplier_bookings",
  "supplier_booking_events",
  "supplier_jobs",
  "supplier_account_leases",
  // Doc 29 Batch 1a.
  "supplier_offer_capabilities",
  "supplier_capability_flags",
  "supplier_offer_enablement",
  // Doc 29 Batch 1b.
  "supplier_sync_runs",
  // Doc 30 N0.
  "supplier_tour_content",
  // Doc 30 N2 (review 109 INT-03).
  "supplier_class_proofs",
  "bulk_operations",
  "bulk_operation_items",
  // Doc 30 N1.
  "supplier_listing_links",
  "product_redirects",
  // Doc 30 N3.
  "supplier_listing_changes",
];

/**
 * Audit M4: the tables that got RLS and the revokes only from the owner-scoped
 * sweep in 20261101090000_explicit_rls_new_tables, now named one by one in
 * M4_MIGRATION. Admin credentials, customers, orders, payments, OTP challenges
 * and settings are among them.
 */
const M4_MIGRATION = "20261203120000_m4_explicit_rls_sensitive_tables";
const M4_TABLES = [
  "admin_sessions",
  "admin_user_roles",
  "admin_users",
  "agent_availability",
  "analytics_events",
  "audit_logs",
  "categories",
  "combos",
  "consents",
  "customer_sessions",
  "customers",
  "feature_flags",
  "guests",
  "idempotency_keys",
  "image_assets",
  "import_batch_items",
  "import_batches",
  "inquiries",
  "inquiry_events",
  "inquiry_items",
  "job_executions",
  "notifications",
  "order_attribution",
  "order_items",
  "orders",
  "otp_challenges",
  "payments",
  "product_supplier_mappings",
  "product_versions",
  "products",
  "rate_limit_buckets",
  "role_permissions",
  "roles",
  "settings",
  "suppliers",
  "suppressed_phones",
  "wa_conversations",
  "webhook_events",
];
const M4_SEQUENCES = ["inquiry_ref_seq", "order_ref_seq", "audit_logs_id_seq", "inquiry_events_id_seq"];

describe.skipIf(!dbEnabled)("schema lint: RLS and API-role grants in public", () => {
  let prisma: typeof import("../lib/db").prisma;

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../lib/db"));
    await assertDisposableDbLive(prisma);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("every table in public has row level security enabled", async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ name: string; rls: boolean }>>(
      `SELECT c.relname::text AS name, c.relrowsecurity AS rls
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       ORDER BY 1`,
    );
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((r) => !r.rls).map((r) => r.name)).toEqual([]);
    const names = new Set(rows.map((r) => r.name));
    for (const t of TRAVELDESK_TABLES) expect(names.has(t), t).toBe(true);
  });

  it("M4: each of the 38 formerly sweep-only tables exists, has RLS on without FORCE, and is named in the M4 migration", async () => {
    expect(M4_TABLES.length).toBe(38);
    expect(new Set(M4_TABLES).size).toBe(M4_TABLES.length);
    const rows = await prisma.$queryRawUnsafe<Array<{ name: string; rls: boolean; force: boolean }>>(
      `SELECT c.relname::text AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname = ANY($1::text[])
       ORDER BY 1`,
      M4_TABLES,
    );
    expect(rows.map((r) => r.name)).toEqual([...M4_TABLES].sort());
    expect(rows.filter((r) => !r.rls).map((r) => r.name)).toEqual([]);
    // FORCE would subject the owning runtime role to zero policies (see the migration's header).
    expect(rows.filter((r) => r.force).map((r) => r.name)).toEqual([]);
    const seqs = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'S' AND c.relname = ANY($1::text[]) ORDER BY 1`,
      M4_SEQUENCES,
    );
    expect(seqs.map((s) => s.name)).toEqual([...M4_SEQUENCES].sort());

    // The migration is applied, names every table and sequence explicitly, and has no FORCE or policy. It does
    // read the owner, but only to refuse loudly (m4-migration.test.ts proves that), never to skip a table.
    const [applied] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      M4_MIGRATION,
    );
    expect(Number(applied.n)).toBe(1);
    const sql = readFileSync(path.join(process.cwd(), "prisma/migrations", M4_MIGRATION, "migration.sql"), "utf8").replace(/--.*$/gm, "");
    for (const t of [...M4_TABLES, ...M4_SEQUENCES]) expect(sql, t).toContain(`'${t}'`);
    expect(sql).not.toMatch(/\b(FORCE|POLICY)\b/i);
    // No owner filter that skips tables (the sweep's defect): no `relowner = ...`, `... = current_user` or
    // pg_get_userbyid(). The owning role is read only as pg_has_role(current_user, <owning role>, 'USAGE') and to
    // name it in the refusal.
    expect(sql).not.toMatch(/relowner\s*(=|<>|!=|IN\b)|=\s*current_user\b|pg_get_userbyid\s*\(/i);
    expect(sql).toMatch(/RAISE EXCEPTION/);
  });

  it("the Supabase API roles exist on the test database (so the grant check below means something)", async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ rolname: string }>>(`SELECT rolname::text AS rolname FROM pg_roles WHERE rolname = ANY($1::text[]) ORDER BY 1`, API_ROLES);
    expect(rows.map((r) => r.rolname)).toEqual(API_ROLES);
  });

  it.each(API_ROLES)("%s holds no privilege on any table, view, column or sequence in public", async (role) => {
    // Table level, or on any single column (a column grant is enough for the Data API to read that column).
    const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.relname::text AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
                  THEN has_table_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                    OR has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                  ELSE false END
       ORDER BY 1`,
      role,
    );
    expect(tables.map((t) => t.name)).toEqual([]);
    const sequences = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.relname::text AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'S'
         -- CASE: the planner may evaluate the function before the relkind filter.
         AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE') ELSE false END
       ORDER BY 1`,
      role,
    );
    expect(sequences.map((s) => s.name)).toEqual([]);
  });
});
