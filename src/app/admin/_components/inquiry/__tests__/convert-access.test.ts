import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ROLE_PERMISSIONS, type Permission, type RoleCode } from "@/server/lib/permissions";
import type { InquiryStatus } from "@/lib/types";
import { TRANSITIONS } from "@/server/domain/inquiry-state";
import {
  CONVERT_NEEDS_LEAD_TEXT,
  CONVERT_NOT_OWNER_TEXT,
  convertAccess,
  ConvertNeedsLeadNote,
  ConvertNeedsLeadPanel,
  isConvertibleStatus,
  showsNeedsLeadNote,
  showsNeedsLeadPanel,
  statusBlocker,
} from "../convert-access";

/**
 * Audit L3 in the console: the inquiry page offers "Convert to order" only to
 * someone the service will let convert (inquiries.convert + payments.mark_paid
 * + the update rule). A plain agent on their own inquiry sees the readiness
 * checklist read-only (review MED-3), with a plain-text note on a status a lead
 * could convert now, instead of a form that would fail with 403. Checked
 * against the real role matrix so a change to the grants shows up here too.
 */

const ALL_STATUSES = Object.keys(TRANSITIONS) as InquiryStatus[];
const CONVERTIBLE: InquiryStatus[] = ["quoted", "negotiating", "payment_pending"];

const hasFor = (role: RoleCode) => {
  const perms = new Set<string>(ROLE_PERMISSIONS[role]);
  return (p: Permission) => perms.has(p);
};

describe("convertAccess", () => {
  it("a plain agent on their own inquiry needs a lead, and sees the read-only panel with the note instead of the form", () => {
    const access = convertAccess(hasFor("agent"), true);
    expect(access).toBe("needs_lead");
    for (const status of CONVERTIBLE) {
      expect(showsNeedsLeadPanel(access, status), status).toBe(true);
      expect(showsNeedsLeadNote(access, status), status).toBe(true);
    }
  });

  it("the note shows only on statuses the service can convert; other open and closed statuses keep the read-only checklist without it", () => {
    for (const status of ["new", "assigned", "contacted", "lost", "spam"] as const) {
      expect(showsNeedsLeadNote("needs_lead", status), status).toBe(false);
      expect(showsNeedsLeadPanel("needs_lead", status), status).toBe(true);
    }
  });

  it("an agent lead, ops and an admin may convert, on any inquiry, and get the form", () => {
    for (const role of ["agent_lead", "ops", "admin"] as const) {
      for (const mine of [true, false]) {
        const access = convertAccess(hasFor(role), mine);
        expect(access, `${role} mine=${mine}`).toBe("allowed");
        expect(showsNeedsLeadNote(access, "quoted")).toBe(false);
        expect(showsNeedsLeadPanel(access, "quoted")).toBe(false);
      }
    }
  });

  it("a plain agent on someone else's inquiry gets the owner blocker, worded to the new rule", () => {
    expect(convertAccess(hasFor("agent"), false)).toBe("not_owner");
    expect(showsNeedsLeadPanel("not_owner", "quoted")).toBe(false);
    expect(CONVERT_NOT_OWNER_TEXT).toBe("Only an agent lead, ops or an admin can convert, and only the assigned agent or a lead can update this inquiry");
  });

  it("a role without inquiries.convert has no permission", () => {
    expect(convertAccess(hasFor("finance"), false)).toBe("no_permission");
    expect(convertAccess(hasFor("readonly"), false)).toBe("no_permission");
  });

  it("a won inquiry shows its order, not the note or the panel", () => {
    expect(showsNeedsLeadNote("needs_lead", "won")).toBe(false);
    expect(showsNeedsLeadPanel("needs_lead", "won")).toBe(false);
  });

  it("convertible statuses are exactly the ones the state machine lets move to won", () => {
    expect(ALL_STATUSES.filter(isConvertibleStatus).sort()).toEqual([...CONVERTIBLE].sort());
    for (const status of ALL_STATUSES) expect(statusBlocker(status) === null, status).toBe(isConvertibleStatus(status));
    expect(statusBlocker("contacted")).toBe("Only a quoted, negotiating or payment-pending inquiry can be converted (this one is contacted)");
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

describe("ConvertNeedsLeadPanel", () => {
  const render = (status: InquiryStatus, blockers: string[]) => renderToStaticMarkup(createElement(ConvertNeedsLeadPanel, { status, blockers }));
  const items = (html: string) => [...html.matchAll(/<li[^>]*>· ([^<]*)<\/li>/g)].map((m) => m[1]);

  it("on a convertible inquiry shows the note and every readiness blocker, with no button or form", () => {
    const blockers = ["Needs a service date: Desert safari", "Confirm the price on: Desert safari"];
    const html = render("quoted", blockers);
    expect(html).toContain(CONVERT_NEEDS_LEAD_TEXT);
    expect(html).toContain("Before a lead can convert it:");
    expect(items(html)).toEqual(blockers);
    expect(html).not.toMatch(/<button|<form|<input|disabled/);
  });

  it("on a status that cannot be converted yet shows the status blocker first and no note", () => {
    const html = render("contacted", ["Needs a service date: Desert safari"]);
    expect(html).not.toContain(CONVERT_NEEDS_LEAD_TEXT);
    expect(html).toContain("Not ready to convert yet:");
    expect(items(html)).toEqual([statusBlocker("contacted"), "Needs a service date: Desert safari"]);
  });

  it("says it is ready for a lead when nothing blocks it", () => {
    const html = render("payment_pending", []);
    expect(html).toContain(CONVERT_NEEDS_LEAD_TEXT);
    expect(html).toContain("It is ready for a lead to convert.");
    expect(items(html)).toEqual([]);
  });
});
