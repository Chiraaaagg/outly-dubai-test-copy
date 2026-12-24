import { describe, expect, it } from "vitest";
import { patchRemovesOrDemotesAdmin, updateTouchesPrivilege } from "../auth.service";

/**
 * Audit L1 — the pure decision helpers behind the fresh-TOTP requirement and
 * the last-admin guard on admin user mutations. The DB-backed parts
 * (requireFreshTotp, assertNotLastActiveAdmin) need the database and are
 * exercised in the db suite / CI.
 */

describe("updateTouchesPrivilege (L1 fresh-TOTP trigger)", () => {
  it("is true for a role change or a status change", () => {
    expect(updateTouchesPrivilege({ roles: ["agent"] })).toBe(true);
    expect(updateTouchesPrivilege({ status: "suspended" })).toBe(true);
    expect(updateTouchesPrivilege({ status: "active" })).toBe(true);
  });

  it("is false for a pure profile edit", () => {
    expect(updateTouchesPrivilege({})).toBe(false);
    expect(updateTouchesPrivilege({ fullName: "New Name", title: "Specialist" } as { roles?: string[]; status?: string })).toBe(false);
  });
});

describe("patchRemovesOrDemotesAdmin (L1 last-admin guard trigger)", () => {
  const admin = { roles: ["admin", "ops"], status: "active" };

  it("flags dropping the admin role from an active admin", () => {
    expect(patchRemovesOrDemotesAdmin(admin, { roles: ["ops"] })).toBe(true);
  });

  it("flags suspending an active admin", () => {
    expect(patchRemovesOrDemotesAdmin(admin, { status: "suspended" })).toBe(true);
  });

  it("does not flag keeping the admin role or a non-privilege edit", () => {
    expect(patchRemovesOrDemotesAdmin(admin, { roles: ["admin", "finance"] })).toBe(false);
    expect(patchRemovesOrDemotesAdmin(admin, { fullName: "X" } as { roles?: string[]; status?: string })).toBe(false);
  });

  it("does not flag changes to a user who is not an active admin", () => {
    expect(patchRemovesOrDemotesAdmin({ roles: ["agent"], status: "active" }, { roles: ["readonly"] })).toBe(false);
    expect(patchRemovesOrDemotesAdmin({ roles: ["admin"], status: "suspended" }, { status: "suspended" })).toBe(false);
  });
});
