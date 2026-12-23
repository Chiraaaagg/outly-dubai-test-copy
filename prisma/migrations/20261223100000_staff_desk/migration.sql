-- Staff Desk foundation (doc 31 §2.2, §2.5, §2.6, §2.8, §2.26; contracts in
-- src/server/staffdesk/contracts.ts). Additive only: two widened checks,
-- nullable columns, one partial index and one trigger on live tables, six new
-- tables, and role and grant rows. Nothing is dropped and no existing row is
-- rewritten. Code already running never writes any of the new values, so it
-- keeps working unchanged; with STAFF_DESK_ENABLED off nothing writes them.
--
-- The database repeats the rules that must hold even if a service is wrong:
--   * a sale from the approval limit up (at most AED 2,500) cannot be linked
--     or authorised without a manager's approval for the same booking, total
--     and currency, and one approval serves one order or one link;
--   * a supplier booking for a staff_desk item needs an unrevoked
--     authorisation at the same supplier cost, and no other booking may claim
--     a staff basis;
--   * one booking file has at most one open payment and one open link.
--
-- Section 4 counts the orders that already carry the Desk's rail and
-- collection pair and stops the migration when there are any (doc 31 §2.5).
-- To know before a hosted apply, run the same count first:
--   SELECT count(*) FROM orders WHERE rail = 'assisted' AND payment_collection = 'gateway';
--
-- Rollback: redeploy the previous build with both Desk switches off. The new
-- objects can stay.

-- Several statements below alter live tables; fail fast behind a long query.
SET LOCAL lock_timeout = '5s';

-- 1. The staff_desk origin. New checks go in NOT VALID and are validated
-- separately (prisma/migrations/README.md "Locks").
ALTER TABLE "order_items" DROP CONSTRAINT "oi_fulfilment_origin_check";
ALTER TABLE "order_items" ADD CONSTRAINT "oi_fulfilment_origin_check"
  CHECK ("fulfilment_origin" IN ('instant_checkout', 'assisted_conversion', 'staff_desk')) NOT VALID;
ALTER TABLE "order_items" VALIDATE CONSTRAINT "oi_fulfilment_origin_check";

-- 2. Quotes owned by a staff member. Exactly one owner column, matching owner_kind.
ALTER TABLE "quotes" ADD COLUMN "staff_user_id" UUID;
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_staff_user_id_fkey"
  FOREIGN KEY ("staff_user_id") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "quotes" VALIDATE CONSTRAINT "quotes_staff_user_id_fkey";
ALTER TABLE "quotes" DROP CONSTRAINT "quotes_owner_check";
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_owner_check" CHECK (
  ("owner_kind" = 'customer' AND "customer_id" IS NOT NULL AND "guest_session_id" IS NULL AND "staff_user_id" IS NULL)
  OR ("owner_kind" = 'guest' AND "guest_session_id" IS NOT NULL AND "customer_id" IS NULL AND "staff_user_id" IS NULL)
  OR ("owner_kind" = 'staff' AND "staff_user_id" IS NOT NULL AND "customer_id" IS NULL AND "guest_session_id" IS NULL)) NOT VALID;
ALTER TABLE "quotes" VALIDATE CONSTRAINT "quotes_owner_check";
CREATE UNIQUE INDEX "quotes_staff_fingerprint_active_key" ON "quotes" ("staff_user_id", "fingerprint")
  WHERE "status" = 'active' AND "staff_user_id" IS NOT NULL;
CREATE INDEX "quotes_staff_status_idx" ON "quotes" ("staff_user_id", "status");

-- 3. What a supplier commit rests on. Null = a public booking, as today.
ALTER TABLE "supplier_bookings" ADD COLUMN "commit_basis" TEXT;
ALTER TABLE "supplier_bookings" ADD CONSTRAINT "sb_commit_basis_check"
  CHECK ("commit_basis" IS NULL OR "commit_basis" IN ('gateway_evidence', 'staff_gateway', 'staff_manual', 'staff_credit')) NOT VALID;
ALTER TABLE "supplier_bookings" VALIDATE CONSTRAINT "sb_commit_basis_check";

-- 4. One open payment per booking file. Only Desk orders carry this rail and
-- collection pair: conversion writes manual_link, the website self_serve.
-- An older order with this pair would be read as a Desk sale, so with any such
-- order nothing is applied and a person decides what it is.
DO $$
DECLARE
  existing BIGINT;
BEGIN
  SELECT count(*) INTO existing FROM "orders" WHERE "rail" = 'assisted' AND "payment_collection" = 'gateway';
  IF existing <> 0 THEN
    RAISE EXCEPTION 'staff Desk migration stopped: % order(s) already have rail = assisted and payment_collection = gateway. Only Desk orders may have both. Check these orders before applying it again.', existing
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
CREATE UNIQUE INDEX "orders_one_open_desk_payment" ON "orders" ("source_inquiry_id")
  WHERE "rail" = 'assisted' AND "payment_collection" = 'gateway' AND "status" IN ('pending_payment', 'paid', 'supplier_pending');

