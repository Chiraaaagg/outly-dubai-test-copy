import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Staff account forms (final review LOW-1, LOW-2). The Create and Reset forms
 * submit through onSubmit, not a function `action`, so React 19 does not reset
 * them after a result and a wrong authenticator code keeps what the admin
 * typed. The code field is linked to its hint and error, and a banner error
 * about the code (TOTP_REQUIRED, UNAUTHORIZED, CONFLICT) marks it invalid.
 * Static render only; the server actions are replaced and never called.
 */

vi.mock("@/app/admin/_actions/users", () => ({
  createUserAction: async () => null,
  updateUserAction: async () => null,
  resetCredentialsAction: async () => null,
}));

const { CreateUserForm, isTotpError, ResetCredentialsForm, TotpField } = await import("../users-client");

const failed = (code: string, fields?: Record<string, string>) => ({ ok: false as const, code, message: "x", fields });

/** The opening tag of the element with this id. */
const tagWithId = (html: string, id: string) => html.match(new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`))?.[0] ?? "";

describe("isTotpError", () => {
  it("treats a missing, rejected, replayed or spent code as a code error", () => {
    expect(isTotpError(failed("TOTP_REQUIRED"))).toBe(true);
    expect(isTotpError(failed("UNAUTHORIZED"))).toBe(true);
    expect(isTotpError(failed("CONFLICT"))).toBe(true);
    expect(isTotpError(failed("VALIDATION_FAILED", { totpCode: "Too long" }))).toBe(true);
  });

  it("leaves other errors and successes alone", () => {
    expect(isTotpError(null)).toBe(false);
    expect(isTotpError({ ok: true })).toBe(false);
    expect(isTotpError(failed("VALIDATION_FAILED", { email: "Enter an email" }))).toBe(false);
    expect(isTotpError(failed("FORBIDDEN"))).toBe(false);
    expect(isTotpError(failed("error"))).toBe(false);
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
    expect(html).toMatch(/<input type="checkbox" name="resetTotp"/);
    expect(tagWithId(html, "r-totp")).toContain('aria-describedby="r-totp-hint"');
  });
});
