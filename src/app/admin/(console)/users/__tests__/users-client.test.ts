import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Staff account forms (final review LOW-1, LOW-2). The Create and Reset forms
 * submit through onSubmit, not a function `action`, so React 19 does not reset
 * them after a result and a wrong authenticator code keeps what the admin
 * typed. The code field is linked to its hint and error, and a banner error
 * really about the code (TOTP_REQUIRED, or UNAUTHORIZED for a wrong or reused
 * code) marks it invalid. A duplicate email (CONFLICT) or an expired session
 * (UNAUTHORIZED "Sign in required") does not. Static render only; the server
 * actions are replaced and never called.
 */

vi.mock("@/app/admin/_actions/users", () => ({
  createUserAction: async () => null,
  updateUserAction: async () => null,
  resetCredentialsAction: async () => null,
}));

const { CreateUserForm, EditUserForm, isTotpError, reasonNotRoutable, ResetCredentialsForm, TOTP_CODE_REFUSALS, TotpField } = await import("../users-client");

const failed = (code: string, fields?: Record<string, string>, message = "x") => ({ ok: false as const, code, message, fields });

/** The exact messages the service sends (auth.service.ts requireFreshTotp, Errors). */
const MISMATCH = "That authenticator code didn't match. Codes change every 30 seconds.";
const REPLAYED = "That code was already used. Wait for the next one.";