-- 5. The booking file: what the inquiry itself cannot hold. No supplier cost.
CREATE TABLE "desk_files" (
    "inquiry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "idempotency_key" TEXT,
    "draft" JSONB NOT NULL DEFAULT '{"lines": []}',
    "last_check" JSONB,
    "approval_baseline" JSONB,
    "approval_requested_at" TIMESTAMPTZ(6),
    "approval_requested_by" UUID,
    "approval_opened_by" UUID,
    "change_reviewed_quote_id" UUID,
    "change_reviewed_by" UUID,
    "change_reviewed_at" TIMESTAMPTZ(6),
    "delivery_choice" TEXT,
    "contact_channel" TEXT,
    "contact_hash" TEXT,
    "contact_verified_at" TIMESTAMPTZ(6),
    "unpaid_reason" TEXT,
    "moved_to_manual_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "desk_files_pkey" PRIMARY KEY ("inquiry_id")
);

CREATE UNIQUE INDEX "desk_files_creator_idempotency_key" ON "desk_files" ("created_by", "idempotency_key");
CREATE INDEX "desk_files_created_idx" ON "desk_files" ("created_at" DESC);

ALTER TABLE "desk_files" ADD CONSTRAINT "desk_files_inquiry_id_fkey"
  FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_files" ADD CONSTRAINT "desk_files_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "desk_files" ADD CONSTRAINT "desk_files_draft_check" CHECK (jsonb_typeof("draft") = 'object');
ALTER TABLE "desk_files" ADD CONSTRAINT "desk_files_delivery_choice_check"
  CHECK ("delivery_choice" IS NULL OR "delivery_choice" IN ('email', 'by_staff'));
ALTER TABLE "desk_files" ADD CONSTRAINT "desk_files_contact_check" CHECK (
  ("contact_channel" IS NULL OR "contact_channel" IN ('email', 'phone'))
  AND ("contact_hash" IS NULL OR "contact_hash" ~ '^[0-9a-f]{64}$')
  AND ("contact_verified_at" IS NULL OR ("contact_channel" IS NOT NULL AND "contact_hash" IS NOT NULL)));
-- A request always names who asked. The name may stay after the request is cleared.
ALTER TABLE "desk_files" ADD CONSTRAINT "desk_files_approval_request_check"
  CHECK ("approval_requested_at" IS NULL OR "approval_requested_by" IS NOT NULL);

