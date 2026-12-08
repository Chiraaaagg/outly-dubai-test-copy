-- Analytics warehouse W1 (analytics plan, sections 2.6, 4.3 and 6.1): a
-- `reporting` schema of read-only views for the nightly BigQuery sync, and
-- the role `warehouse_reader` that the sync logs in as.
--
-- What this creates
--   * Role `warehouse_reader`: NOLOGIN, no password, not a superuser, no
--     BYPASSRLS, CREATEDB, CREATEROLE or REPLICATION, at most 2 connections,
--     with read-only sessions and a statement timeout as role defaults once
--     login is enabled. Those defaults are conveniences, not a control: a
--     session can change them with SET. What limits the role is its
--     privileges: USAGE on `reporting` and SELECT on its views, nothing else.
--     The owner enables login and sets the password out of band (plan
--     section 5.1 step 9), never in a migration:
--       ALTER ROLE warehouse_reader LOGIN PASSWORD '<generated>';
--   * Schema `reporting` with five views:
--       reporting.orders           orders plus their first/last-touch campaign
--       reporting.order_items      order lines (sell prices only)
--       reporting.inquiries        inquiries plus campaign keys from `attribution`
--       reporting.analytics_events the own event pipeline, `props` through a key allow-list
--       reporting.activities       the catalogue (public listing fields)
--   * USAGE on the schema and SELECT on the views for `warehouse_reader`
--     only. PUBLIC, `anon`, `authenticated` and `service_role` hold nothing
--     on the schema or the views. The schema is NOT added to the Supabase
--     Data API's exposed schemas, so PostgREST never serves it either.
--
-- What the views never select (plan section 2.6, owner decision D7):
--   names, emails, phones, hotels, pickup zones, dietary notes, special
--   requests and any other free text, including the order lines' title and
--   variant snapshots (agent-editable on assisted quotes, review R14: the line
--   title comes from the catalogue instead, as in the CRM sync); order and inquiry references; ip_hash
--   and user_agent; supplier net rates and margins (net_cost_aed,
--   indicative_net_cost_aed, confirmed_net_cost_aed, margin_snapshot);
--   tokens, idempotency keys, agent ids, guest ids, WhatsApp conversation ids;
--   raw click ids and Meta cookies (fbc, fbp, gclid, fbclid: only "present or
--   not" as booleans). `analytics_events.props` and `inquiries.attribution`
--   are exported through key allow-lists, never whole, and free-text values
--   are dropped (a string value is kept only when it is code-shaped:
--   ^[A-Za-z0-9_.:/-]{1,64}$, so an error message, typed search or phone
--   number with its + never passes; campaign keys of orders and inquiries go
--   through the same check). src/server/__tests__/reporting-schema.test.ts pins every view's
--   exact column list and fails on any other column.
--
-- Money columns keep the source tables' minor units (paise for INR, fils
-- for AED) and the order's original currency (owner decision D5: the
-- warehouse keeps the original currency; dashboards convert to AED).
--
-- Why plain (owner-rights) views: a view runs with its owner's privileges,
-- so `warehouse_reader` needs no privilege on any table in `public` and RLS
-- on those tables stays as it is (no policies, the owner bypasses it). The
-- role can read exactly the columns below and nothing else.
--
-- Adding columns later (for example O-R2's nullable `Order` and `Inquiry`
-- columns gaClientId, gaSessionId, analyticsAid, analyticsConsent, once that
-- migration is applied): a NEW migration runs `CREATE OR REPLACE VIEW` with
-- the full select list plus the new columns appended at the END (Postgres
-- refuses a replace that renames, reorders or drops a view column), re-runs
-- the REVOKE/GRANT block at the end of this file, and adds the names to the
-- allow-list in reporting-schema.test.ts and to the sync's column map in
-- analytics-warehouse. Use the columns' real SQL names from the O-R2
-- migration, aliased to ga_client_id, ga_session_id, analytics_aid and
-- analytics_consent. Never edit this file once applied.
--
-- Locks: creating a view takes ACCESS SHARE on the tables it reads, so
-- behind a long-running ALTER it fails fast instead of queueing
-- (prisma/migrations/README.md "Locks"). No table, column, index, policy or
-- grant in `public` changes, and no row is read or written.
--
-- Rollback (owner action, only if asked):
--   DROP SCHEMA reporting CASCADE;
--   DROP ROLE warehouse_reader;    -- after the warehouse workflows are disabled
--   To apply this migration again later, also mark it rolled back:
--   npx prisma migrate resolve --rolled-back 20261208130000_w1_reporting_schema
-- Quicker stop without dropping anything: ALTER ROLE warehouse_reader NOLOGIN.

