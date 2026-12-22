-- Security audit L3: split the dedicated `payments.mark_paid` permission from
-- the generic agent grant. Inquiry conversion (inquiry.service.convertToOrder)
-- now requires it on top of `inquiries.convert`, so a plain agent can no longer
-- both convert an inquiry and assert the payment amount unaided.
--
-- Additive and forward-compatible: grants the permission to the supervisory
-- roles that already convert (admin, ops, agent_lead) so existing conversion
-- flows keep working. `agent` is deliberately not granted. ON CONFLICT DO
-- NOTHING and no DELETE, so a database migrated without a reseed stays correct
-- and nothing is ever revoked here.
--
-- The insert takes ROW EXCLUSIVE on role_permissions and reads roles: fail fast
-- behind a long-running lock instead of queueing (prisma/migrations/README.md "Locks").
SET LOCAL lock_timeout = '5s';

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", g."permission"
FROM "roles" r
JOIN (VALUES
    ('admin', 'payments.mark_paid'),
    ('ops', 'payments.mark_paid'),
    ('agent_lead', 'payments.mark_paid')
  ) AS g("code", "permission") ON g."code" = r."code"
ON CONFLICT DO NOTHING;
