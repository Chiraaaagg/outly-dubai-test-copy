import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { isSupabaseLocalTarget } from "../../../vitest.suites.mjs";
import { dbEnabled, runId } from "./helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "./helpers/target-guard";

/**
 * Analytics warehouse W1 (analytics plan sections 2.6, 4.3 and 8, "Warehouse"):
 * migration 20261208120000_w1_reporting_schema.
 *
 *  - The `reporting` schema holds exactly the five views, and each view
 *    exposes exactly the columns listed below. A new column (for example a
 *    new PII column picked up by a careless `CREATE OR REPLACE VIEW`) fails
 *    here until it is reviewed and added to the list.
 *  - `warehouse_reader` is NOLOGIN on a database built from the migrations,
 *    has no elevated attribute, can USE the schema and SELECT the views, and
 *    holds no privilege on any table, view or sequence anywhere else.
 *  - Nobody else (PUBLIC, `anon`, `authenticated`, `service_role`) holds any
 *    privilege on the schema or the views; `anon` and `authenticated` are
 *    refused when they try to read it.
 *  - `analytics_events.props` passes only allow-listed keys with code-shaped
 *    values; PII-shaped keys and free text never reach the view.
 *
 * Reads "as" a role use SET LOCAL ROLE inside a transaction that always rolls
 * back, so nothing is left behind. PG17 only (vitest.suites.mjs): on the local
 * Supabase stack the test user is not a superuser and may not SET ROLE to
 * `warehouse_reader` or `anon`. Every value written is synthetic.
 */

const ROLE = "warehouse_reader";
const OTHERS = ["anon", "authenticated", "service_role"];
const ROLLBACK = new Error("ROLLBACK");
const excludedHere = isSupabaseLocalTarget();
type Tx = Prisma.TransactionClient;

/** The reviewed column allow-list per view, in view order. */
const VIEWS: Record<string, string[]> = {
  activities: [
    "product_id",
    "slug",
    "title",
    "tier",
    "status",
    "category_slug",
    "confirmation",
    "fulfilment_mode",
    "quote_only",
    "location",
    "duration_minutes",
    "price_from_inr",
    "price_from_aed",
    "rating",
    "review_count",
    "is_private",
    "pickup_included",
    "published_at",
    "created_at",
    "updated_at",
    "deleted_at",
  ],
  analytics_events: [
    "analytics_event_id",
    "event_id",
    "name",
    "source",
    "environment",
    "occurred_at",
    "received_at",
    "session_id",
    "anon_id",
    "inquiry_id",
    "order_id",
    "product_slug",
    "rail",
    "tier",
    "value_minor",
    "currency",
    "geo_country",
    "forwarded_meta",
    "forwarded_posthog",
    "forwarded_ga4",
    "props",
  ],
  inquiries: [
    "inquiry_id",
    "status",
    "source",
    "channel_preference",
    "country_code",
    "whatsapp_consent",
    "travel_date_from",
    "travel_date_to",
    "dates_flexible",
    "budget_band",
    "currency",
    "indicative_total_inr",
    "indicative_total_aed",
    "has_agent",
    "assigned_at",
    "sla_due_at",
    "sla_breached_at",
    "escalated_at",
    "first_response_at",
    "last_contact_at",
    "followup_stage",
    "ack_sent_at",
    "converted_order_id",
    "lost_reason",
    "lost_at",
    "session_id",
    "anon_id",
    "customer_id",
    "created_at",
    "updated_at",
    "first_source",
    "first_medium",
    "first_campaign",
    "last_source",
    "last_medium",
    "last_campaign",
    "has_gclid",
    "has_fbclid",
  ],
  order_items: [
    "order_item_id",
    "order_id",
    "product_id",
    "combo_id",
    "variant_code",
    "title",
    "slug",
    "tier",
    "kind",
    "confirmation",
    "fulfilment_mode",
    "fulfilment_origin",
    "duration_minutes",
    "service_date",
    "timeslot",
    "status",
    "unit_inr",
    "unit_aed",
    "total_inr",
    "total_aed",
    "charged_currency",
    "charged_amount_minor",
    "discount_alloc_minor",
    "tax_alloc_minor",
  ],
  orders: [
    "order_id",
    "status",
    "rail",
    "payment_collection",
    "payment_mode",
    "currency",
    "subtotal_inr",
    "subtotal_aed",
    "discount_inr",
    "discount_aed",
    "tax_inr",
    "tax_aed",
    "total_inr",
    "total_aed",
    "coupon_used",
    "source_inquiry_id",
    "customer_id",
    "placed_at",
    "paid_at",
    "confirmed_at",
    "cancelled_at",
    "completed_at",
    "updated_at",
    "first_source",
    "first_medium",
    "first_campaign",
    "first_touch_at",
    "last_source",
    "last_medium",
    "last_campaign",
    "last_touch_at",
    "has_gclid",
    "has_fbclid",
  ],
};