SET LOCAL lock_timeout = '5s';

-- 1. The role. Roles are cluster-wide, so the step is idempotent; an existing
--    role must still be harmless, or the migration refuses.
DO $$
DECLARE r pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = 'warehouse_reader';
  IF NOT FOUND THEN
    CREATE ROLE warehouse_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
  ELSIF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication THEN
    RAISE EXCEPTION 'W1: role warehouse_reader exists with elevated attributes (superuser, bypassrls, createrole, createdb or replication); nothing changed';
  END IF;
END $$;

-- Applies to sessions that log in as the role (the sync), not to SET ROLE.
ALTER ROLE warehouse_reader SET default_transaction_read_only = on;
ALTER ROLE warehouse_reader SET statement_timeout = '120s';
ALTER ROLE warehouse_reader SET idle_in_transaction_session_timeout = '60s';

-- 2. The schema.
CREATE SCHEMA IF NOT EXISTS reporting;
REVOKE ALL ON SCHEMA reporting FROM PUBLIC;
COMMENT ON SCHEMA reporting IS
  'Read-only, PII-free views for the analytics warehouse sync (analytics plan W1). Read by warehouse_reader only. Never exposed through the Supabase Data API.';

-- 3. The views.

CREATE OR REPLACE VIEW reporting.orders AS
SELECT
  o.id                          AS order_id,
  o.status::text                AS status,
  o.rail::text                  AS rail,
  o.payment_collection::text    AS payment_collection,
  o.payment_mode                AS payment_mode,
  o.currency::text              AS currency,
  o.subtotal_inr,
  o.subtotal_aed,
  o.discount_inr,
  o.discount_aed,
  o.tax_inr,
  o.tax_aed,
  o.total_inr,
  o.total_aed,
  (o.coupon_code IS NOT NULL)   AS coupon_used,
  o.source_inquiry_id,
  o.customer_id,
  o.placed_at,
  o.paid_at,
  o.confirmed_at,
  o.cancelled_at,
  o.completed_at,
  o.updated_at,
  CASE WHEN a.first_source ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN a.first_source END AS first_source,
  CASE WHEN a.first_medium ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN a.first_medium END AS first_medium,
  CASE WHEN a.first_campaign ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN a.first_campaign END AS first_campaign,
  a.first_touch_at,
  CASE WHEN a.last_source ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN a.last_source END AS last_source,
  CASE WHEN a.last_medium ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN a.last_medium END AS last_medium,
  CASE WHEN a.last_campaign ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN a.last_campaign END AS last_campaign,
  a.last_touch_at,
  coalesce(a.gclid IS NOT NULL, false)  AS has_gclid,
  coalesce(a.fbclid IS NOT NULL, false) AS has_fbclid
FROM public.orders o
LEFT JOIN public.order_attribution a ON a.order_id = o.id;

CREATE OR REPLACE VIEW reporting.order_items AS
SELECT
  i.id                                  AS order_item_id,
  i.order_id,
  i.product_id,
  i.combo_id,
  CASE WHEN i.variant_code ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN i.variant_code END AS variant_code,
  -- Line names from the catalogue, never the snapshot (review R14).
  coalesce(p.title, c.name)             AS title,
  coalesce(p.slug, c.slug)              AS slug,
  i.tier_snapshot::text                 AS tier,
  CASE WHEN i.kind_snapshot ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN i.kind_snapshot END AS kind,
  i.confirmation_snapshot::text         AS confirmation,
  i.fulfilment_mode_snapshot::text      AS fulfilment_mode,
  CASE WHEN i.fulfilment_origin ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN i.fulfilment_origin END AS fulfilment_origin,
  i.duration_minutes_snapshot           AS duration_minutes,
  i.service_date,
  -- Only a time or time range ("09:30", "9:00-11:00"); anything typed is dropped.
  CASE WHEN i.timeslot ~ '^[0-9]{1,2}:[0-9]{2}( ?- ?[0-9]{1,2}:[0-9]{2})?$' THEN i.timeslot END AS timeslot,
  i.status::text                        AS status,
  i.unit_inr,
  i.unit_aed,
  i.total_inr,
  i.total_aed,
  i.charged_currency::text              AS charged_currency,
  i.charged_amount_minor,
  i.discount_alloc_minor,
  i.tax_alloc_minor
FROM public.order_items i
LEFT JOIN public.products p ON p.id = i.product_id
LEFT JOIN public.combos c ON c.id = i.combo_id;

