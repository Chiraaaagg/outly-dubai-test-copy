import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Batch 2 B2-5 (frontend review 140, FR-39): the checkout, sign-in, recovery
 * and profile forms use the shared form kit (`ui/field.tsx`, `ui/phone-field.tsx`,
 * `ui/code-entry.tsx`) instead of local field markup. A markup swap only, so
 * the pins are on the source: the shared parts are imported, no local field
 * component is left, the ids and labels other code and e2e/*.spec.ts look for
 * are still there, and the handlers still call what they called.
 */
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

const CHECKOUT = "src/app/checkout/page.tsx";
const PHONE_LOGIN = "src/components/auth/phone-code-form.tsx";
const EMAIL_LOGIN = "src/components/auth/email-code-form.tsx";
const RECOVERY = "src/components/commerce/order-status/recovery-form.tsx";
const PROFILE = "src/app/account/profile/profile-form.tsx";

describe("checkout details use the shared Field and PhoneField", () => {
  const src = read(CHECKOUT);

  it("imports the kit and defines no local Field", () => {
    expect(src).toContain('import { Field } from "@/components/ui/field";');
    expect(src).toContain('import { PhoneField } from "@/components/ui/phone-field";');
    expect(src).not.toMatch(/^function Field\(/m);
    expect(src).not.toContain("<PhoneInput");
  });

  it("keeps the ids, labels and autocomplete the page and e2e rely on", () => {
    for (const s of ['label="Full name"', 'id="fullName"', 'autoComplete="name"', 'label="Email"', 'id="email"', 'autoComplete="email"']) {
      expect(src, s).toContain(s);
    }
    expect(src).toMatch(/<PhoneField\s+id="phone"\s+name="tel-national"/);
    expect(src).toContain('label="Mobile number"');
    expect(src).toContain("onBlur={() => blurField(\"phone\")}");
    expect(src).toContain('label="Hotel for pickup"');
  });
});

describe("sign-in forms", () => {
  it("phone sign-in: PhoneField and CodeEntry, same ids and requests", () => {
    const src = read(PHONE_LOGIN);
    expect(src).toContain("<PhoneField");
    expect(src).toContain('id="login-phone"');
    expect(src).toContain("<CodeEntry");
    expect(src).toContain('id="login-code"');
    expect(src).not.toMatch(/<input\b/);
    expect(src).toContain("requestOtp({ phone: parsed.national, countryCode: parsed.countryCode })");
    expect(src).toContain("verifyOtp({ challengeId: challenge.challengeId, code: value })");
  });

  it("email sign-in: the address is the shared Field; the code is CodeEntry, resend open while the input is locked", () => {
    const src = read(EMAIL_LOGIN);
    expect(src).toContain('import { Field } from "@/components/ui/field";');
    expect(src).toMatch(/<Field\s+ref=\{emailRef\}\s+id="login-email"/);
    expect(src).toContain('const CODE_ID = "login-email-code";');
    expect(src).toMatch(/<CodeEntry\s+id=\{CODE_ID\}\s+label="Enter the 6-digit code"/);
    expect(src).toContain("disabled={verifying || locked}");
    expect(src).toContain("resendDisabled={sending}");
    expect(src).not.toMatch(/<input\b/);
    expect(src).toContain("startEmailCode({ email: normalised, turnstileToken: token ?? undefined })");
    expect(src).toContain("verifyEmailCode({ email: sentTo, code: value })");
  });
});

describe("booking recovery", () => {
  const src = read(RECOVERY);

  it("reference and email are the shared Field, with the labels e2e/manage-booking.spec.ts finds", () => {
    expect(src).toContain('import { Field } from "@/components/ui/field";');
    expect(src).toMatch(/<Field\s+ref=\{refInput\}\s+id="ref"\s+label="Booking reference"/);
    expect(src).toMatch(/<Field\s+ref=\{emailInput\}\s+id="recovery-email"\s+label="Email you booked with"/);
    // Required, so the label has no "(optional)" and the exact-name lookups still match.
    expect(src.match(/<Field[\s\S]*?\/>/g)?.every((f) => /\brequired\b/.test(f))).toBe(true);
    expect(src).toContain('aria-describedby="contact-hint"');
  });

  it("the phone row and the code step keep what the e2e spec checks", () => {
    expect(src).toContain('aria-label="Country code"');
    expect(src).toContain("Phone number you booked with");
    expect(src).toContain('<p id="recovery-phone-error" role="alert"');
    // CodeEntry in button mode: the label "6-digit code", and a waiting resend that is a disabled button.
    expect(src).toContain('const CODE_ID = "recovery-code";');
    expect(src).toMatch(/<CodeEntry\s+id=\{CODE_ID\}\s+label=\{`\$\{CODE_LENGTH\}-digit code`\}/);
    expect(src).toContain('resendLabel={resendIn > 0 ? `Send a new code in ${resendIn}s` : "Send a new code"}');
    expect(src).toContain("resendDisabled={locked || resendIn > 0}");
    expect(src).not.toMatch(/\bresendIn=\{/);
  });
});

describe("profile", () => {
  const src = read(PROFILE);

  it("uses the shared Field and defines no local one", () => {
    expect(src).toContain('import { Field } from "@/components/ui/field";');
    expect(src).not.toMatch(/^function Field\(/m);
    for (const id of ["pf-name", "pf-email", "pf-hotel", "del-reason"]) expect(src, id).toContain(`id="${id}"`);
    expect(src).toContain("updateProfileAction(form)");
  });

  it("keeps the marketing-consent hint word for word (review S-5: the owner decides any new consent wording)", () => {
    expect(src).toContain(
      `hint: "Seasonal inventory and price drops on things you've saved. At most one message a week; one tap turns it off.",`,
    );
    expect(src).not.toContain("Offers and news from OUTLYY");
  });

  // The focus ring itself is pinned in `src/components/ui/__tests__/switch.test.ts`.
  it("the switches use the shared Switch control", () => {
    expect(src).toContain("<Switch");
  });
});