/**
 * Column names that must never appear in a reporting view (plan section 2.6,
 * owner decision D7), as a second net under the exact lists above.
 */
const FORBIDDEN = /(^|_)(name|email|phone|hotel|pickup_zone|dietary|special|note|notes|reference|ip|ip_hash|user_agent|net_cost|margin|token|secret|password|idempotency|guest_id|agent_id|fbc|fbp|gclid|fbclid|attribution|spam|pax|addons|wa_conversation)($|_)/;
/** Allowed despite matching FORBIDDEN: booleans that only say whether a click id was present, and the event name. */
const FORBIDDEN_EXCEPTIONS = new Set(["has_gclid", "has_fbclid", "name"]);

/** `props` keys the analytics_events view may pass (the migration's allow-list). */
const PROPS_KEYS = [
  "activity_id",
  "activity_slug",
  "activity_category",
  "tier",
  "combo_slug",
  "page_type",
  "user_segment",
  "device_type",
  "traffic_source",
  "selected_date",
  "currency",
  "payment_method",
  "booking_status",
  "inquiry_source",
  "fulfilment_mode",
  "rail",
  "whatsapp_context",
  "sort",
  "failure_reason",
  "field",
  "method",
  "guest_count",
  "price",
  "value",
  "item_count",
  "result_count",
  "position",
  "has_dietary_filter",
];

