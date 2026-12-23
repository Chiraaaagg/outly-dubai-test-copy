import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CustomerAuthOptions } from "@/lib/customer-auth-options";

/**
 * /login, Google first with the email code collapsed (owner, 28 Nov 2026;
 * src/components/auth/login-16.tsx). The unit project has no DOM, so the
 * choice of state is tested on the pure rule and the markup on a static
 * render: the collapsed state, the opened state (a sign-in already under
 * way), and the cases where the form must show open because Google does not
 * lead. Clicking and focus need a browser (staging check).
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, refresh: () => {}, push: () => {} }) }));
// A plain anchor in place of the router-aware link: no app router is mounted in a static render.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) => createElement("a", { href, ...rest }, children as never) };
});

const { EMAIL_PANEL_ID, LoginClient, consentLine, emailPanelMode, introLine } = await import("../login-client");

const both: CustomerAuthOptions = { emailCode: true, google: true, phone: false, turnstileSiteKey: null };
const render = (over: Partial<Parameters<typeof LoginClient>[0]> = {}) =>
  renderToStaticMarkup(h(LoginClient, { options: both, next: "/account/bookings", notice: null, inAppBrowser: false, ...over }));

describe("which state the email form starts in", () => {
  it("collapsed behind the toggle only when Google leads; open when it leads or is the only way", () => {
    expect(emailPanelMode({ email: true, googleFirst: true, emailInProgress: false })).toBe("collapsed");
    expect(emailPanelMode({ email: true, googleFirst: true, emailInProgress: true })).toBe("expanded");
    expect(emailPanelMode({ email: true, googleFirst: false, emailInProgress: false })).toBe("open");
    expect(emailPanelMode({ email: false, googleFirst: true, emailInProgress: true })).toBe("none");
  });
});

describe("/login markup", () => {
  it("Google first: the button, its reason, then a collapsed 'Use email instead' that controls a hidden panel", () => {
    const html = render();
    const google = html.indexOf("Continue with Google");
    const reason = html.indexOf("Fastest: no code to wait for.");
    const toggle = html.indexOf("Use email instead");
    const panel = html.indexOf(`id="${EMAIL_PANEL_ID}"`);
    expect(google).toBeGreaterThan(-1);
    expect(google).toBeLessThan(reason);
    expect(reason).toBeLessThan(toggle);
    expect(toggle).toBeLessThan(panel);
    expect(html).toMatch(new RegExp(`<button type="button" aria-expanded="false" aria-controls="${EMAIL_PANEL_ID}"`));
    expect(html).toContain(`<div id="${EMAIL_PANEL_ID}" hidden="">`);
    // The form is not even mounted until it is opened (no robot check loads for a Google sign-in).
    expect(html).not.toContain('id="login-email"');
  });

  it("an email sign-in already under way opens the panel by itself", () => {
    for (const html of [render({ emailInProgress: true }), render({ notice: "google_failed" })]) {
      expect(html).toMatch(new RegExp(`aria-expanded="true" aria-controls="${EMAIL_PANEL_ID}"`));
      expect(html).toContain(`<div id="${EMAIL_PANEL_ID}">`);
      expect(html).toContain('id="login-email"');
    }
  });

  it("without Google, the email form shows open with no toggle; the only way is never hidden", () => {
    const html = render({ options: { ...both, google: false } });
    expect(html).not.toContain("Use email instead");
    expect(html).not.toContain("Continue with Google");
    expect(html).toContain('id="login-email"');
  });

  it("in an in-app browser the email form leads, open, and Google follows it", () => {
    const html = render({ inAppBrowser: true });
    expect(html).not.toContain("Use email instead");
    expect(html.indexOf('id="login-email"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="login-email"')).toBeLessThan(html.indexOf("Continue with Google"));
  });

  it("Google alone: no toggle", () => {
    const html = render({ options: { ...both, emailCode: false } });
    expect(html).toContain("Continue with Google");
    expect(html).not.toContain("Use email instead");
  });

  it("the Google button follows Google's light branding, never OUTLYY's sun; pilot carries on to the start", () => {
    const html = render({ pilot: true });
    const button = /<a href="([^"]+)" class="([^"]+)">/.exec(html.slice(html.lastIndexOf("<a", html.indexOf("Continue with Google"))));
    expect(button).not.toBeNull();
    // The static render escapes `&` in attributes.
    expect(button![1]).toBe("/api/auth/google/start?next=%2Faccount%2Fbookings&amp;pilot=1");
    expect(button![2]).toContain("border-[#747775]");
    expect(button![2]).toContain("bg-[#ffffff]");
    expect(button![2]).toContain("text-[#1f1f1f]");
    expect(button![2]).toContain("min-h-12");
    expect(button![2]).toContain("w-full");
    expect(button![2]).not.toMatch(/sun-/);
  });
});

/**
 * Batch 6 B6-4 (frontend review FR-45, preview P20): one intro line and one
 * legal footer, both built from the methods shown; the two ways in without an
 * account under it; no breadcrumb and no photo on the page; the phone form
 * reads "Mobile number" and carries no footer of its own.
 */
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const PHONE_ONLY_CONSENT = "We send the code by SMS or WhatsApp, never for marketing.";
const EMAIL_CONSENT = "We use your email to sign you in and about your bookings, never for marketing unless you ask.";
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("intro and footer from the methods shown", () => {
  it("names only what the page asks for", () => {
    expect(introLine({ google: false, email: false, phone: true })).toBe("Use the number you booked with.");
    expect(introLine({ google: true, email: false, phone: false })).toBe("Use the email you booked with.");
    expect(introLine({ google: false, email: true, phone: false })).toBe("Use the email you booked with.");
    expect(introLine({ google: true, email: true, phone: false })).toBe("Use the email you booked with.");
    expect(introLine({ google: false, email: true, phone: true })).toBe("Use the number or email you booked with.");
    expect(introLine({ google: true, email: true, phone: true })).toBe("Use the number or email you booked with.");
  });

  it("speaks about email only when email or Google is shown, and about SMS or WhatsApp only when the phone code is", () => {
    expect(consentLine({ google: false, email: false, phone: true })).toBe(PHONE_ONLY_CONSENT);
    for (const o of [
      { google: true, email: false, phone: false },
      { google: false, email: true, phone: false },
      { google: true, email: true, phone: false },
    ]) {
      expect(consentLine(o)).toBe(EMAIL_CONSENT);
    }
    const both = consentLine({ google: true, email: true, phone: true });
    expect(both).toContain("SMS or WhatsApp");
    expect(both).toContain(EMAIL_CONSENT);
  });
});