CREATE OR REPLACE VIEW reporting.inquiries AS
SELECT
  q.id                                  AS inquiry_id,
  q.status::text                        AS status,
  q.source::text                        AS source,
  CASE WHEN q.channel_preference ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.channel_preference END AS channel_preference,
  CASE WHEN q.country_code ~ '^[A-Za-z0-9+]{1,8}$' THEN q.country_code END AS country_code,
  q.whatsapp_consent,
  q.travel_date_from,
  q.travel_date_to,
  q.dates_flexible,
  CASE WHEN q.budget_band ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.budget_band END AS budget_band,
  q.currency::text                      AS currency,
  q.indicative_total_inr,
  q.indicative_total_aed,
  (q.assigned_agent_id IS NOT NULL)     AS has_agent,
  q.assigned_at,
  q.sla_due_at,
  q.sla_breached_at,
  q.escalated_at,
  q.first_response_at,
  q.last_contact_at,
  q.followup_stage,
  q.ack_sent_at,
  q.converted_order_id,
  CASE WHEN q.lost_reason ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.lost_reason END AS lost_reason,
  q.lost_at,
  q.session_id,
  q.anon_id,
  q.customer_id,
  q.created_at,
  q.updated_at,
  -- Campaign keys from the attribution snapshot (key allow-list, code-shaped values only).
  CASE WHEN jsonb_typeof(q.attribution -> 'first_source') = 'string' AND q.attribution ->> 'first_source' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.attribution ->> 'first_source' END AS first_source,
  CASE WHEN jsonb_typeof(q.attribution -> 'first_medium') = 'string' AND q.attribution ->> 'first_medium' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.attribution ->> 'first_medium' END AS first_medium,
  CASE WHEN jsonb_typeof(q.attribution -> 'first_campaign') = 'string' AND q.attribution ->> 'first_campaign' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.attribution ->> 'first_campaign' END AS first_campaign,
  CASE WHEN jsonb_typeof(q.attribution -> 'last_source') = 'string' AND q.attribution ->> 'last_source' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.attribution ->> 'last_source' END AS last_source,
  CASE WHEN jsonb_typeof(q.attribution -> 'last_medium') = 'string' AND q.attribution ->> 'last_medium' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.attribution ->> 'last_medium' END AS last_medium,
  CASE WHEN jsonb_typeof(q.attribution -> 'last_campaign') = 'string' AND q.attribution ->> 'last_campaign' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN q.attribution ->> 'last_campaign' END AS last_campaign,
  coalesce(jsonb_typeof(q.attribution -> 'gclid') = 'string', false)  AS has_gclid,
  coalesce(jsonb_typeof(q.attribution -> 'fbclid') = 'string', false) AS has_fbclid
FROM public.inquiries q;

