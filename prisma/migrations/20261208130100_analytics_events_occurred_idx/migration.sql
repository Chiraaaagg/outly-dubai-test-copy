-- Index for the analytics warehouse sync (analytics plan W1).
--
-- The nightly sync reads `reporting.analytics_events` one UTC day at a time,
-- in pages ordered by (occurred_at, id) (keyset paging). Without an index
-- leading on occurred_at every page is a sequential scan plus a sort, which
-- grows with the table and runs under the reader's 120 s statement timeout.
-- With it each page is an index range scan.
--
-- Forward-only and additive: one plain b-tree index, nothing else. Plain
-- CREATE INDEX, not CONCURRENTLY, for the reason given in
-- 20261123130000_retention_purge_expiry_indexes: one transaction per file
-- with its own lock timeout. It holds a SHARE lock on analytics_events while
-- the index builds, which delays event inserts for that time only (the table
-- is small at pilot size). The lock timeout makes the migration fail fast, to
-- be retried, instead of queueing behind a long query.
--
-- Rollback: DROP INDEX analytics_events_occurred_idx; (and remove the
-- @@index line from schema.prisma).

SET LOCAL lock_timeout = '5s';

CREATE INDEX "analytics_events_occurred_idx" ON "analytics_events"("occurred_at", "id");
