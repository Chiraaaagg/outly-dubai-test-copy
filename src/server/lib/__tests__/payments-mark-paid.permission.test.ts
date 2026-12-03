import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PERMISSIONS, ROLE_CODES, ROLE_PERMISSIONS, type RoleCode } from "../permissions";

/**
 * Audit L3 — `payments.mark_paid` is the segregation-of-duties control on
 * inquiry conversion. It must exist, be held only by the supervisory roles
 * that convert, and never by a plain agent, and the grant migration must say
 * the same so a database migrated without a reseed matches the code.
 */

const EXPECTED_HOLDERS: RoleCode[] = ["admin", "ops", "agent_lead"];
const MIGRATION = path.join(process.cwd(), "prisma/migrations/20261203100000_l3_payments_mark_paid/migration.sql");

describe("payments.mark_paid (L3)", () => {
  it("is a known permission", () => {
    expect(PERMISSIONS as readonly string[]).toContain("payments.mark_paid");
  });

  it("is held by exactly the supervisory roles that convert, never a plain agent", () => {
    const holders = ROLE_CODES.filter((r) => (ROLE_PERMISSIONS[r] as string[]).includes("payments.mark_paid"));
    expect(holders.sort()).toEqual([...EXPECTED_HOLDERS].sort());
    expect(holders).not.toContain("agent");
  });

  it("is a strict subset of the roles that can convert (every holder also has inquiries.convert)", () => {
    for (const r of EXPECTED_HOLDERS) {
      expect(ROLE_PERMISSIONS[r]).toContain("inquiries.convert");
    }
    // The gap that makes the control bite: agent converts but cannot mark paid.
    expect(ROLE_PERMISSIONS.agent).toContain("inquiries.convert");
    expect(ROLE_PERMISSIONS.agent).not.toContain("payments.mark_paid");
  });

  it("the migration grants exactly the matrix rows and never deletes a grant", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const grants = [...sql.matchAll(/\('([a-z_]+)', 'payments\.mark_paid'\)/g)].map((m) => m[1]).sort();
    expect(grants).toEqual([...EXPECTED_HOLDERS].sort());
    expect(sql).not.toMatch(/DELETE\s+FROM\s+"?role_permissions/i);
  });
});