-- 6. Who a file was handed to. A current handler has no removed_at.
CREATE TABLE "desk_file_handlers" (
    "id" UUID NOT NULL,
    "inquiry_id" UUID NOT NULL,
    "staff_user_id" UUID NOT NULL,
    "added_by" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(6),

    CONSTRAINT "desk_file_handlers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "desk_file_handlers_one_current" ON "desk_file_handlers" ("inquiry_id", "staff_user_id") WHERE "removed_at" IS NULL;
CREATE INDEX "desk_file_handlers_inquiry_idx" ON "desk_file_handlers" ("inquiry_id", "added_at");
CREATE INDEX "desk_file_handlers_staff_idx" ON "desk_file_handlers" ("staff_user_id");

ALTER TABLE "desk_file_handlers" ADD CONSTRAINT "desk_file_handlers_inquiry_id_fkey"
  FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_file_handlers" ADD CONSTRAINT "desk_file_handlers_staff_user_id_fkey"
  FOREIGN KEY ("staff_user_id") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_file_handlers" ADD CONSTRAINT "desk_file_handlers_added_by_fkey"
  FOREIGN KEY ("added_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 7. A manager's approval of one sale. It covers either way to pay (owner,
-- 23 December 2026), so it names no channel.
CREATE TABLE "desk_sale_approvals" (
    "id" UUID NOT NULL,
    "inquiry_id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "draft_hash" TEXT NOT NULL,
    "currency" "currency" NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "total_aed_minor" BIGINT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "approved_by" UUID NOT NULL,
    "approved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "session_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "self_approved" BOOLEAN NOT NULL DEFAULT false,
    "change_reviewed_at" TIMESTAMPTZ(6),
    "used_order_id" UUID,
    "used_pay_link_id" UUID,
    "withdrawn_at" TIMESTAMPTZ(6),
    "withdrawn_by" UUID,

    CONSTRAINT "desk_sale_approvals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "desk_sale_approvals_used_order_key" ON "desk_sale_approvals" ("used_order_id");
CREATE UNIQUE INDEX "desk_sale_approvals_used_pay_link_key" ON "desk_sale_approvals" ("used_pay_link_id");
CREATE INDEX "desk_sale_approvals_inquiry_idx" ON "desk_sale_approvals" ("inquiry_id", "approved_at" DESC);
CREATE INDEX "desk_sale_approvals_quote_idx" ON "desk_sale_approvals" ("quote_id");

-- 8. A payment link: permission to pay for one draft. Only the token's hash is
-- compared; the ciphertext exists for "Copy message" and goes at close.
CREATE TABLE "desk_pay_links" (
    "id" UUID NOT NULL,
    "inquiry_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "draft_hash" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "currency" "currency" NOT NULL,
    "rail" TEXT NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "total_aed_minor" BIGINT NOT NULL,
    "fx_inr_per_aed" TEXT,
    "fx_version" INTEGER,
    "fx_recorded_at" TIMESTAMPTZ(6),
    "reserved_net_aed_minor" BIGINT NOT NULL,
    "approval_from_minor" BIGINT NOT NULL,
    "approval_id" UUID,
    "issued_by" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "session_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "token_ciphertext" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "first_pressed_at" TIMESTAMPTZ(6),
    "terms_version" TEXT,
    "terms_accepted_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    "close_reason" TEXT,
    "changed_to" JSONB,
    "replaces_id" UUID,

    CONSTRAINT "desk_pay_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "desk_pay_links_one_open" ON "desk_pay_links" ("inquiry_id") WHERE "closed_at" IS NULL;
CREATE UNIQUE INDEX "desk_pay_links_token_hash_key" ON "desk_pay_links" ("token_hash");
-- One approval never gives two links.
CREATE UNIQUE INDEX "desk_pay_links_approval_key" ON "desk_pay_links" ("approval_id");
CREATE UNIQUE INDEX "desk_pay_links_replaces_key" ON "desk_pay_links" ("replaces_id");
CREATE UNIQUE INDEX "desk_pay_links_inquiry_idempotency_key" ON "desk_pay_links" ("inquiry_id", "idempotency_key");
CREATE INDEX "desk_pay_links_inquiry_idx" ON "desk_pay_links" ("inquiry_id", "issued_at" DESC);
CREATE INDEX "desk_pay_links_issuer_idx" ON "desk_pay_links" ("issued_by", "issued_at");
-- The booking tick closes ended links once a minute.
CREATE INDEX "desk_pay_links_open_expiry_idx" ON "desk_pay_links" ("expires_at") WHERE "closed_at" IS NULL;

ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_inquiry_id_fkey"
  FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_approval_id_fkey"
  FOREIGN KEY ("approval_id") REFERENCES "desk_sale_approvals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_issued_by_fkey"
  FOREIGN KEY ("issued_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_replaces_id_fkey"
  FOREIGN KEY ("replaces_id") REFERENCES "desk_pay_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_totals_check"
  CHECK ("total_minor" > 0 AND "total_aed_minor" > 0 AND "reserved_net_aed_minor" >= 0);
-- AED: the value the limits use is the total. INR: never below the total
-- converted at the stored rate (paise / INR per AED = fils).
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_aed_value_check" CHECK (
  CASE
    WHEN "currency" = 'AED' THEN "total_aed_minor" = "total_minor"
    WHEN "fx_inr_per_aed" IS NULL OR "fx_inr_per_aed" !~ '^\d{1,6}(\.\d{1,2})?$' THEN false
    ELSE "fx_inr_per_aed"::numeric > 0 AND "total_aed_minor" * "fx_inr_per_aed"::numeric >= "total_minor"
  END);
-- The owner's rule: a manager approves from AED 2,500.
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_approval_check" CHECK (
  "approval_from_minor" > 0 AND "approval_from_minor" <= 250000
  AND ("total_aed_minor" < "approval_from_minor" OR "approval_id" IS NOT NULL));
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');
-- 24 hours at most; the slack only covers the clock difference between the app and the database.
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_expiry_check"
  CHECK ("expires_at" > "issued_at" AND "expires_at" <= "issued_at" + interval '24 hours 5 minutes');
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_terms_check"
  CHECK (("terms_version" IS NULL) = ("terms_accepted_at" IS NULL));
ALTER TABLE "desk_pay_links" ADD CONSTRAINT "desk_pay_links_close_check" CHECK (
  ("closed_at" IS NULL) = ("close_reason" IS NULL)
  AND ("close_reason" IS NULL OR "close_reason" IN ('cancelled', 'replaced', 'changed', 'expired', 'spent'))
  AND ("closed_at" IS NULL OR "token_ciphertext" IS NULL)
  AND ("closed_at" IS NOT NULL OR "closed_by" IS NULL)
  AND ("changed_to" IS NULL OR ("closed_at" IS NOT NULL AND "close_reason" = 'changed')));

ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_inquiry_id_fkey"
  FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_approved_by_fkey"
  FOREIGN KEY ("approved_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_used_order_id_fkey"
  FOREIGN KEY ("used_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_used_pay_link_id_fkey"
  FOREIGN KEY ("used_pay_link_id") REFERENCES "desk_pay_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_totals_check"
  CHECK ("total_minor" > 0 AND "total_aed_minor" > 0 AND ("currency" <> 'AED' OR "total_aed_minor" = "total_minor"));
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_expiry_check" CHECK ("expires_at" > "approved_at");
-- One order or one link, and never both used and withdrawn.
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_use_check"
  CHECK (num_nonnulls("used_order_id", "used_pay_link_id", "withdrawn_at") <= 1);
ALTER TABLE "desk_sale_approvals" ADD CONSTRAINT "desk_sale_approvals_withdrawn_check"
  CHECK (("withdrawn_at" IS NULL) = ("withdrawn_by" IS NULL));

-- 9. One review row per Desk order, written with the order.
CREATE TABLE "desk_sale_reviews" (
    "order_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "split_flag" BOOLEAN NOT NULL DEFAULT false,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "desk_sale_reviews_pkey" PRIMARY KEY ("order_id")
);

CREATE INDEX "desk_sale_reviews_open_idx" ON "desk_sale_reviews" ("created_at" DESC) WHERE "reviewed_at" IS NULL;

ALTER TABLE "desk_sale_reviews" ADD CONSTRAINT "desk_sale_reviews_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_sale_reviews" ADD CONSTRAINT "desk_sale_reviews_reviewed_by_fkey"
  FOREIGN KEY ("reviewed_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "desk_sale_reviews" ADD CONSTRAINT "desk_sale_reviews_kind_check"
  CHECK ("kind" IN ('direct', 'approved', 'self_approved'));
ALTER TABLE "desk_sale_reviews" ADD CONSTRAINT "desk_sale_reviews_reviewed_check"
  CHECK (("reviewed_at" IS NULL) = ("reviewed_by" IS NULL));

-- 10. What lets one staff_desk item spend supplier funds.
CREATE TABLE "staff_booking_authorisations" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "quote_line_index" INTEGER NOT NULL,
    "environment" "supplier_environment" NOT NULL,
    "account_id" TEXT NOT NULL DEFAULT 'default',
    "mapping_id" UUID NOT NULL,
    "approved_offer_hash" TEXT NOT NULL,
    "expected_net_aed_minor" BIGINT NOT NULL,
    "expected_net_usd_minor" BIGINT,
    "sell_currency" "currency" NOT NULL,
    "sell_minor" BIGINT NOT NULL,
    "list_minor" BIGINT NOT NULL,
    "floor_minor" BIGINT NOT NULL,
    "margin_bps" INTEGER NOT NULL,
    "margin_policy_version" INTEGER NOT NULL,
    "basis" TEXT NOT NULL,
    "payment_id" UUID,
    "receipt_id" UUID,
    "credit_approval_id" UUID,
    "pay_link_id" UUID,
    "prepared_by" UUID NOT NULL,
    "authorised_by" UUID NOT NULL,
    "authorised_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "session_id" UUID NOT NULL,
    "order_total_minor" BIGINT NOT NULL,
    "order_total_aed_minor" BIGINT NOT NULL,
    "fx_inr_per_aed" TEXT,
    "fx_version" INTEGER,
    "approval_from_minor" BIGINT NOT NULL,
    "approval_id" UUID,
    "second_approver" UUID,
    "delivery_choice" TEXT,
    "intake_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "consumed_by_supplier_booking_id" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,
    "revoke_reason" TEXT,
    "request_hash" TEXT NOT NULL,

    CONSTRAINT "staff_booking_authorisations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "staff_booking_authorisations_one_unrevoked" ON "staff_booking_authorisations" ("order_item_id") WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "staff_booking_authorisations_receipt_key" ON "staff_booking_authorisations" ("receipt_id");
CREATE UNIQUE INDEX "staff_booking_authorisations_consumed_key" ON "staff_booking_authorisations" ("consumed_by_supplier_booking_id");
CREATE INDEX "staff_booking_authorisations_order_idx" ON "staff_booking_authorisations" ("order_id");
CREATE INDEX "staff_booking_authorisations_item_idx" ON "staff_booking_authorisations" ("order_item_id");
CREATE INDEX "staff_booking_authorisations_quote_idx" ON "staff_booking_authorisations" ("quote_id");
CREATE INDEX "staff_booking_authorisations_payment_idx" ON "staff_booking_authorisations" ("payment_id");
CREATE INDEX "staff_booking_authorisations_pay_link_idx" ON "staff_booking_authorisations" ("pay_link_id");
CREATE INDEX "staff_booking_authorisations_approval_idx" ON "staff_booking_authorisations" ("approval_id");
-- The daily limit sums one person's rows for one Dubai day.
CREATE INDEX "staff_booking_authorisations_authoriser_idx" ON "staff_booking_authorisations" ("authorised_by", "authorised_at");

ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_order_item_id_fkey"
  FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_payment_id_fkey"
  FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_pay_link_id_fkey"
  FOREIGN KEY ("pay_link_id") REFERENCES "desk_pay_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_authorised_by_fkey"
  FOREIGN KEY ("authorised_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_approval_id_fkey"
  FOREIGN KEY ("approval_id") REFERENCES "desk_sale_approvals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "staff_booking_authorisations_consumed_booking_fkey"
  FOREIGN KEY ("consumed_by_supplier_booking_id") REFERENCES "supplier_bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_amounts_check" CHECK (
  "expected_net_aed_minor" >= 0 AND ("expected_net_usd_minor" IS NULL OR "expected_net_usd_minor" >= 0)
  AND "sell_minor" > 0 AND "list_minor" >= 0 AND "floor_minor" >= 0
  AND "order_total_minor" > 0 AND "order_total_aed_minor" > 0 AND "quote_line_index" >= 0);
-- Exactly the proof the basis names.
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_basis_check" CHECK (
  ("basis" = 'gateway' AND "payment_id" IS NOT NULL AND "receipt_id" IS NULL AND "credit_approval_id" IS NULL)
  OR ("basis" IN ('cash', 'bank_transfer', 'card_machine') AND "receipt_id" IS NOT NULL AND "payment_id" IS NULL AND "credit_approval_id" IS NULL)
  OR ("basis" = 'approved_credit' AND "credit_approval_id" IS NOT NULL AND "payment_id" IS NULL AND "receipt_id" IS NULL));
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_second_approver_check"
  CHECK ("second_approver" IS NULL OR "second_approver" <> "authorised_by");
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_aed_value_check" CHECK (
  CASE
    WHEN "sell_currency" = 'AED' THEN "order_total_aed_minor" = "order_total_minor"
    WHEN "fx_inr_per_aed" IS NULL OR "fx_inr_per_aed" !~ '^\d{1,6}(\.\d{1,2})?$' THEN false
    ELSE "fx_inr_per_aed"::numeric > 0 AND "order_total_aed_minor" * "fx_inr_per_aed"::numeric >= "order_total_minor"
  END);
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_approval_check" CHECK (
  "approval_from_minor" > 0 AND "approval_from_minor" <= 250000
  AND ("order_total_aed_minor" < "approval_from_minor" OR "approval_id" IS NOT NULL));
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_delivery_choice_check"
  CHECK ("delivery_choice" IS NULL OR "delivery_choice" IN ('email', 'by_staff'));
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_consumed_check"
  CHECK (("consumed_at" IS NULL) = ("consumed_by_supplier_booking_id" IS NULL));
ALTER TABLE "staff_booking_authorisations" ADD CONSTRAINT "sba_revoked_check"
  CHECK (("revoked_at" IS NULL) = ("revoke_reason" IS NULL) AND ("revoked_at" IS NOT NULL OR "revoked_by" IS NULL));

-- 11. Approvals: append-only. The use or the withdrawal is written once, and a
-- use must be the sale that was approved.
CREATE FUNCTION outly_desk_sale_approvals_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  later CONSTANT text[] := ARRAY['used_order_id', 'used_pay_link_id', 'withdrawn_at', 'withdrawn_by'];
  o RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'desk_sale_approvals is append-only' USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - later) IS DISTINCT FROM (to_jsonb(OLD) - later) THEN
    RAISE EXCEPTION 'desk_sale_approvals: approval % cannot be edited', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF num_nonnulls(OLD."used_order_id", OLD."used_pay_link_id", OLD."withdrawn_at") > 0 AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'desk_sale_approvals: approval % is already used or withdrawn', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."used_order_id" IS NOT NULL AND OLD."used_order_id" IS NULL THEN
    SELECT "source_inquiry_id", "currency", CASE WHEN "currency" = 'AED' THEN "total_aed" ELSE "total_inr" END AS total
      INTO o FROM "orders" WHERE "id" = NEW."used_order_id";
    IF o."source_inquiry_id" IS DISTINCT FROM NEW."inquiry_id" OR o."currency" IS DISTINCT FROM NEW."currency" OR o.total IS DISTINCT FROM NEW."total_minor" THEN
      RAISE EXCEPTION 'desk_sale_approvals: order % is not the sale approval % covers', NEW."used_order_id", NEW."id" USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "desk_pay_links" l WHERE l."approval_id" = NEW."id") THEN
      RAISE EXCEPTION 'desk_sale_approvals: approval % already carries a payment link', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."used_pay_link_id" IS NOT NULL AND OLD."used_pay_link_id" IS NULL
     AND NOT EXISTS (SELECT 1 FROM "desk_pay_links" l WHERE l."id" = NEW."used_pay_link_id" AND l."approval_id" = NEW."id") THEN
    RAISE EXCEPTION 'desk_sale_approvals: link % was not issued on approval %', NEW."used_pay_link_id", NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  -- A link issued on this approval is cancelled as a link; the approval stays used.
  IF NEW."withdrawn_at" IS NOT NULL AND OLD."withdrawn_at" IS NULL
     AND EXISTS (SELECT 1 FROM "desk_pay_links" l WHERE l."approval_id" = NEW."id") THEN
    RAISE EXCEPTION 'desk_sale_approvals: approval % already carries a payment link', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER desk_sale_approvals_guard BEFORE UPDATE OR DELETE ON "desk_sale_approvals"
  FOR EACH ROW EXECUTE FUNCTION outly_desk_sale_approvals_guard();

-- 12. Payment links: the approval must be for exactly this sale; afterwards
-- only the press, the terms and the close are written, and a closed link
-- never changes again.
CREATE FUNCTION outly_desk_pay_links_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  later CONSTANT text[] := ARRAY['token_ciphertext', 'first_pressed_at', 'terms_version', 'terms_accepted_at', 'closed_at', 'closed_by', 'close_reason', 'changed_to'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'desk_pay_links is append-only' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."approval_id" IS NOT NULL THEN
      -- FOR UPDATE: a withdrawal or another use running now is seen, not raced.
      PERFORM 1 FROM "desk_sale_approvals" a
        WHERE a."id" = NEW."approval_id" AND a."inquiry_id" = NEW."inquiry_id" AND a."draft_hash" = NEW."draft_hash"
          AND a."currency" = NEW."currency" AND a."total_minor" = NEW."total_minor" AND a."total_aed_minor" = NEW."total_aed_minor"
          AND a."withdrawn_at" IS NULL AND a."used_order_id" IS NULL AND a."used_pay_link_id" IS NULL
        FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'desk_pay_links: approval % does not cover this link', NEW."approval_id" USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."closed_at" IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'desk_pay_links: link % is closed', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - later) IS DISTINCT FROM (to_jsonb(OLD) - later) THEN
    RAISE EXCEPTION 'desk_pay_links: link % cannot be edited', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."token_ciphertext" IS DISTINCT FROM OLD."token_ciphertext" AND NEW."closed_at" IS NULL THEN
    RAISE EXCEPTION 'desk_pay_links: the token of link % is cleared only at close', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."first_pressed_at" IS NOT NULL AND NEW."first_pressed_at" IS DISTINCT FROM OLD."first_pressed_at" THEN
    RAISE EXCEPTION 'desk_pay_links: the first press of link % is already recorded', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER desk_pay_links_guard BEFORE INSERT OR UPDATE OR DELETE ON "desk_pay_links"
  FOR EACH ROW EXECUTE FUNCTION outly_desk_pay_links_guard();

-- 13. Authorisations. At insert the row is compared with the order, the
-- payment, the approval and the link it names, so a sale at or above the
-- limit cannot rest on a missing, borrowed or mismatched approval. The order
-- and the approval's use are written first, in the same transaction.
CREATE FUNCTION outly_staff_authorisations_match() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  o RECORD;
  l RECORD;
BEGIN
  SELECT i."fulfilment_origin", r."rail", r."source_inquiry_id", r."currency",
         CASE WHEN r."currency" = 'AED' THEN r."total_aed" ELSE r."total_inr" END AS total
    INTO o
    FROM "order_items" i JOIN "orders" r ON r."id" = i."order_id"
    WHERE i."id" = NEW."order_item_id" AND r."id" = NEW."order_id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'staff_booking_authorisations: item % is not on order %', NEW."order_item_id", NEW."order_id" USING ERRCODE = 'check_violation';
  END IF;
  IF o."fulfilment_origin" <> 'staff_desk' OR o."rail" <> 'assisted' OR o."source_inquiry_id" IS NULL THEN
    RAISE EXCEPTION 'staff_booking_authorisations: item % was not sold on the Desk', NEW."order_item_id" USING ERRCODE = 'check_violation';
  END IF;
  IF o."currency" <> NEW."sell_currency" OR o.total <> NEW."order_total_minor" THEN
    RAISE EXCEPTION 'staff_booking_authorisations: total differs from order %', NEW."order_id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."payment_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."order_id" = NEW."order_id" AND p."source" = 'gateway_verified'
  ) THEN
    RAISE EXCEPTION 'staff_booking_authorisations: payment % is not a gateway payment of order %', NEW."payment_id", NEW."order_id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."approval_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "desk_sale_approvals" a
    WHERE a."id" = NEW."approval_id" AND a."inquiry_id" = o."source_inquiry_id" AND a."currency" = NEW."sell_currency"
      AND a."total_minor" = NEW."order_total_minor" AND a."total_aed_minor" = NEW."order_total_aed_minor"
      AND (a."used_order_id" = NEW."order_id" OR a."used_pay_link_id" = NEW."pay_link_id")
  ) THEN
    RAISE EXCEPTION 'staff_booking_authorisations: approval % does not cover order %', NEW."approval_id", NEW."order_id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."pay_link_id" IS NOT NULL THEN
    SELECT * INTO l FROM "desk_pay_links" WHERE "id" = NEW."pay_link_id";
    -- The link's own values, so the AED value or the limit cannot be lowered between link and order.
    IF NOT FOUND OR l."closed_at" IS NOT NULL
       OR l."inquiry_id" <> o."source_inquiry_id" OR l."currency" <> NEW."sell_currency"
       OR l."total_minor" <> NEW."order_total_minor" OR l."total_aed_minor" <> NEW."order_total_aed_minor"
       OR l."fx_inr_per_aed" IS DISTINCT FROM NEW."fx_inr_per_aed"
       OR l."approval_from_minor" <> NEW."approval_from_minor" OR l."approval_id" IS DISTINCT FROM NEW."approval_id" THEN
      RAISE EXCEPTION 'staff_booking_authorisations: link % does not cover order %', NEW."pay_link_id", NEW."order_id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER staff_booking_authorisations_match BEFORE INSERT ON "staff_booking_authorisations"
  FOR EACH ROW EXECUTE FUNCTION outly_staff_authorisations_match();

