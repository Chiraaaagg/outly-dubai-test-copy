import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_CODES, ROLE_PERMISSIONS, staffActorType, type RoleCode } from "../permissions";

/**
 * The staff Desk permissions and roles (doc 31 §2.11). The grant rows of the
 * migration must say exactly what the code says, so a database migrated without
 * a reseed matches.
 */

const HOLDERS: Record<string, RoleCode[]> = {
  "desk.use": ["admin", "desk_agent", "desk_approver"],
  "desk.commit": ["admin", "desk_agent", "desk_approver"],
  "desk.approve": ["admin", "desk_approver"],
  "desk.costs.view": ["admin", "desk_approver"],
  "desk.tickets.own": ["admin", "desk_agent", "desk_approver"],
};
const SQL = readFileSync(path.join(process.cwd(), "prisma/migrations/20261223100000_staff_desk/migration.sql"), "utf8");

describe("staff Desk permissions", () => {
  it.each(Object.keys(HOLDERS))("%s is held by exactly its roles", (permission) => {
    const holders = ROLE_CODES.filter((r) => (ROLE_PERMISSIONS[r] as string[]).includes(permission));
    expect(holders.sort()).toEqual([...HOLDERS[permission]].sort());
  });

  it("admin keeps every permission, so an administrator keeps full rights", () => {
    expect([...ROLE_PERMISSIONS.admin].sort()).toEqual([...PERMISSIONS].sort());
  });

  it("the Desk roles hold Desk permissions only", () => {
    for (const role of ["desk_agent", "desk_approver"] as const) expect(ROLE_PERMISSIONS[role].filter((p) => !p.startsWith("desk."))).toEqual([]);
  });

  it("the migration grants the same rows, creates both roles and deletes no grant", () => {
    const grants = [...SQL.matchAll(/\('([a-z_]+)', '(desk\.[a-z.]+)'\)/g)].map((m) => `${m[1]}:${m[2]}`).sort();
    expect(grants).toEqual(Object.entries(HOLDERS).flatMap(([p, roles]) => roles.map((r) => `${r}:${p}`)).sort());
    expect(SQL).toContain("('desk_agent', 'Desk agent'), ('desk_approver', 'Desk manager')");
    expect(SQL).not.toMatch(/DELETE\s+FROM/i);
  });
});

describe("staffActorType", () => {
  it("an agent who also sells on the Desk stays an agent", () => {
    expect(staffActorType(["agent"])).toBe("agent");
    expect(staffActorType(["agent", "desk_agent"])).toBe("agent");
    expect(staffActorType(["agent_lead", "desk_agent"])).toBe("agent");
  });

  it("any other role makes an admin actor", () => {
    expect(staffActorType(["agent", "desk_approver"])).toBe("admin");
    expect(staffActorType(["agent", "ops"])).toBe("admin");
    expect(staffActorType(["admin"])).toBe("admin");
  });
});