describe("/login single footer (FR-45)", () => {
  const sets: Array<[string, CustomerAuthOptions]> = [
    ["phone only", { emailCode: false, google: false, phone: true, turnstileSiteKey: null }],
    ["email only", { emailCode: true, google: false, phone: false, turnstileSiteKey: null }],
    ["Google and email", both],
    ["Google, email and phone", { ...both, phone: true }],
  ];

  for (const [name, options] of sets) {
    it(`${name}: one H1 "Sign in", one terms line, then the two ways in without an account`, () => {
      const html = render({ options });
      expect(count(html, "<h1")).toBe(1);
      expect(html).toContain(">Sign in</h1>");
      expect(count(html, 'href="/terms"')).toBe(1);
      expect(count(html, 'href="/privacy"')).toBe(1);
      expect(count(html, "Signing in creates your OUTLYY account if you don&#x27;t have one.")).toBe(1);
      const privacy = html.indexOf('href="/privacy"');
      const find = html.indexOf("Find a booking without signing in");
      const track = html.indexOf("Track an inquiry");
      expect(privacy).toBeGreaterThan(-1);
      expect(find).toBeGreaterThan(privacy);
      expect(track).toBeGreaterThan(find);
      expect(html).toContain('href="/manage-booking"');
      expect(html).toContain('href="/inquiry/track"');
    });
  }

  it("phone only: the number, no word about email", () => {
    const html = render({ options: sets[0][1] });
    expect(html).toContain("Use the number you booked with.");
    expect(html).toContain(PHONE_ONLY_CONSENT);
    expect(html).not.toContain("We use your email");
    expect(html).not.toMatch(/email/i);
  });

  it("email and Google: no word about SMS or WhatsApp", () => {
    const html = render();
    expect(html).toContain("Use the email you booked with.");
    expect(html).toContain(EMAIL_CONSENT);
    expect(html).not.toContain("SMS");
    expect(html).not.toContain("WhatsApp");
  });

  it("the phone form: 'Mobile number', 'Send code', no footer of its own", () => {
    const html = render({ options: sets[0][1] });
    expect(html).toContain("Mobile number");
    expect(html).toContain("Send code");
    expect(html).not.toContain("WhatsApp number");
    expect(html).not.toContain("Send me a code");
    const src = read("src/components/auth/phone-code-form.tsx");
    expect(src).not.toContain('href="/terms"');
    expect(src).toContain('label="Mobile number"');
  });
});

describe("/login page frame (preview P20)", () => {
  it("no breadcrumb, no stock photo; the OUTLYY mark above the card", () => {
    const src = read("src/app/login/page.tsx");
    expect(src).not.toContain("Breadcrumbs");
    expect(src).not.toContain("<Scene");
    expect(src).toContain("<BrandMark");
    expect(src.indexOf("<BrandMark")).toBeLessThan(src.indexOf("<LoginClient"));
  });
});