CREATE OR REPLACE VIEW reporting.analytics_events AS
SELECT
  e.id                                  AS analytics_event_id,
  e.event_id,
  e.name,
  e.source::text                        AS source,
  e.environment,
  e.occurred_at,
  e.received_at,
  e.session_id,
  e.anon_id,
  e.inquiry_id,
  e.order_id,
  e.product_slug,
  e.rail,
  e.tier::text                          AS tier,
  e.value_minor,
  e.currency,
  e.geo_country,
  e.forwarded_meta,
  e.forwarded_posthog,
  e.forwarded_ga4,
  -- `props` through a key allow-list (src/lib/analytics.ts EventProps). Left
  -- out on purpose: booking_reference, inquiry_reference, landing_page (a URL),
  -- filters (typed search text), pax_breakdown, selected_time, coupon.
  jsonb_strip_nulls(jsonb_build_object(
    'activity_id',       CASE WHEN jsonb_typeof(e.props -> 'activity_id') = 'string' AND e.props ->> 'activity_id' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'activity_id' END,
    'activity_slug',     CASE WHEN jsonb_typeof(e.props -> 'activity_slug') = 'string' AND e.props ->> 'activity_slug' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'activity_slug' END,
    'activity_category', CASE WHEN jsonb_typeof(e.props -> 'activity_category') = 'string' AND e.props ->> 'activity_category' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'activity_category' END,
    'tier',              CASE WHEN jsonb_typeof(e.props -> 'tier') = 'string' AND e.props ->> 'tier' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'tier' END,
    'combo_slug',        CASE WHEN jsonb_typeof(e.props -> 'combo_slug') = 'string' AND e.props ->> 'combo_slug' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'combo_slug' END,
    'page_type',         CASE WHEN jsonb_typeof(e.props -> 'page_type') = 'string' AND e.props ->> 'page_type' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'page_type' END,
    'user_segment',      CASE WHEN jsonb_typeof(e.props -> 'user_segment') = 'string' AND e.props ->> 'user_segment' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'user_segment' END,
    'device_type',       CASE WHEN jsonb_typeof(e.props -> 'device_type') = 'string' AND e.props ->> 'device_type' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'device_type' END,
    'traffic_source',    CASE WHEN jsonb_typeof(e.props -> 'traffic_source') = 'string' AND e.props ->> 'traffic_source' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'traffic_source' END,
    'selected_date',     CASE WHEN jsonb_typeof(e.props -> 'selected_date') = 'string' AND e.props ->> 'selected_date' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'selected_date' END,
    'currency',          CASE WHEN jsonb_typeof(e.props -> 'currency') = 'string' AND e.props ->> 'currency' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'currency' END,
    'payment_method',    CASE WHEN jsonb_typeof(e.props -> 'payment_method') = 'string' AND e.props ->> 'payment_method' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'payment_method' END,
    'booking_status',    CASE WHEN jsonb_typeof(e.props -> 'booking_status') = 'string' AND e.props ->> 'booking_status' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'booking_status' END,
    'inquiry_source',    CASE WHEN jsonb_typeof(e.props -> 'inquiry_source') = 'string' AND e.props ->> 'inquiry_source' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'inquiry_source' END,
    'fulfilment_mode',   CASE WHEN jsonb_typeof(e.props -> 'fulfilment_mode') = 'string' AND e.props ->> 'fulfilment_mode' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'fulfilment_mode' END,
    'rail',              CASE WHEN jsonb_typeof(e.props -> 'rail') = 'string' AND e.props ->> 'rail' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'rail' END,
    'whatsapp_context',  CASE WHEN jsonb_typeof(e.props -> 'whatsapp_context') = 'string' AND e.props ->> 'whatsapp_context' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'whatsapp_context' END,
    'sort',              CASE WHEN jsonb_typeof(e.props -> 'sort') = 'string' AND e.props ->> 'sort' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'sort' END,
    'failure_reason',    CASE WHEN jsonb_typeof(e.props -> 'failure_reason') = 'string' AND e.props ->> 'failure_reason' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'failure_reason' END,
    'field',             CASE WHEN jsonb_typeof(e.props -> 'field') = 'string' AND e.props ->> 'field' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'field' END,
    'method',            CASE WHEN jsonb_typeof(e.props -> 'method') = 'string' AND e.props ->> 'method' ~ '^[A-Za-z0-9_.:/-]{1,64}$' THEN e.props -> 'method' END,
    'guest_count',       CASE WHEN jsonb_typeof(e.props -> 'guest_count') = 'number' THEN e.props -> 'guest_count' END,
    'price',             CASE WHEN jsonb_typeof(e.props -> 'price') = 'number' THEN e.props -> 'price' END,
    'value',             CASE WHEN jsonb_typeof(e.props -> 'value') = 'number' THEN e.props -> 'value' END,
    'item_count',        CASE WHEN jsonb_typeof(e.props -> 'item_count') = 'number' THEN e.props -> 'item_count' END,
    'result_count',      CASE WHEN jsonb_typeof(e.props -> 'result_count') = 'number' THEN e.props -> 'result_count' END,
    'position',          CASE WHEN jsonb_typeof(e.props -> 'position') = 'number' THEN e.props -> 'position' END,
    'has_dietary_filter', CASE WHEN jsonb_typeof(e.props -> 'has_dietary_filter') = 'boolean' THEN e.props -> 'has_dietary_filter' END
  )) AS props
FROM public.analytics_events e;

CREATE OR REPLACE VIEW reporting.activities AS
SELECT
  p.id                          AS product_id,
  p.slug,
  p.title,
  p.tier::text                  AS tier,
  p.status,
  p.category_slug,
  p.confirmation::text          AS confirmation,
  p.fulfilment_mode::text       AS fulfilment_mode,
  p.quote_only,
  p.location,
  p.duration_minutes,
  p.price_from_inr,
  p.price_from_aed,
  p.rating,
  p.review_count,
  p.is_private,
  p.pickup_included,
  p.published_at,
  p.created_at,
  p.updated_at,
  p.deleted_at
FROM public.products p;

-- 4. Privileges: warehouse_reader only. A view gets no grant to anyone by
--    default except through default privileges, so clear every grantee that
--    could exist here before granting. service_role is cleared too: it has no
--    business reading this schema either.
DO $$
DECLARE r text;
BEGIN
  EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA reporting FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA reporting FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA reporting FROM %I', r);
    END IF;
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA reporting TO warehouse_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO warehouse_reader;