-- Afterwards only the consume and the revoke are written, each once. A revoke
-- is refused once a confirm was sent for the consuming booking (the same test
-- as `releaseHold`): from then on the supplier's answer is judged on the
-- payment alone. The sender holds this row FOR SHARE, so a revoke waits for it.
CREATE FUNCTION outly_staff_authorisations_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  later CONSTANT text[] := ARRAY['consumed_at', 'consumed_by_supplier_booking_id', 'revoked_at', 'revoked_by', 'revoke_reason'];
  confirms BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'staff_booking_authorisations is append-only' USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - later) IS DISTINCT FROM (to_jsonb(OLD) - later) THEN
    RAISE EXCEPTION 'staff_booking_authorisations: authorisation % cannot be edited', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."revoked_at" IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'staff_booking_authorisations: authorisation % is revoked', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."consumed_at" IS DISTINCT FROM OLD."consumed_at" OR NEW."consumed_by_supplier_booking_id" IS DISTINCT FROM OLD."consumed_by_supplier_booking_id" THEN
    IF OLD."consumed_at" IS NOT NULL OR NEW."revoked_at" IS NOT NULL THEN
      RAISE EXCEPTION 'staff_booking_authorisations: authorisation % is already used or revoked', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "supplier_bookings" b WHERE b."id" = NEW."consumed_by_supplier_booking_id" AND b."order_item_id" = NEW."order_item_id") THEN
      RAISE EXCEPTION 'staff_booking_authorisations: booking % is for another item', NEW."consumed_by_supplier_booking_id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."revoked_at" IS NOT NULL AND OLD."revoked_at" IS NULL AND OLD."consumed_by_supplier_booking_id" IS NOT NULL THEN
    SELECT count(*) FILTER (WHERE e."kind" = 'request_sent') - count(*) FILTER (WHERE e."kind" = 'not_sent')
      INTO confirms
      FROM "supplier_booking_events" e
      WHERE e."supplier_booking_id" = OLD."consumed_by_supplier_booking_id" AND e."operation" = 'bookings.confirm';
    IF confirms > 0 THEN
      RAISE EXCEPTION 'staff_booking_authorisations: a confirm was already sent for authorisation %', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER staff_booking_authorisations_guard BEFORE UPDATE OR DELETE ON "staff_booking_authorisations"
  FOR EACH ROW EXECUTE FUNCTION outly_staff_authorisations_guard();

