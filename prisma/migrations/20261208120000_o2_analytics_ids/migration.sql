-- Analytics plan batch O2 (server-side purchase): GA4 and PostHog join keys
-- plus the measurement-consent snapshot on orders and inquiries.
-- Additive only: nullable columns with no default (a catalogue-only change,
-- no table rewrite), so code from before this migration keeps working and the
-- columns can stay if the code is reverted. Older rows stay NULL.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "orders" ADD COLUMN "ga_client_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "ga_session_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "analytics_aid" TEXT;
ALTER TABLE "orders" ADD COLUMN "analytics_consent" BOOLEAN;

ALTER TABLE "inquiries" ADD COLUMN "ga_client_id" TEXT;
ALTER TABLE "inquiries" ADD COLUMN "ga_session_id" TEXT;
ALTER TABLE "inquiries" ADD COLUMN "analytics_aid" TEXT;
ALTER TABLE "inquiries" ADD COLUMN "analytics_consent" BOOLEAN;