describe.skipIf(!dbEnabled || excludedHere)("W1: reporting schema and warehouse_reader (disposable database)", () => {
  let prisma: typeof import("../lib/db").prisma;

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../lib/db"));
    await assertDisposableDbLive(prisma);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  /** Runs `fn` inside a transaction, then rolls back whatever happened. */
  async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    let out!: T;
    await prisma
      .$transaction(async (tx) => {
        out = await fn(tx);
        throw ROLLBACK;
      })
      .catch((e) => {
        if (e !== ROLLBACK) throw e;
      });
    return out;
  }

  /** Runs `fn` inside a rolled-back transaction as `role`. */
  const asRole = <T>(role: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
      return fn(tx);
    });

  /** The error a read as `role` fails with, or null when it succeeds. */
  async function readError(role: string, sql: string): Promise<string | null> {
    try {
      await asRole(role, (tx) => tx.$queryRawUnsafe(sql));
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  it("the schema holds exactly the five views, each with exactly its reviewed columns", async () => {
    const rels = await prisma.$queryRawUnsafe<Array<{ name: string; kind: string }>>(
      `SELECT c.relname::text AS name, c.relkind::text AS kind FROM pg_class c WHERE c.relnamespace = 'reporting'::regnamespace ORDER BY 1`,
    );
    expect(rels).toEqual(Object.keys(VIEWS).sort().map((name) => ({ name, kind: "v" })));
    for (const [view, expected] of Object.entries(VIEWS)) {
      const cols = await prisma.$queryRawUnsafe<Array<{ c: string }>>(
        `SELECT attname::text AS c FROM pg_attribute WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
        `reporting.${view}`,
      );
      expect(cols.map((r) => r.c), view).toEqual(expected);
      const bad = expected.filter((c) => FORBIDDEN.test(c) && !FORBIDDEN_EXCEPTIONS.has(c));
      expect(bad, view).toEqual([]);
    }
    // No functions, types or sequences of its own either.
    const [{ n }] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'reporting'::regnamespace)
            -- Each view brings its own row type and that type's array type; any other type would be a stray object.
            + (SELECT count(*) FROM pg_type WHERE typnamespace = 'reporting'::regnamespace AND typrelid = 0 AND typcategory <> 'A') AS n`,
    );
    expect(Number(n)).toBe(0);
  });

  it("order lines never read the agent-editable snapshots; free-text columns only pass code- or time-shaped values", async () => {
    const [{ items, orders }] = await prisma.$queryRawUnsafe<Array<{ items: string; orders: string }>>(
      `SELECT pg_get_viewdef('reporting.order_items'::regclass) AS items, pg_get_viewdef('reporting.orders'::regclass) AS orders`,
    );
    // Review R14: title_snapshot and variant_name_snapshot can hold text an agent typed (a customer's name).
    expect(items).not.toMatch(/title_snapshot|variant_name_snapshot|slug_snapshot/);
    expect(items).toMatch(/p\.title/);
    expect(items).toMatch(/timeslot ~/);
    // Campaign keys pass the code-shaped check, as on inquiries.
    for (const k of ["first_source", "first_medium", "first_campaign", "last_source", "last_medium", "last_campaign"]) {
      expect(orders, k).toMatch(new RegExp(`a\\.${k} ~ `));
    }
  });

  it("warehouse_reader is NOLOGIN without a password or any elevated attribute, with read-only session settings", async () => {
    const [r] = await prisma.$queryRawUnsafe<
      Array<{ login: boolean; sup: boolean; bypass: boolean; createrole: boolean; createdb: boolean; repl: boolean; conn: number; pw: boolean; config: string[] | null }>
    >(
      `SELECT r.rolcanlogin AS login, r.rolsuper AS sup, r.rolbypassrls AS bypass, r.rolcreaterole AS createrole, r.rolcreatedb AS createdb,
              r.rolreplication AS repl, r.rolconnlimit AS conn, (a.rolpassword IS NOT NULL) AS pw, r.rolconfig AS config
       FROM pg_roles r JOIN pg_authid a ON a.oid = r.oid WHERE r.rolname = $1`,
      ROLE,
    );
    expect(r).toMatchObject({ login: false, sup: false, bypass: false, createrole: false, createdb: false, repl: false, conn: 2, pw: false });
    expect(r.config).toEqual(expect.arrayContaining(["default_transaction_read_only=on", "statement_timeout=120s"]));
    // Member of no other role, so it inherits nothing.
    const [{ m }] = await prisma.$queryRawUnsafe<Array<{ m: bigint }>>(`SELECT count(*) AS m FROM pg_auth_members WHERE member = $1::regrole`, ROLE);
    expect(Number(m)).toBe(0);
  });

  it("only warehouse_reader (USAGE, SELECT) and the owner hold privileges on the schema and its views", async () => {
    const schemaAcl = await prisma.$queryRawUnsafe<Array<{ grantee: string; priv: string }>>(
      `SELECT CASE WHEN e.grantee = 0 THEN 'PUBLIC' ELSE e.grantee::regrole::text END AS grantee, e.privilege_type AS priv
       FROM pg_namespace n, LATERAL aclexplode(n.nspacl) e
       WHERE n.nspname = 'reporting' AND e.grantee <> n.nspowner ORDER BY 1, 2`,
    );
    expect(schemaAcl).toEqual([{ grantee: ROLE, priv: "USAGE" }]);
    const viewAcl = await prisma.$queryRawUnsafe<Array<{ rel: string; grantee: string; priv: string }>>(
      `SELECT c.relname::text AS rel, CASE WHEN e.grantee = 0 THEN 'PUBLIC' ELSE e.grantee::regrole::text END AS grantee, e.privilege_type AS priv
       FROM pg_class c, LATERAL aclexplode(c.relacl) e
       WHERE c.relnamespace = 'reporting'::regnamespace AND e.grantee <> c.relowner ORDER BY 1, 2, 3`,
    );
    expect(viewAcl).toEqual(Object.keys(VIEWS).sort().map((rel) => ({ rel, grantee: ROLE, priv: "SELECT" })));
    // No column-level grants either.
    const [{ cols }] = await prisma.$queryRawUnsafe<Array<{ cols: bigint }>>(
      `SELECT count(*) AS cols FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'reporting'::regnamespace AND a.attacl IS NOT NULL`,
    );
    expect(Number(cols)).toBe(0);
  });

  it("warehouse_reader holds no privilege on any table, view or sequence outside reporting, and may create nothing", async () => {
    const rels = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT n.nspname || '.' || c.relname AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('reporting', 'pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
         AND CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
                  THEN has_table_privilege($1::name, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                    OR has_any_column_privilege($1::name, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                  WHEN c.relkind = 'S' THEN has_sequence_privilege($1::name, c.oid, 'USAGE, SELECT, UPDATE')
                  ELSE false END
       ORDER BY 1`,
      ROLE,
    );
    expect(rels.map((r) => r.name)).toEqual([]);
    const [s] = await prisma.$queryRawUnsafe<Array<{ createReporting: boolean; createPublic: boolean; createDb: boolean }>>(
      `SELECT has_schema_privilege($1::name, 'reporting'::text, 'CREATE') AS "createReporting", has_schema_privilege($1::name, 'public'::text, 'CREATE') AS "createPublic",
              has_database_privilege($1::name, current_database()::text, 'CREATE') AS "createDb"`,
      ROLE,
    );
    expect(s).toEqual({ createReporting: false, createPublic: false, createDb: false });
  });

  it("as warehouse_reader: every view reads; public tables, the disposable marker and writes are refused", async () => {
    for (const view of Object.keys(VIEWS)) {
      const rows = await asRole(ROLE, (tx) => tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM reporting.${view}`));
      expect(Number(rows[0].n), view).toBeGreaterThanOrEqual(0);
    }
    // The views run with their owner's rights, so the reader sees every catalogue row without any table grant.
    const [{ products }] = await prisma.$queryRawUnsafe<Array<{ products: bigint }>>(`SELECT count(*) AS products FROM products`);
    const [{ n: seen }] = await asRole(ROLE, (tx) => tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM reporting.activities`));
    expect(seen).toBe(products);

    for (const sql of [
      `SELECT 1 FROM public.orders LIMIT 1`,
      `SELECT 1 FROM public.inquiries LIMIT 1`,
      `SELECT 1 FROM public.order_attribution LIMIT 1`,
      `SELECT 1 FROM public.customers LIMIT 1`,
      `SELECT 1 FROM zz_disposable.zz_disposable_instance`,
      `CREATE VIEW reporting.zz_w1_probe AS SELECT 1 AS x`,
      `CREATE TABLE public.zz_w1_probe (x int)`,
    ]) {
      expect(await readError(ROLE, sql), sql).toMatch(/permission denied/i);
    }
  });

  it.each(OTHERS)("%s holds nothing on the schema or its views, and a read is refused", async (role) => {
    const [{ present }] = await prisma.$queryRawUnsafe<Array<{ present: boolean }>>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS present`, role);
    // anon and authenticated always exist on the test database (scripts/test-db); service_role only on a Supabase stack.
    if (role !== "service_role") expect(present).toBe(true);
    if (!present) return;
    const [p] = await prisma.$queryRawUnsafe<Array<{ canUse: boolean; canCreate: boolean }>>(
      `SELECT has_schema_privilege($1::name, 'reporting'::text, 'USAGE') AS "canUse", has_schema_privilege($1::name, 'reporting'::text, 'CREATE') AS "canCreate"`,
      role,
    );
    expect(p).toEqual({ canUse: false, canCreate: false });
    const readable = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.relname::text AS name FROM pg_class c
       WHERE c.relnamespace = 'reporting'::regnamespace
         AND (has_table_privilege($1::name, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              OR has_any_column_privilege($1::name, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
       ORDER BY 1`,
      role,
    );
    expect(readable).toEqual([]);
    if (role !== "service_role") {
      for (const view of Object.keys(VIEWS)) {
        expect(await readError(role, `SELECT 1 FROM reporting.${view} LIMIT 1`), view).toMatch(/permission denied for schema reporting/i);
      }
    }
  });

  it("analytics_events.props keeps allow-listed keys with code-shaped values only", async () => {
    const id = randomUUID();
    const props = {
      activity_slug: "desert-safari-zz",
      page_type: "pdp",
      guest_count: 3,
      has_dietary_filter: true,
      // Free text in an allowed key: dropped.
      failure_reason: "Enter a valid email like someone@example.test",
      traffic_source: "google / cpc",
      // Wrong type in an allowed key: dropped.
      price: "1200",
      // Keys outside the allow-list: dropped whatever the value.
      booking_reference: "OUT-000000",
      inquiry_reference: "INQ-000000",
      landing_page: "/activities/x?email=someone@example.test",
      filters: "my typed search",
      email: "someone@example.test",
      phone: "+910000000000",
      coupon: "ZZTEST",
    };
    const row = await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO analytics_events (id, event_id, name, occurred_at, props, source, ip_hash, user_agent, environment)
         VALUES ($1::uuid, $2, 'page_view', now(), $3::jsonb, 'client', 'zz-hash', 'zz-agent', 'test')`,
        id,
        `zz-w1-${runId()}`,
        JSON.stringify(props),
      );
      await tx.$executeRawUnsafe(`SET LOCAL ROLE ${ROLE}`);
      const [r] = await tx.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT * FROM reporting.analytics_events WHERE analytics_event_id = $1::uuid`, id);
      return r;
    });
    expect(row.props).toEqual({ activity_slug: "desert-safari-zz", page_type: "pdp", guest_count: 3, has_dietary_filter: true });
    for (const k of Object.keys(row.props as object)) expect(PROPS_KEYS, k).toContain(k);
    expect(Object.keys(row)).not.toContain("ip_hash");
    expect(Object.keys(row)).not.toContain("user_agent");
    expect(JSON.stringify(row)).not.toMatch(/zz-hash|zz-agent|example\.test|OUT-0|INQ-0|ZZTEST/);
    // The insert was rolled back.
    const [{ n }] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM analytics_events WHERE id = $1::uuid`, id);
    expect(Number(n)).toBe(0);
  });
});