-- 14. Origin and basis go together on a supplier booking. Positive pairing
-- only: a booking whose item has another origin (or no item, a drill) is not
-- judged unless it claims a staff basis.
CREATE FUNCTION outly_supplier_bookings_staff_basis() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  origin TEXT;
  staff_basis BOOLEAN := COALESCE(NEW."commit_basis" IN ('staff_gateway', 'staff_manual', 'staff_credit'), false);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."commit_basis" IS DISTINCT FROM OLD."commit_basis" THEN
      RAISE EXCEPTION 'supplier_bookings: the commit basis of booking % is fixed', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."order_item_id" IS NOT NULL THEN
    SELECT i."fulfilment_origin" INTO origin FROM "order_items" i WHERE i."id" = NEW."order_item_id";
  END IF;
  IF staff_basis AND origin IS DISTINCT FROM 'staff_desk' THEN
    RAISE EXCEPTION 'supplier_bookings: basis % needs an item sold on the Desk', NEW."commit_basis" USING ERRCODE = 'check_violation';
  END IF;
  IF origin = 'instant_checkout' AND NEW."commit_basis" IS NOT NULL AND NEW."commit_basis" <> 'gateway_evidence' THEN
    RAISE EXCEPTION 'supplier_bookings: basis % is not for a website item', NEW."commit_basis" USING ERRCODE = 'check_violation';
  END IF;
  IF origin = 'staff_desk' THEN
    IF NOT staff_basis THEN
      RAISE EXCEPTION 'supplier_bookings: an item sold on the Desk needs a staff basis' USING ERRCODE = 'check_violation';
    END IF;
    -- One authorisation, one booking. The same key may arrive twice: the insert
    -- is ON CONFLICT DO NOTHING, and this trigger runs before the conflict is found.
    IF NOT EXISTS (
      SELECT 1 FROM "staff_booking_authorisations" a
      WHERE a."order_item_id" = NEW."order_item_id" AND a."revoked_at" IS NULL
        AND a."expected_net_aed_minor" = NEW."expected_net_minor"
        AND NEW."commit_basis" = CASE a."basis" WHEN 'gateway' THEN 'staff_gateway' WHEN 'approved_credit' THEN 'staff_credit' ELSE 'staff_manual' END
        AND (a."consumed_by_supplier_booking_id" IS NULL OR EXISTS (
          SELECT 1 FROM "supplier_bookings" b
          WHERE b."id" = a."consumed_by_supplier_booking_id" AND b."idempotency_key" = NEW."idempotency_key"))
    ) THEN
      RAISE EXCEPTION 'supplier_bookings: no open authorisation for item % at this cost and basis', NEW."order_item_id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER supplier_bookings_staff_basis BEFORE INSERT OR UPDATE OF "commit_basis" ON "supplier_bookings"
  FOR EACH ROW EXECUTE FUNCTION outly_supplier_bookings_staff_basis();

