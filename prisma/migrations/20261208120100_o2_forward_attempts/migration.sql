-- Analytics plan batch O2 (review fixes): when the server forwarder last
-- claimed each analytics_events row for GA4 and for PostHog. The retry sweep
-- reads never-tried rows first, then the longest-untried, so rows that keep
-- failing cannot block the queue.
-- Kept apart from 20261208120000_o2_analytics_ids so a slow lock on the busy
-- analytics_events table never holds locks on orders and inquiries.
-- Additive only: nullable columns with no default (a catalogue-only change,
-- no table rewrite); code from before this migration keeps working and the
-- columns can stay if the code is reverted. Older rows stay NULL.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "analytics_events" ADD COLUMN "ga4_attempted_at" TIMESTAMPTZ(6);
ALTER TABLE "analytics_events" ADD COLUMN "posthog_attempted_at" TIMESTAMPTZ(6);
