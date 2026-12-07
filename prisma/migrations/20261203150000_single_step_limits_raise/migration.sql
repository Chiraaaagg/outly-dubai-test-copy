-- One person with a fresh authenticator code may also raise a supplier's
-- booking limits in production (owner decision, 3 December 2026), on the same
-- terms as the one-person path of migration 20261127140000: a full-rights
-- administrator, an applied approval row with approval_mode
-- 'single_step_up', no second approver, and the owner alert email queued in
-- the same transaction (approval.service.ts, owner-alert.ts).
--
-- Forward-only. Both checks are widened by one operation,
-- 'supplier.limits.raise'. supplier.resume and booking.privileged_resolution
-- keep two people. Every existing row passes the new checks, and the previous
-- build never writes a single-step limits row, so it runs on this schema
-- unchanged.
--
--   pa_production_dual_check  an applied production row has a second approver,
--                             OR its mode is single_step_up and its operation
--                             is one of exactly four: instant.activate,
--                             instant.activate.bulk,
--                             supplier.capability.enable,
--                             supplier.limits.raise.
--   pa_single_step_check      a single_step_up row is one of those four
--                             operations and never names a second approver.
--
-- Constraint swaps follow prisma/migrations/README.md "Locks": a lock
-- timeout, then each new check added NOT VALID and validated separately.
-- Rollback: redeploy the previous build (it writes no single-step limits
-- rows); the widened checks can stay.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "privileged_approvals" DROP CONSTRAINT "pa_production_dual_check";
ALTER TABLE "privileged_approvals" ADD CONSTRAINT "pa_production_dual_check"
  CHECK (
    "environment" <> 'production'
    OR "status" <> 'applied'
    OR "approved_by" IS NOT NULL
    OR ("approval_mode" = 'single_step_up' AND "operation" IN ('instant.activate', 'instant.activate.bulk', 'supplier.capability.enable', 'supplier.limits.raise'))
  ) NOT VALID;
ALTER TABLE "privileged_approvals" VALIDATE CONSTRAINT "pa_production_dual_check";

ALTER TABLE "privileged_approvals" DROP CONSTRAINT "pa_single_step_check";
ALTER TABLE "privileged_approvals" ADD CONSTRAINT "pa_single_step_check"
  CHECK (
    "approval_mode" <> 'single_step_up'
    OR ("operation" IN ('instant.activate', 'instant.activate.bulk', 'supplier.capability.enable', 'supplier.limits.raise') AND "approved_by" IS NULL)
  ) NOT VALID;
ALTER TABLE "privileged_approvals" VALIDATE CONSTRAINT "pa_single_step_check";