-- 15. Roles and grants (doc 31 §2.11), the same matrix as
-- src/server/lib/permissions.ts. Only where roles exist: on a fresh database
-- the seed creates them all afterwards. `admin` gets all five, or
-- `hasFullRights` would turn false for every administrator. Nothing is
-- granted to agent, agent_lead or ops, and nothing is deleted.
INSERT INTO "roles" ("id", "code", "name")
SELECT gen_random_uuid(), n."code", n."name"
FROM (VALUES ('desk_agent', 'Desk agent'), ('desk_approver', 'Desk manager')) AS n("code", "name")
WHERE EXISTS (SELECT 1 FROM "roles")
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", g."permission"
FROM "roles" r
JOIN (VALUES
    ('admin', 'desk.use'),
    ('admin', 'desk.commit'),
    ('admin', 'desk.approve'),
    ('admin', 'desk.costs.view'),
    ('admin', 'desk.tickets.own'),
    ('desk_agent', 'desk.use'),
    ('desk_agent', 'desk.commit'),
    ('desk_agent', 'desk.tickets.own'),
    ('desk_approver', 'desk.use'),
    ('desk_approver', 'desk.commit'),
    ('desk_approver', 'desk.approve'),
    ('desk_approver', 'desk.costs.view'),
    ('desk_approver', 'desk.tickets.own')
  ) AS g("code", "permission") ON g."code" = r."code"
ON CONFLICT DO NOTHING;

-- 16. Row level security and no Supabase API grants on the new tables. None
-- owns a sequence (UUID keys).
ALTER TABLE "desk_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "desk_file_handlers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "desk_sale_approvals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "desk_pay_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "desk_sale_reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "staff_booking_authorisations" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "desk_files", "desk_file_handlers", "desk_sale_approvals", "desk_pay_links", "desk_sale_reviews", "staff_booking_authorisations" FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- 17. The new trigger functions are not callable by PUBLIC or the API roles
-- (same rule as migration 20261130120000).
DO $$
DECLARE f text; r text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'outly_desk_sale_approvals_guard()',
    'outly_desk_pay_links_guard()',
    'outly_staff_authorisations_match()',
    'outly_staff_authorisations_guard()',
    'outly_supplier_bookings_staff_basis()'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I', f, r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
