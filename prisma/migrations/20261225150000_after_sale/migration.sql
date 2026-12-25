-- After-sale screens for the Desk (doc 34 section 4.3; contracts in
-- src/server/staffdesk/after-sale-contracts.ts). Additive only: one new table
-- with its trigger, and one index on supplier_bookings. No existing column,
-- constraint or row changes, and code already running never reads the table.
--
-- A change request is a tracked note with a deadline. It moves no money, calls
-- no supplier and is read by no worker. That is why it is not a row of
-- cancellation_requests: the refund worker reads every open row there.
--
-- Rollback: redeploy the previous build. The new objects can stay.

-- The index below locks supplier_bookings against writes while it is built; fail fast behind a long query.
SET LOCAL lock_timeout = '5s';

-- 1. What the client asked for, and what a manager answered.
CREATE TABLE "booking_change_requests" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "inquiry_id" UUID,
    "kind" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "wanted_date" DATE,
    "status" TEXT NOT NULL DEFAULT 'open',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "outcome_note" TEXT,
    "evidence_ref" TEXT,
    "new_order_reference" TEXT,

    CONSTRAINT "booking_change_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "booking_change_requests_kind_check" CHECK ("kind" IN ('date', 'guests', 'name', 'hotel', 'other')),
    CONSTRAINT "booking_change_requests_status_check" CHECK ("status" IN ('open', 'changed', 'rebooked', 'refused', 'withdrawn')),
    -- Closed exactly when a person closed it.
    CONSTRAINT "booking_change_requests_resolved_check" CHECK (
      ("status" = 'open') = ("resolved_at" IS NULL) AND ("resolved_at" IS NULL) = ("resolved_by" IS NULL)),
    CONSTRAINT "booking_change_requests_open_fields_check" CHECK (
      "status" <> 'open' OR ("outcome_note" IS NULL AND "evidence_ref" IS NULL AND "new_order_reference" IS NULL)),
    CONSTRAINT "booking_change_requests_length_check" CHECK (
      char_length("details") <= 500 AND char_length("outcome_note") <= 300
      AND char_length("evidence_ref") <= 120 AND char_length("new_order_reference") <= 40)
);

ALTER TABLE "booking_change_requests"
  ADD CONSTRAINT "booking_change_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "booking_change_requests_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "booking_change_requests_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "booking_change_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "booking_change_requests_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "booking_change_requests_status_due_idx" ON "booking_change_requests" ("status", "due_at");
CREATE INDEX "booking_change_requests_order_idx" ON "booking_change_requests" ("order_id");
CREATE INDEX "booking_change_requests_item_idx" ON "booking_change_requests" ("order_item_id");
CREATE INDEX "booking_change_requests_inquiry_idx" ON "booking_change_requests" ("inquiry_id");
-- One open request per booked activity: two presses give one.
CREATE UNIQUE INDEX "booking_change_requests_one_open_per_item" ON "booking_change_requests" ("order_item_id") WHERE "status" = 'open';

-- 2. The item belongs to the order, what was asked for whom is fixed, and a closed request stays closed.
-- The free text may still be cleared, by the data deletion flow.
CREATE FUNCTION outly_booking_change_requests_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "order_items" WHERE "id" = NEW."order_item_id" AND "order_id" = NEW."order_id") THEN
      RAISE EXCEPTION 'change request: order item % is not on order %', NEW."order_item_id", NEW."order_id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."order_id" <> OLD."order_id" OR NEW."order_item_id" <> OLD."order_item_id" OR NEW."kind" <> OLD."kind"
     OR NEW."requested_by" <> OLD."requested_by" OR NEW."requested_at" <> OLD."requested_at" OR NEW."due_at" <> OLD."due_at" THEN
    RAISE EXCEPTION 'change request: order, item, kind, writer and times are fixed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" <> 'open' AND (NEW."status" <> OLD."status" OR NEW."resolved_by" <> OLD."resolved_by" OR NEW."resolved_at" <> OLD."resolved_at") THEN
    RAISE EXCEPTION 'change request: a closed request stays as it was closed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "booking_change_requests_guard" BEFORE INSERT OR UPDATE ON "booking_change_requests"
  FOR EACH ROW EXECUTE FUNCTION outly_booking_change_requests_guard();

-- 3. A client may quote the operator's booking number.
CREATE INDEX "sb_supplier_booking_id_idx" ON "supplier_bookings" ("supplier_booking_id") WHERE "supplier_booking_id" IS NOT NULL;

-- 4. Row level security, no Supabase API grants, no public execute (prisma/migrations/README.md).
ALTER TABLE "booking_change_requests" ENABLE ROW LEVEL SECURITY;
REVOKE EXECUTE ON FUNCTION outly_booking_change_requests_guard() FROM PUBLIC;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON "booking_change_requests" FROM %I', r);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION outly_booking_change_requests_guard() FROM %I', r);
    END IF;
  END LOOP;
END $$;
