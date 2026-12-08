-- Read-only check for prisma/migrations/20261208130000_w1_reporting_schema
-- (analytics plan W1), for the hosted Supabase database. The DB test
-- src/server/__tests__/reporting-schema.test.ts covers the same ground on a
-- scratch Postgres 17; this file checks what only the hosted project has
-- (Supabase's own roles, extension grants, default privileges). Run it in the
-- Supabase SQL editor after the migration is deployed, and again after the
-- owner enables login for warehouse_reader. It changes nothing: it reads the
-- catalogue and raises one error listing every problem, or prints
-- "W1 reporting check: OK".
--
-- Checks
--   * reporting holds exactly the views activities, analytics_events, inquiries, order_items, orders, each
--     with exactly the reviewed columns below (the same lists as the DB test
--     and analytics-warehouse src/config.ts);
--   * warehouse_reader exists, is not a superuser and has no BYPASSRLS,
--     CREATEROLE, CREATEDB or REPLICATION, and has the read-only defaults;
--   * only warehouse_reader (and the owner) hold privileges on the schema and
--     the views: USAGE and SELECT;
--   * warehouse_reader holds no usable privilege on any table, view or
--     sequence outside reporting, belongs to no other role, and may create
--     nothing in reporting or public;
--   * anon, authenticated and service_role cannot use the schema or read a view.

do $$
declare
  problems text[] := '{}';
  expected jsonb := jsonb_build_object(
    'activities', jsonb_build_array(
      'product_id', 'slug', 'title', 'tier', 'status', 'category_slug', 'confirmation', 'fulfilment_mode',
      'quote_only', 'location', 'duration_minutes', 'price_from_inr', 'price_from_aed', 'rating', 'review_count',
      'is_private', 'pickup_included', 'published_at', 'created_at', 'updated_at', 'deleted_at'),
    'analytics_events', jsonb_build_array(
      'analytics_event_id', 'event_id', 'name', 'source', 'environment', 'occurred_at', 'received_at', 'session_id',
      'anon_id', 'inquiry_id', 'order_id', 'product_slug', 'rail', 'tier', 'value_minor', 'currency', 'geo_country',
      'forwarded_meta', 'forwarded_posthog', 'forwarded_ga4', 'props'),
    'inquiries', jsonb_build_array(
      'inquiry_id', 'status', 'source', 'channel_preference', 'country_code', 'whatsapp_consent', 'travel_date_from',
      'travel_date_to', 'dates_flexible', 'budget_band', 'currency', 'indicative_total_inr', 'indicative_total_aed',
      'has_agent', 'assigned_at', 'sla_due_at', 'sla_breached_at', 'escalated_at', 'first_response_at',
      'last_contact_at', 'followup_stage', 'ack_sent_at', 'converted_order_id', 'lost_reason', 'lost_at',
      'session_id', 'anon_id', 'customer_id', 'created_at', 'updated_at', 'first_source', 'first_medium',
      'first_campaign', 'last_source', 'last_medium', 'last_campaign', 'has_gclid', 'has_fbclid'),
    'order_items', jsonb_build_array(
      'order_item_id', 'order_id', 'product_id', 'combo_id', 'variant_code', 'title', 'slug', 'tier', 'kind',
      'confirmation', 'fulfilment_mode', 'fulfilment_origin', 'duration_minutes', 'service_date', 'timeslot',
      'status', 'unit_inr', 'unit_aed', 'total_inr', 'total_aed', 'charged_currency', 'charged_amount_minor',
      'discount_alloc_minor', 'tax_alloc_minor'),
    'orders', jsonb_build_array(
      'order_id', 'status', 'rail', 'payment_collection', 'payment_mode', 'currency', 'subtotal_inr', 'subtotal_aed',
      'discount_inr', 'discount_aed', 'tax_inr', 'tax_aed', 'total_inr', 'total_aed', 'coupon_used', 'source_inquiry_id',
      'customer_id', 'placed_at', 'paid_at', 'confirmed_at', 'cancelled_at', 'completed_at', 'updated_at',
      'first_source', 'first_medium', 'first_campaign', 'first_touch_at', 'last_source', 'last_medium',
      'last_campaign', 'last_touch_at', 'has_gclid', 'has_fbclid'));
  v text;
  actual jsonb;
  rels text;
  r record;
  api text;
begin
  if to_regnamespace('reporting') is null then
    raise exception 'W1 reporting check: schema reporting does not exist';
  end if;

  select string_agg(c.relname || ':' || c.relkind::text, ',' order by c.relname) into rels
  from pg_class c where c.relnamespace = 'reporting'::regnamespace;
  if rels is distinct from 'activities:v,analytics_events:v,inquiries:v,order_items:v,orders:v' then
    problems := problems || format('reporting holds %s, expected activities:v,analytics_events:v,inquiries:v,order_items:v,orders:v', coalesce(rels, 'nothing'));
  end if;

  for v in select jsonb_object_keys(expected) loop
    select coalesce(jsonb_agg(a.attname::text order by a.attnum), '[]'::jsonb) into actual
    from pg_attribute a
    where a.attrelid = to_regclass('reporting.' || v) and a.attnum > 0 and not a.attisdropped;
    if actual is distinct from expected -> v then
      problems := problems || format('reporting.%s columns %s, expected %s', v, actual, expected -> v);
    end if;
  end loop;

  select * into r from pg_roles where rolname = 'warehouse_reader';
  if not found then
    problems := problems || 'role warehouse_reader does not exist'::text;
  else
    if r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb or r.rolreplication then
      problems := problems || 'warehouse_reader has an elevated attribute'::text;
    end if;
    if not coalesce(r.rolconfig @> array['default_transaction_read_only=on', 'statement_timeout=120s'], false) then
      problems := problems || format('warehouse_reader settings %s lack the read-only defaults', r.rolconfig);
    end if;
  end if;

  -- Grantees on the schema and the views other than the owner.
  for r in
    select 'schema' as obj, case when e.grantee = 0 then 'PUBLIC' else e.grantee::regrole::text end as grantee, e.privilege_type as priv
    from pg_namespace n, lateral aclexplode(n.nspacl) e
    where n.nspname = 'reporting' and e.grantee <> n.nspowner
    union all
    select c.relname::text, case when e.grantee = 0 then 'PUBLIC' else e.grantee::regrole::text end, e.privilege_type
    from pg_class c, lateral aclexplode(c.relacl) e
    where c.relnamespace = 'reporting'::regnamespace and e.grantee <> c.relowner
  loop
    if r.grantee <> 'warehouse_reader' or (r.obj = 'schema' and r.priv <> 'USAGE') or (r.obj <> 'schema' and r.priv <> 'SELECT') then
      problems := problems || format('%s grants %s to %s', r.obj, r.priv, r.grantee);
    end if;
  end loop;
  if exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
             where c.relnamespace = 'reporting'::regnamespace and a.attacl is not null) then
    problems := problems || 'a column-level grant exists in reporting'::text;
  end if;

  if exists (select 1 from pg_roles where rolname = 'warehouse_reader') then
    for r in
      select n.nspname || '.' || c.relname as rel
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname not in ('reporting', 'pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
        -- Only objects the role can reach: without USAGE on the schema a grant
        -- (for example PUBLIC's SELECT on extensions.pg_stat_statements) is unusable.
        and has_schema_privilege('warehouse_reader', n.oid, 'USAGE')
        and case when c.relkind in ('r', 'p', 'v', 'm', 'f')
                 then has_table_privilege('warehouse_reader', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   or has_any_column_privilege('warehouse_reader', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                 when c.relkind = 'S' then has_sequence_privilege('warehouse_reader', c.oid, 'USAGE, SELECT, UPDATE')
                 else false end
    loop
      problems := problems || format('warehouse_reader can access %s', r.rel);
    end loop;
    -- The role is NOINHERIT, so privilege checks above do not see a role it
    -- belongs to, yet it could SET ROLE into one (e.g. pg_read_all_data).
    if exists (select 1 from pg_auth_members m where m.member = 'warehouse_reader'::regrole) then
      problems := problems || format('warehouse_reader is a member of %s',
        (select string_agg(m.roleid::regrole::text, ', ') from pg_auth_members m where m.member = 'warehouse_reader'::regrole));
    end if;
    if has_schema_privilege('warehouse_reader', 'reporting', 'CREATE') or has_schema_privilege('warehouse_reader', 'public', 'CREATE') then
      problems := problems || 'warehouse_reader may create objects'::text;
    end if;
  end if;

  foreach api in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = api) then
      if has_schema_privilege(api, 'reporting', 'USAGE') then
        problems := problems || format('%s may use schema reporting', api);
      end if;
      if exists (select 1 from pg_class c where c.relnamespace = 'reporting'::regnamespace
                 and (has_table_privilege(api, c.oid, 'SELECT') or has_any_column_privilege(api, c.oid, 'SELECT'))) then
        problems := problems || format('%s may read a reporting view', api);
      end if;
    end if;
  end loop;

  if cardinality(problems) > 0 then
    raise exception 'W1 reporting check: % problem(s): %', cardinality(problems), array_to_string(problems, '; ');
  end if;
  raise notice 'W1 reporting check: OK';
end $$;
