import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Actor } from "../../lib/actor";
import { PERMISSIONS, ROLE_PERMISSIONS } from "../../lib/permissions";
import { renderTemplate, type TemplateContext } from "../../notifications/templates";
import { hasFullRights, MAX_ITEMS_PER_HOUR, MAX_ITEMS_PER_RUN, OPERATION_PERMISSION, SINGLE_STEP_OPERATIONS } from "../approval.service";
import { bulkApprovalPayload, bulkItemsHash, freeCancellationPrecheck, freeCancellationText, freezeItems, type FreeCancellationLink } from "../bulk-listing.service";
import { alertFacts, ownerAlertContext, ownerAlertProblem, ownerAlertRecipient, OWNER_ALERT_LATE_MS } from "../owner-alert";
import { policyTextAgrees } from "../readiness.service";

/**
 * Doc 30 N2, pure parts: the one-person path's scope (exactly four
 * operations, in code and in the migrations), "full rights", the owner alert's
 * recipient, content and failure detection, and the bulk run's frozen list
 * and cancellation text. The database half is n2-approvals.db.test.ts and
 * n2-proofs-bulk.db.test.ts.
 */

const admin = (perms: readonly string[] = ROLE_PERMISSIONS.admin): Actor => ({
  type: "admin",
  id: "01a2b3c4-0000-7000-8000-000000000001",
  displayName: "Fixture admin",
  roles: ["admin"],
  permissions: new Set(perms),
});

