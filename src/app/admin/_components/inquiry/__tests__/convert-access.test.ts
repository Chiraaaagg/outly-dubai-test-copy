import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ROLE_PERMISSIONS, type Permission, type RoleCode } from "@/server/lib/permissions";
import { CONVERT_NEEDS_LEAD_TEXT, convertAccess, ConvertNeedsLeadNote, showsNeedsLeadNote } from "../convert-access";

/**
 * Audit L3 in the console: the inquiry page offers "Convert to order" only to
 * someone the service will let convert (inquiries.convert + payments.mark_paid
 * + the update rule). A plain agent on their own inquiry sees a plain-text note
 * instead of a form that would fail with 403. Checked against the real role
 * matrix so a change to the grants shows up here too.
 */

const hasFor = (role: RoleCode) => {
  const perms = new Set<string>(ROLE_PERMISSIONS[role]);
  return (p: Permission) => perms.has(p);
};

describe("convertAccess", () => {
  it("a plain agent on their own inquiry needs a lead, and sees the note instead of the form", () => {
    const access = convertAccess(hasFor("agent"), true);
    expect(access).toBe("needs_lead");
    expect(showsNeedsLeadNote(access, "quoted")).toBe(true);
    expect(showsNeedsLeadNote(access, "payment_pending")).toBe(true);
  });

  it("an agent lead, ops and an admin may convert, on any inquiry, and get the form", () => {
    for (const role of ["agent_lead", "ops", "admin"] as const) {
      for (const mine of [true, false]) {
        const access = convertAccess(hasFor(role), mine);
        expect(access, `${role} mine=${mine}`).toBe("allowed");
        expect(showsNeedsLeadNote(access, "quoted")).toBe(false);
      }
    }
  });

  it("a plain agent on someone else's inquiry keeps the existing owner message", () => {
    expect(convertAccess(hasFor("agent"), false)).toBe("not_owner");
  });

  it("a role without inquiries.convert has no permission", () => {
    expect(convertAccess(hasFor("finance"), false)).toBe("no_permission");
    expect(convertAccess(hasFor("readonly"), false)).toBe("no_permission");
  });

  it("a won inquiry shows its order, not the note", () => {
    expect(showsNeedsLeadNote("needs_lead", "won")).toBe(false);
  });

  it("the agent's console decision matches the service gate: never 'allowed' without payments.mark_paid", () => {
    const withoutMarkPaid = (p: Permission) => p !== "payments.mark_paid";
    expect(convertAccess(withoutMarkPaid, true)).not.toBe("allowed");
    expect(convertAccess(withoutMarkPaid, false)).not.toBe("allowed");
  });
});

describe("ConvertNeedsLeadNote", () => {
  it("renders the note as visible text, not a tooltip", () => {
    const html = renderToStaticMarkup(createElement(ConvertNeedsLeadNote));
    expect(html).toMatch(/^<p[^>]*>/);
    expect(html).toContain("Converting to a paid order needs an agent lead, ops or an admin.");
    expect(html).toContain(CONVERT_NEEDS_LEAD_TEXT);
    expect(html).not.toMatch(/title=|aria-hidden/);
  });
});