/** The opening tag of the element with this id. */
const tagWithId = (html: string, id: string) => html.match(new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`))?.[0] ?? "";

describe("isTotpError", () => {
  it("treats a missing, rejected or replayed code as a code error", () => {
    expect(isTotpError(failed("TOTP_REQUIRED", undefined, "Enter your authenticator code"))).toBe(true);
    expect(isTotpError(failed("UNAUTHORIZED", undefined, MISMATCH))).toBe(true);
    expect(isTotpError(failed("UNAUTHORIZED", undefined, REPLAYED))).toBe(true);
    expect(isTotpError(failed("VALIDATION_FAILED", { totpCode: "Too long" }))).toBe(true);
  });

  it("an expired admin session is not a code error", () => {
    // Errors.unauthorized() default, from requireCookies when the session has gone.
    expect(isTotpError(failed("UNAUTHORIZED", undefined, "Sign in required"))).toBe(false);
    expect(isTotpError(failed("UNAUTHORIZED"))).toBe(false);
  });

  it("a conflict after the code was accepted is not a code error", () => {
    // createUser: the code is checked (and spent) before the duplicate-email check.
    expect(isTotpError(failed("CONFLICT", undefined, "An account with that email already exists"))).toBe(false);
    // updateUser: a concurrent admin change lost the serialization race.
    expect(isTotpError(failed("CONFLICT", undefined, "Another administrator change was in progress, so this one was not saved."))).toBe(false);
  });

  it("leaves other errors and successes alone", () => {
    expect(isTotpError(null)).toBe(false);
    expect(isTotpError({ ok: true })).toBe(false);
    expect(isTotpError(failed("VALIDATION_FAILED", { email: "Enter an email" }))).toBe(false);
    expect(isTotpError(failed("FORBIDDEN"))).toBe(false);
    expect(isTotpError(failed("TOTP_ENROLMENT_REQUIRED"))).toBe(false);
    expect(isTotpError(failed("error"))).toBe(false);
  });

  it("the code refusals are the service's exact messages, so a reworded message cannot silently stop matching", () => {
    expect([...TOTP_CODE_REFUSALS].sort()).toEqual([MISMATCH, REPLAYED].sort());
    const service = readFileSync(join(process.cwd(), "src/server/services/auth.service.ts"), "utf8");
    const body = service.slice(service.indexOf("export async function requireFreshTotp"), service.indexOf("async function assertNotLastActiveAdmin"));
    expect(body.length).toBeGreaterThan(100);
    for (const message of TOTP_CODE_REFUSALS) expect(body, message).toContain(`Errors.unauthorized(${JSON.stringify(message)})`);
  });
});

describe("TotpField", () => {
  it("links the hint to the input and is not invalid by default", () => {
    const html = renderToStaticMarkup(createElement(TotpField, { id: "t", hint: "6 digits" }));
    const input = tagWithId(html, "t");
    expect(input).toContain('aria-describedby="t-hint"');
    expect(input).toContain('aria-invalid="false"');
    expect(html).toMatch(/<p id="t-hint"[^>]*>6 digits<\/p>/);
  });

  it("after a banner error about the code, is invalid and described by the hint and the banner", () => {
    const input = tagWithId(renderToStaticMarkup(createElement(TotpField, { id: "t", invalid: true, describedBy: "t-banner" })), "t");
    expect(input).toContain('aria-invalid="true"');
    expect(input).toContain('aria-describedby="t-hint t-banner"');
  });

  it("does not point at the banner when the last result was not about the code", () => {
    const input = tagWithId(renderToStaticMarkup(createElement(TotpField, { id: "t", invalid: false, describedBy: "t-banner" })), "t");
    expect(input).toContain('aria-describedby="t-hint"');
    expect(input).toContain('aria-invalid="false"');
  });

  it("with a field error, is invalid and described by the error shown in place of the hint", () => {
    const html = renderToStaticMarkup(createElement(TotpField, { id: "t", error: "Enter 6 digits" }));
    const input = tagWithId(html, "t");
    expect(input).toContain('aria-invalid="true"');
    expect(input).toContain('aria-describedby="t-error"');
    expect(html).toMatch(/<p id="t-error"[^>]*role="alert"[^>]*>Enter 6 digits<\/p>/);
    expect(html).not.toContain('id="t-hint"');
  });
});

describe("Create and Reset forms keep what was typed after a failed save", () => {
  const user = {
    id: "00000000-0000-7000-8000-000000000001",
    email: "agent@example.test",
    fullName: "Test Agent",
    status: "active" as const,
    totpEnabled: true,
    whatsappDisplayName: null,
    photoUrl: null,
    lastLoginAt: null,
    roles: ["agent"],
    routable: true,
    availability: null,
  };

  it("the create form posts through onSubmit with method post, not a resetting function action", () => {
    const html = renderToStaticMarkup(createElement(CreateUserForm, { roleOptions: [{ code: "agent", label: "Agent" }], onDone: () => {} }));
    const form = html.match(/<form[^>]*>/)?.[0] ?? "";
    expect(form).toContain('method="post"');
    expect(form).not.toContain("action=");
    expect(tagWithId(html, "c-totp")).toContain('aria-describedby="c-totp-hint"');
  });

  it("the reset form posts through onSubmit with method post, and keeps the two-factor box uncontrolled", () => {
    const html = renderToStaticMarkup(createElement(ResetCredentialsForm, { user }));
    const form = html.match(/<form[^>]*>/)?.[0] ?? "";
    expect(form).toContain('method="post"');
    expect(form).not.toContain("action=");
    // React's server renderer writes `name` after other input attributes, so match the tag in any order.
    const resetBox = html.match(/<input[^>]*\bname="resetTotp"[^>]*>/)?.[0] ?? "";
    expect(resetBox).toContain('type="checkbox"');
    expect(resetBox).not.toContain("checked");
    expect(tagWithId(html, "r-totp")).toContain('aria-describedby="r-totp-hint"');
  });
});

describe("Desk staff", () => {
  const deskAgent = {
    id: "00000000-0000-7000-8000-000000000002",
    email: "desk@example.test",
    fullName: "Test Desk",
    status: "active" as const,
    totpEnabled: true,
    whatsappDisplayName: null,
    photoUrl: null,
    lastLoginAt: null,
    roles: ["desk_agent"],
    routable: false,
    availability: null,
  };
  const roleOptions = [
    { code: "agent", label: "Agent" },
    { code: "desk_agent", label: "Desk agent" },
    { code: "desk_approver", label: "Desk manager" },
  ];
  const edit = (roles: string[]) => renderToStaticMarkup(createElement(EditUserForm, { user: { ...deskAgent, roles }, roleOptions, onDone: () => {} }));

  it("both forms say that the tick in Settings comes after the role", () => {
    const create = renderToStaticMarkup(createElement(CreateUserForm, { roleOptions, onDone: () => {} }));
    for (const html of [create, edit(["desk_agent"])]) expect(html).toContain("then tick their name in Settings under Who can take payments");
  });

  it("with no role left, the edit form says how to remove someone", () => {
    expect(edit([])).toContain("To remove someone, keep a role and set Account status to Suspended.");
    expect(edit(["desk_agent"])).not.toContain("To remove someone");
  });

  it("a Desk-only account is not reported as a routing fault, but a missing two-factor still is", () => {
    expect(reasonNotRoutable(deskAgent)).toContain("Has a Desk role but no role that receives website inquiries");
    expect(reasonNotRoutable({ ...deskAgent, totpEnabled: false })).toContain("Two-factor enrolment is not finished");
    expect(reasonNotRoutable({ ...deskAgent, roles: ["finance"] })).toContain("No role that receives inquiries");
  });
});