describe("one-person approval scope (D15, D16, D25; RR-02)", () => {
  it("names exactly four operations: the three instant-activation ones and the supplier limit raise (owner decision, 3 Dec 2026)", () => {
    expect([...SINGLE_STEP_OPERATIONS].sort()).toEqual(["instant.activate", "instant.activate.bulk", "supplier.capability.enable", "supplier.limits.raise"]);
    for (const op of SINGLE_STEP_OPERATIONS.filter((o) => o !== "supplier.limits.raise")) expect(OPERATION_PERMISSION[op]).toBe("products.activate_instant");
    expect(OPERATION_PERMISSION["supplier.limits.raise"]).toBe("suppliers.limits.raise");
    expect(OPERATION_PERMISSION["supplier.resume"]).toBe("suppliers.resume");
    expect(SINGLE_STEP_OPERATIONS).not.toContain("supplier.resume");
    expect(SINGLE_STEP_OPERATIONS).not.toContain("booking.privileged_resolution");
    expect([MAX_ITEMS_PER_RUN, MAX_ITEMS_PER_HOUR]).toEqual([50, 100]);
  });

  it("the limits migration widens both checks by the limit raise only", () => {
    const sql = readFileSync(path.join(process.cwd(), "prisma/migrations/20261203150000_single_step_limits_raise/migration.sql"), "utf8");
    const four = "('instant.activate', 'instant.activate.bulk', 'supplier.capability.enable', 'supplier.limits.raise')";
    const dual = sql.slice(sql.indexOf('ADD CONSTRAINT "pa_production_dual_check"'));
    const dualCheck = dual.slice(0, dual.indexOf("NOT VALID"));
    expect(dualCheck).toContain(`"approval_mode" = 'single_step_up' AND "operation" IN ${four}`);
    expect(dualCheck).toContain(`"approved_by" IS NOT NULL`);
    const single = sql.slice(sql.indexOf('ADD CONSTRAINT "pa_single_step_check"'));
    const singleCheck = single.slice(0, single.indexOf("NOT VALID"));
    expect(singleCheck).toContain(four);
    expect(singleCheck).toContain(`"approved_by" IS NULL`);
    for (const other of ["supplier.resume", "booking.privileged_resolution"]) {
      expect(dualCheck).not.toContain(other);
      expect(singleCheck).not.toContain(other);
    }
    expect(sql).toMatch(/VALIDATE CONSTRAINT "pa_production_dual_check"/);
    expect(sql).toMatch(/VALIDATE CONSTRAINT "pa_single_step_check"/);
    expect(sql).not.toMatch(/pa_operation_check|pa_distinct_approver_check/);
  });

  it("migration M4's checks name the same three operations and widen the operation check with the bulk one", () => {
    const sql = readFileSync(path.join(process.cwd(), "prisma/migrations/20261127140000_n2_single_step_approvals/migration.sql"), "utf8");
    const three = "('instant.activate', 'instant.activate.bulk', 'supplier.capability.enable')";
    const dual = sql.slice(sql.indexOf('ADD CONSTRAINT "pa_production_dual_check"'));
    expect(dual.slice(0, dual.indexOf("NOT VALID"))).toContain(`"approval_mode" = 'single_step_up' AND "operation" IN ${three}`);
    const single = sql.slice(sql.indexOf('ADD CONSTRAINT "pa_single_step_check"'));
    expect(single.slice(0, single.indexOf("NOT VALID"))).toContain(three);
    for (const other of ["supplier.resume", "supplier.limits.raise", "booking.privileged_resolution"]) {
      expect(dual.slice(0, dual.indexOf("NOT VALID"))).not.toContain(other);
    }
    expect(sql).toMatch(/pa_operation_check"\s+CHECK \("operation" IN \([^)]*'instant\.activate\.bulk'/);
    // Unchanged: the distinct-approver check is not touched.
    expect(sql).not.toMatch(/DROP CONSTRAINT "pa_distinct_approver_check"/);
  });

  it("full rights: a staff administrator holding every permission; one missing, an agent or the system actor is not", () => {
    expect(hasFullRights(admin())).toBe(true);
    expect(hasFullRights(admin(PERMISSIONS.filter((p) => p !== "tickets.resend")))).toBe(false);
    expect(hasFullRights({ ...admin(), type: "agent" })).toBe(false);
    expect(hasFullRights({ ...admin(), id: undefined })).toBe(false);
    expect(hasFullRights({ type: "system", roles: ["system"], permissions: new Set(["*"]) })).toBe(false);
    expect(hasFullRights(admin(ROLE_PERMISSIONS.ops))).toBe(false);
  });
});

describe("owner alert (owner-alert.ts)", () => {
  const owner = ["zz-owner", "example.test"].join("@");

  it("recipient: an email address from the environment, or null (one-person path off)", () => {
    expect(ownerAlertRecipient(owner)).toBe(owner);
    expect(ownerAlertRecipient(` ${owner} `)).toBe(owner);
    expect(ownerAlertRecipient(undefined)).toBeNull();
    expect(ownerAlertRecipient("")).toBeNull();
    expect(ownerAlertRecipient("not an address")).toBeNull();
    expect(ownerAlertRecipient(`${owner},second`)).toBeNull();
  });

  it("facts: whitelisted short codes only; never a reference, reason or free text", () => {
    const facts = alertFacts({ kind: "class_proof", classKey: "live.fixed_slot_single.self.internal.per_person", reference: "booking 12345 note", note: "secret-looking text", itemCount: 7, enabled: true, productId: "not-a-uuid" });
    expect(facts).toEqual(["kind: class_proof", "classKey: live.fixed_slot_single.self.internal.per_person", "enabled: true", "itemCount: 7"]);
  });

  it("alert facts of a supplier limit raise: the limits before and after in AED, nothing else from the payload", () => {
    const facts = alertFacts({
      supplierCode: "traveldesk",
      environment: "production",
      accountId: "acct-secret-looking",
      change: { maxBookingNetMinor: 300_000, minFundsAfterMinor: 5_050 },
      before: { paused: false, scope: "new_sales", maxBookingNetMinor: 100_000, minFundsAfterMinor: 10_000, version: "2026-12-03T14:00:00.000Z" },
    });
    expect(facts).toEqual([
      "environment: production",
      "before.maxBookingNetAed: 1000.00",
      "before.minFundsAfterAed: 100.00",
      "maxBookingNetAed: 3000.00",
      "minFundsAfterAed: 50.50",
    ]);
    // Malformed limits are left out rather than shown.
    expect(alertFacts({ change: { maxBookingNetMinor: "3000", minFundsAfterMinor: -1 } })).toEqual([]);
  });

  it("context and email: ids, codes and a link; rendered as an email only", () => {
    const at = new Date("2026-11-27T10:00:00.000Z");
    const ctx = ownerAlertContext(
      { approvalId: "01a2b3c4-0000-7000-8000-0000000000aa", operation: "instant.activate.bulk", environment: "production", actor: admin(), itemCount: 12, payload: { kind: "bulk_listings", action: "arm", itemCount: 12 }, at },
      "https://outly.example.test/",
    );
    expect(ctx).toMatchObject({ operation: "instant.activate.bulk", itemCount: 12, actorName: "Fixture admin", adminUrl: "https://outly.example.test/admin/audit", appliedAt: at.toISOString() });
    const r = renderTemplate("OWNER_ACTION_ALERT", "email", ctx as unknown as TemplateContext);
    expect(r.subject).toMatch(/^\[OUTLY OWNER ALERT\] /);
    expect(r.text).toContain("Listings: 12");
    expect(r.text).toContain("action: arm");
    expect(r.text).toContain("01a2b3c4-0000-7000-8000-0000000000aa");
    expect(r.html).toContain("Open in admin");
  });

  it("a limit raise alert shows the limits and its own undo line, without a listing count", () => {
    const at = new Date("2026-12-03T15:00:00.000Z");
    const ctx = ownerAlertContext(
      {
        approvalId: "01a2b3c4-0000-7000-8000-0000000000bb",
        operation: "supplier.limits.raise",
        environment: "production",
        actor: admin(),
        itemCount: 1,
        payload: { environment: "production", accountId: "acct", change: { maxBookingNetMinor: 300_000, minFundsAfterMinor: 0 }, before: { maxBookingNetMinor: 100_000, minFundsAfterMinor: 0 } },
        at,
      },
      "https://outly.example.test",
    );
    const r = renderTemplate("OWNER_ACTION_ALERT", "email", ctx as unknown as TemplateContext);
    expect(r.subject).toBe("[OUTLY OWNER ALERT] Supplier booking limit raise approved");
    expect(r.text).toContain("maxBookingNetAed: 3000.00");
    expect(r.text).toContain("before.maxBookingNetAed: 1000.00");
    expect(r.text).toContain("lower the per-booking cap or raise the funds floor");
    expect(r.text).not.toContain("Listings:");
    expect(r.text).not.toContain("switch the class off");
    expect(r.text).not.toContain("acct");
  });

  it("failure detection: failed, attention, suppressed or late rows need ops; sent and fresh rows do not", () => {
    const created = new Date("2026-11-27T10:00:00.000Z");
    const base = { id: "n1", status: "queued", attempt: 1, providerError: null, failedAt: null, attentionRequiredAt: null, createdAt: created, payload: {} };
    const soon = new Date(created.getTime() + 60_000);
    const late = new Date(created.getTime() + OWNER_ALERT_LATE_MS);
    expect(ownerAlertProblem(base, soon)).toBeNull();
    expect(ownerAlertProblem({ ...base, status: "sent" }, late)).toBeNull();
    expect(ownerAlertProblem(base, late)).toEqual({ reason: "owner_alert_late", raisedAt: late });
    expect(ownerAlertProblem({ ...base, status: "failed", providerError: "definite:http_422", failedAt: soon }, soon)).toEqual({ reason: "owner_alert_failed", raisedAt: soon });
    expect(ownerAlertProblem({ ...base, status: "failed", providerError: "retryable:http_500", failedAt: soon }, soon)).toBeNull();
    expect(ownerAlertProblem({ ...base, status: "unknown", attentionRequiredAt: soon }, soon)).toEqual({ reason: "owner_alert_attention", raisedAt: soon });
    expect(ownerAlertProblem({ ...base, status: "suppressed" }, soon)).toEqual({ reason: "owner_alert_suppressed", raisedAt: created });
  });
});

describe("bulk runs: frozen list and cancellation text (§3.12, D6)", () => {
  const a = "01a2b3c4-0000-7000-8000-00000000000a";
  const b = "01a2b3c4-0000-7000-8000-00000000000b";

  it("the frozen list is unique and sorted, so its hash does not depend on order", () => {
    expect(freezeItems([b, a, b])).toEqual([a, b]);
    expect(bulkItemsHash([b, a])).toBe(bulkItemsHash([a, b]));
    expect(bulkItemsHash([a])).not.toBe(bulkItemsHash([a, b]));
    expect(bulkApprovalPayload("arm", "production", [b, a])).toEqual({ kind: "bulk_listings", action: "arm", environment: "production", items: [a, b], itemsHash: bulkItemsHash([a, b]), itemCount: 2 });
    expect(bulkApprovalPayload("arm", "production", [a])).not.toEqual(bulkApprovalPayload("free_cancellation", "production", [a]));
  });

  it("the confirmed cancellation text states exactly the supplier window, so readiness accepts it", () => {
    for (const hours of [24, 48, 72]) {
      for (const dateOnly of [false, true]) {
        const text = freeCancellationText(hours, dateOnly);
        expect(policyTextAgrees(text, hours), text).toBe(true);
        expect(policyTextAgrees(text, hours + 1)).toBe(false);
      }
    }
    expect(freeCancellationText(24, true)).toBe("Free cancellation up to 24 hours before 00:00 Dubai time on the day");
  });
});

describe("free cancellation pre-check (review N2-02, N2-04)", () => {
  const link = (over: Partial<FreeCancellationLink> = {}, row: Partial<NonNullable<FreeCancellationLink["row"]>> = {}): FreeCancellationLink => ({
    mappingId: "m1",
    row: { isActive: true, adapter: "traveldesk", bookingKind: "live_book", refBookingKind: "live_book", refReadable: true, ...row },
    issuesTicketsAtConfirm: "unknown",
    supplierFreeCancellationHours: 24,
    dateOnlySellable: false,
    ...over,
  });

  it("tickets are skipped by booking kind whatever their key's state, and a recorded yes is never overwritten", () => {
    expect(freeCancellationPrecheck([link({}, { bookingKind: "ticket_only" })])).toEqual({ skip: "ticket_never_refundable" });
    expect(freeCancellationPrecheck([link(), link({}, { refBookingKind: "ticket_only" })])).toEqual({ skip: "ticket_never_refundable" });
    expect(freeCancellationPrecheck([link({ issuesTicketsAtConfirm: "yes" })])).toEqual({ skip: "ticket_issued_recorded" });
  });

  it("links the run could not write fail before anything is disarmed", () => {
    expect(freeCancellationPrecheck([link({ row: null })])).toEqual({ fail: "link_inactive" });
    expect(freeCancellationPrecheck([link({}, { isActive: false })])).toEqual({ fail: "link_inactive" });
    expect(freeCancellationPrecheck([link({}, { refReadable: false })])).toEqual({ fail: "link_unreadable" });
    expect(freeCancellationPrecheck([link({ supplierFreeCancellationHours: null })])).toEqual({ fail: "supplier_policy_unknown" });
    expect(freeCancellationPrecheck([link({ dateOnlySellable: true }), link()])).toEqual({ fail: "mixed_date_only_options" });
  });

  it("otherwise the window is the longest supplier window", () => {
    expect(freeCancellationPrecheck([])).toEqual({ skip: "no_traveldesk_link" });
    expect(freeCancellationPrecheck([link({ supplierFreeCancellationHours: 0 })])).toEqual({ skip: "supplier_non_refundable" });
    expect(freeCancellationPrecheck([link(), link({ supplierFreeCancellationHours: 48 })])).toEqual({ window: 48, dateOnly: false });
    expect(freeCancellationPrecheck([link({ dateOnlySellable: true })])).toEqual({ window: 24, dateOnly: true });
  });
});
