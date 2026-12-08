-- Security audit M4: explicit row level security and Supabase API-role revokes
-- for the 38 tables that, until now, got them only from the owner-scoped sweep
-- in 20261101090000_explicit_rls_new_tables (sections 2 and 3).
--
-- That sweep acts only on tables whose owner is `current_user` at the moment it
-- runs. A table owned by any other role (created from the dashboard, or by
-- `supabase_admin`) was skipped without an error, which would leave it with RLS
-- off and reachable through the Data API with the publishable key. This file
-- names every one of the 38 tables (and the 4 sequences that belong to them),
-- so the guarantee is static and reviewable.
--
-- Behaviour:
--   * Checks first, changes second. Before anything is changed or locked:
--       - every named table and sequence must exist and be of the right kind;
--       - every table with RLS off must be one `current_user` may ALTER, the
--         same rule ALTER TABLE applies: pg_has_role(current_user, <its owning
--         role>, 'USAGE'), i.e. that role itself, a superuser, or a member
--         that inherits its privileges (INHERIT memberships only on PG16+);
--       - every privilege `anon` or `authenticated` holds on a named table
--         (table-level or column-level) or sequence must be one the REVOKE
--         below can remove. A REVOKE by the owning role, a superuser or a
--         member inheriting the owning role's privileges runs as the owning
--         role, and removes only the grants that role made. So a grant is
--         revocable here only if its grantor is the owning role and
--         current_user has that role's privileges. Any other grantor is
--         reported (stricter than Postgres in rare multi-grantor cases, never
--         looser: the cost is a loud refusal, not a silent gap).
--     Any failure raises ONE exception listing every problem (table, grantee,
--     privilege, grantor) and the migration rolls back whole: nothing is
--     changed and no table lock is taken. A silent skip is the defect being
--     fixed.
--   * Only what is wrong is changed. ALTER TABLE ... ENABLE ROW LEVEL SECURITY
--     runs only for a table whose RLS is off (it takes ACCESS EXCLUSIVE even
--     when RLS is already on, so it is never run needlessly). REVOKE runs only
--     where `anon` or `authenticated` holds a privilege in the table's ACL or
--     in any of its columns' ACLs (REVOKE ALL ON TABLE also clears column
--     privileges). After each REVOKE the migration checks that nothing is
--     left, as a backstop (a REVOKE that may not remove a grant only warns).
--   * Where everything is already right (a database built from the migrations,
--     and production if the dashboard state is as doc 22 A3 records), it only
--     reads the catalogue: no ALTER, no REVOKE, no lock on any of the tables,
--     and the catalogue is unchanged.
--   * The grant checks and revokes run only for the `anon` / `authenticated`
--     roles that exist, so the file applies on plain Postgres (CI and local
--     test databases).
--   * No policies are created and no row is read or written.
--
-- Deliberately NOT `FORCE ROW LEVEL SECURITY`. FORCE only changes what the
-- table OWNER sees; `anon` and `authenticated` are not owners and are already
-- subject to RLS without it, so FORCE adds nothing on the Data API path. The
-- application connects through Prisma as the role that owns these tables
-- (DATABASE_URL / DIRECT_URL, `postgres.<project-ref>` in .env.example). With
-- zero policies, FORCE would deny that role every row unless it also has
-- BYPASSRLS or is a superuser (both bypass RLS even under FORCE). Whether the
-- hosted runtime role has BYPASSRLS has not been verified from the repo, so
-- FORCE could take production dark. Adding it needs explicit policies for the
-- runtime role first (doc 22 SEC-14).
--
-- If a table does need the ALTER, fail fast behind a long-running query
-- instead of queueing every later query on it.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  tables text[] := ARRAY[
    'admin_sessions',
    'admin_user_roles',
    'admin_users',
    'agent_availability',
    'analytics_events',
    'audit_logs',
    'categories',
    'combos',
    'consents',
    'customer_sessions',
    'customers',
    'feature_flags',
    'guests',
    'idempotency_keys',
    'image_assets',
    'import_batch_items',
    'import_batches',
    'inquiries',
    'inquiry_events',
    'inquiry_items',
    'job_executions',
    'notifications',
    'order_attribution',
    'order_items',
    'orders',
    'otp_challenges',
    'payments',
    'product_supplier_mappings',
    'product_versions',
    'products',
    'rate_limit_buckets',
    'role_permissions',
    'roles',
    'settings',
    'suppliers',
    'suppressed_phones',
    'wa_conversations',
    'webhook_events'
  ];
  -- inquiry_ref_seq and order_ref_seq feed the inquiry and order references;
  -- the other two back the BIGSERIAL ids of audit_logs and inquiry_events.
  seqs text[] := ARRAY['inquiry_ref_seq', 'order_ref_seq', 'audit_logs_id_seq', 'inquiry_events_id_seq'];
  -- The Supabase API roles that exist here (none on plain Postgres without them).
  api_roles oid[] := ARRAY(SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated') ORDER BY rolname);
  problems text[] := ARRAY[]::text[];
  t text;
  r oid;
  rel oid;
  kind "char";
  rls boolean;
  may_alter boolean;
BEGIN
  -- 1. Checks. Nothing is changed or locked until every name passes.
  FOREACH t IN ARRAY tables || seqs LOOP
    rel := to_regclass(format('public.%I', t));
    IF rel IS NULL THEN
      problems := problems || format('public.%I does not exist', t);
      CONTINUE;
    END IF;
    SELECT c.relkind, c.relrowsecurity, pg_has_role(current_user, c.relowner, 'USAGE')
      INTO kind, rls, may_alter
      FROM pg_class c WHERE c.oid = rel;
    IF (t = ANY (seqs)) AND kind <> 'S' THEN
      problems := problems || format('public.%I is not a sequence (relkind %s)', t, kind);
      CONTINUE;
    ELSIF NOT (t = ANY (seqs)) AND kind NOT IN ('r', 'p') THEN
      problems := problems || format('public.%I is not a table (relkind %s)', t, kind);
      CONTINUE;
    END IF;
    IF kind <> 'S' AND NOT rls AND NOT may_alter THEN
      problems := problems || format('public.%I has row level security off and belongs to role %s, which %s may not alter',
        t, (SELECT c.relowner::regrole::text FROM pg_class c WHERE c.oid = rel), current_user);
    END IF;
    -- API-role privileges this migration could not revoke (table ACL and column ACLs).
    problems := problems || ARRAY(
      SELECT format('%s holds %s on public.%I%s granted by %s, which %s may not revoke',
               g.grantee::regrole, g.privilege_type, t,
               CASE WHEN g.col IS NULL THEN '' ELSE format(' (column %I)', g.col) END,
               g.grantor::regrole, current_user)
      FROM (
        SELECT NULL::name AS col, e.grantee, e.grantor, e.privilege_type, c.relowner AS owning
        FROM pg_class c, LATERAL aclexplode(c.relacl) e
        WHERE c.oid = rel
        UNION ALL
        SELECT a.attname, e.grantee, e.grantor, e.privilege_type, c.relowner
        FROM pg_class c
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped,
        LATERAL aclexplode(a.attacl) e
        WHERE c.oid = rel
      ) g
      WHERE g.grantee = ANY (api_roles)
        AND NOT (g.grantor = g.owning AND pg_has_role(current_user, g.owning, 'USAGE'))
      ORDER BY 1
    );
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'M4: % problem(s), nothing changed: %', cardinality(problems), array_to_string(problems, '; ');
  END IF;

  -- 2. Row level security, only where it is off.
  FOREACH t IN ARRAY tables LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass(format('public.%I', t))) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;

  -- 3. No privileges for the Supabase API roles: revoke only where one is held
  -- (table or column level), then prove nothing is left.
  FOREACH r IN ARRAY api_roles LOOP
    FOREACH t IN ARRAY tables || seqs LOOP
      rel := to_regclass(format('public.%I', t));
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_class c, LATERAL aclexplode(c.relacl) e WHERE c.oid = rel AND e.grantee = r)
        AND NOT EXISTS (
          SELECT 1 FROM pg_attribute a, LATERAL aclexplode(a.attacl) e
          WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped AND e.grantee = r
        );
      IF t = ANY (seqs) THEN
        -- regrole prints an already-quoted identifier, so %s, not %I.
        EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %s', t, r::regrole);
      ELSE
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %s', t, r::regrole);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_class c, LATERAL aclexplode(c.relacl) e WHERE c.oid = rel AND e.grantee = r)
        OR EXISTS (
          SELECT 1 FROM pg_attribute a, LATERAL aclexplode(a.attacl) e
          WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped AND e.grantee = r
        ) THEN
        RAISE EXCEPTION 'M4: % still holds a privilege on public.% after the revoke (current_user %)', r::regrole, t, current_user;
      END IF;
    END LOOP;
  END LOOP;
END $$;
