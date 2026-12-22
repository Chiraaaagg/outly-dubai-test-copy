import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Form call sites on the inquiry side (frontend review 140, Batch 2 B2-4,
 * FR-39): the inquiry form, its code step, the inquiry tracker, contact and
 * concierge use the shared form kit (`ui/field`, `ui/phone-field`,
 * `ui/code-entry`) instead of local inputs. Only presentation changed: the
 * ids, labels, validation messages, handlers and request bodies are pinned
 * here so the swap cannot drift into behaviour. Source-pinned because these
 * are client components with no render harness.
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

const FILES = {
  inquiryForm: "src/components/commerce/inquiry-form.tsx",
  inquiryVerify: "src/components/commerce/inquiry-verify.tsx",
  track: "src/app/inquiry/track/page.tsx",
  contact: "src/app/contact/page.tsx",
  concierge: "src/app/concierge/page.tsx",
} as const;

const src = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, read(f)])) as Record<keyof typeof FILES, string>;
const ALL = Object.values(FILES);

/** Source without comments, so a note about an old pattern does not count as a use. */
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("no local field components or raw text controls are left", () => {
  it.each(ALL)("%s defines no local Field or Input component", (file) => {
    expect(code(file)).not.toMatch(/function (Field|Input)\s*\(/);
  });

  it.each(ALL)("%s renders no raw textarea or select", (file) => {
    expect(code(file)).not.toMatch(/<textarea\b/);
    expect(code(file)).not.toMatch(/<select\b/);
  });

  it("the only raw inputs left are the honeypot and the two checkboxes in the inquiry form", () => {
    const inputs = code(FILES.inquiryForm).match(/<input\b[^>]*>/g) ?? [];
    expect(inputs).toHaveLength(3);
    expect(inputs.filter((i) => /type="checkbox"/.test(i))).toHaveLength(2);
    expect(inputs.filter((i) => /tabIndex=\{-1\}/.test(i))).toHaveLength(1);
    for (const file of [FILES.inquiryVerify, FILES.track, FILES.contact, FILES.concierge]) {
      expect(code(file)).not.toMatch(/<input\b/);
    }
  });

  it.each(ALL)("%s has no 15px control text and no bare outline-none", (file) => {
    const s = code(file);
    expect(s).not.toMatch(/text-\[0\.95rem\][^"]*outline-none|outline-none[^"]*text-\[0\.95rem\]/);
    // Every outline-none left in these files comes with a visible replacement.
    for (const cls of s.match(/className="[^"]*outline-none[^"]*"/g) ?? []) {
      expect(cls).toMatch(/focus-visible:(ring|outline|border)/);
    }
  });

  it.each(ALL)("%s draws no red * required mark", (file) => {
    expect(code(file)).not.toMatch(/>\s*\*\s*</);
  });
});

describe("the shared kit is used", () => {
  it("the inquiry form uses Field and PhoneField", () => {
    expect(src.inquiryForm).toContain('from "@/components/ui/field"');
    expect(src.inquiryForm).toContain('from "@/components/ui/phone-field"');
    expect(src.inquiryForm).toMatch(/<PhoneField[\s\S]*?id="iq-phone"/);
  });

  it("the code step uses CodeEntry", () => {
    expect(src.inquiryVerify).toContain('from "@/components/ui/code-entry"');
    expect(src.inquiryVerify).toMatch(/<CodeEntry\b/);
  });

  it("the tracker uses Field and PhoneField", () => {
    expect(src.track).toContain('from "@/components/ui/field"');
    expect(src.track).toContain('from "@/components/ui/phone-field"');
  });

  it.each(["contact", "concierge"] as const)("%s uses Field", (name) => {
    expect(src[name]).toContain('from "@/components/ui/field"');
  });

  it.each(["inquiryForm", "track"] as const)("%s offers only the two dialling codes the number rules know", (name) => {
    expect(src[name]).toContain('orderCountries(["AE", "IN"]).slice(0, 2)');
    expect(src[name]).toContain("countries={PHONE_COUNTRIES}");
    expect(src[name]).toContain("setCountryCode(country.dialCode)");
  });
});

describe("ids, labels and behaviour are unchanged", () => {
  it("the inquiry form keeps its control ids (e2e reads #iq-hotel; focus targets iq-phone, iq-name, iq-email)", () => {
    for (const id of ["iq-name", "iq-phone", "iq-email", "iq-hotel", "iq-notes"]) {
      expect(src.inquiryForm).toContain(`id="${id}"`);
    }
    expect(src.inquiryForm).toContain('document.getElementById(fieldErrors.phone ? "iq-phone" : fieldErrors.name ? "iq-name" : "iq-email")?.focus()');
    expect(src.inquiryForm).toContain('document.getElementById("iq-phone")?.focus()');
  });

  it("the inquiry form keeps its labels and validation messages", () => {
    for (const label of ['label="Your name"', 'label="WhatsApp number"', 'label="Email"', 'label="Hotel or area"', 'label="Anything we should know?"']) {
      expect(src.inquiryForm).toContain(label);
    }
    expect(src.inquiryForm).toContain('next.name = "So we know who to reply to."');
    expect(src.inquiryForm).toContain('next.phone = "We reply on WhatsApp, this is the one thing we genuinely need."');
    expect(src.inquiryForm).toContain("const parsed = normalisePhone(phone, countryCode);");
  });

  it("the inquiry request body is unchanged", () => {
    for (const line of [
      "leadName: name.trim(),",
      'leadPhone: phone.replace(/\\s/g, ""),',
      "countryCode,",
      "leadEmail: email.trim() || undefined,",
      "hotel: hotel.trim() || undefined,",
      "specialRequests: notes.trim() || undefined,",
      "whatsappConsent: consent,",
      "idempotencyKey,",
    ]) {
      expect(src.inquiryForm).toContain(line);
    }
  });

  it("the code step keeps its calls, copy and one-time-code input", () => {
    expect(src.inquiryVerify).toContain("await attempt.verify(value);");
    expect(src.inquiryVerify).toContain("const next = await attempt.resend();");
    expect(src.inquiryVerify).toContain("onChange={onCodeChange}");
    expect(src.inquiryVerify).toContain("onChangeNumber={onCancel}");
    expect(src.inquiryVerify).toContain('label={`${CODE_LENGTH}-digit code`}');
    // CodeEntry sets autoComplete="one-time-code" on the input it wraps.
    expect(read("src/components/ui/code-entry.tsx")).toContain('autoComplete="one-time-code"');
  });

  it("the tracker keeps its ids, labels, messages and lookup call", () => {
    expect(src.track).toContain('id="track-ref"');
    expect(src.track).toContain('id="track-phone"');
    expect(src.track).toContain('label="Inquiry reference"');
    expect(src.track).toContain('label="WhatsApp number you gave us"');
    expect(src.track).toContain('next.phone = "Enter the WhatsApp number you gave us."');
    expect(src.track).toContain("await lookupInquiry(ref, parsed.national, parsed.countryCode)");
  });

  it("contact keeps its ids and labels", () => {
    for (const id of ["name", "email", "phone", "topic", "message"]) {
      expect(src.contact).toContain(`id="${id}"`);
    }
    // "Phone (optional)": the shared Field adds the "(optional)" mark.
    expect(src.contact).toContain('label="Phone"');
    expect(src.contact).toContain('label="Message"');
  });

  it("concierge keeps its ids and native required check", () => {
    for (const id of ["c-name", "c-phone", "c-email", "c-dates", "c-guests", "c-budget", "c-notes"]) {
      expect(src.concierge).toContain(`id="${id}"`);
    }
    // "Budget (optional)": the shared Field adds the "(optional)" mark.
    expect(src.concierge).toContain('label="Budget"');
  });
});

describe("errors are summarised and focus goes to the first invalid field", () => {
  it.each(["inquiryForm", "track", "contact"] as const)("%s shows an error summary of links and focuses the first error", (name) => {
    const s = src[name];
    expect(s).toContain("<ErrorSummary items={summary} />");
    expect(s).toContain('import { ErrorSummary } from "@/components/ui/error-summary";');
    expect(s).not.toMatch(/function ErrorSummary\s*\(/);
    expect(s).toContain("focusFirstError.current = true;");
    expect(s).toMatch(/const first = SUMMARY_FIELDS\.find\(\(\[key\]\) => errors\[key\]\);\s*if \(first\) document\.getElementById\(first\[1\]\)\?\.focus\(\);/);
  });

  it("contact relies on its own checks only (no browser bubbles)", () => {
    expect(src.contact).toMatch(/<form data-clarity-mask="true" onSubmit=\{submit\} className="mt-4 space-y-4" noValidate>/);
  });
});

describe("concierge carries no kicker (B2-4)", () => {
  it("the hero has no eyebrow line above the heading", () => {
    expect(src.concierge).not.toContain("Private itineraries & charters");
    expect(src.concierge).not.toMatch(/uppercase tracking-\[0\.14em\]/);
  });
});

/**
 * Batch 4, package B4-3 (frontend review 140, P15, P16, FR-40, FR-43): the
 * composition around the same fields. Two required fields, then everything
 * optional behind "Add details (optional)"; the shared sticky action bar on
 * phones; the code step titled for the number; one line of hours, no avatar;
 * the confirmation as one block that links guests to the tracker.
 */
describe("inquiry form composition (B4-3)", () => {
  const form = code(FILES.inquiryForm);

  it("puts Name and the number first, and every optional field inside the disclosure", () => {
    const disclosure = form.indexOf("Add details (optional)");
    expect(disclosure).toBeGreaterThan(-1);
    expect(form.indexOf('id="iq-name"')).toBeLessThan(disclosure);
    expect(form.indexOf('id="iq-phone"')).toBeLessThan(disclosure);
    for (const marker of ["<DateField", "<GuestField", "Food requirement", 'id="iq-email"', 'id="iq-hotel"', "BUDGET_BANDS.map", 'id="iq-notes"']) {
      expect(form.indexOf(marker), marker).toBeGreaterThan(disclosure);
    }
    // Opens by itself when a field inside it has an error.
    expect(form).toContain("const detailsOpen = moreOpen || Boolean(errors.email);");
    expect(form).toContain('hidden={!detailsOpen}');
  });

  it("uses the shared StickyActionBar on phones, hidden during the code step, and no hand-made fixed bar", () => {
    expect(form).toContain('import { StickyActionBar } from "@/components/ui/sticky-action-bar";');
    expect(form).toMatch(/<StickyActionBar[\s\S]*?visible=\{!attempt\}[\s\S]*?className="sm:hidden"/);
    expect(form).toMatch(/<StickyActionBar[\s\S]*?type="submit" form="inquiry-form"[\s\S]*?Send inquiry/);
    expect(form).not.toMatch(/fixed inset-x-0 bottom-0/);
  });

  it("says the support hours once, on the page, not again under the button", () => {
    expect(form).not.toContain("<ResponsePromise");
  });

  it("the submit and create handlers are the ones Batch 2 pinned", () => {
    expect(form).toContain("<form data-clarity-mask=\"true\" id=\"inquiry-form\" onSubmit={submit}");
    expect(form).toContain("await createInquiry();");
    expect(form).toContain('router.push(`/inquiry/confirmation?ref=${result.reference}`);');
    expect(form).toContain('"outlyy.lastInquiry"');
  });
});

describe("inquiry code step (B4-3, P15)", () => {
  const verify = code(FILES.inquiryVerify);

  it("is titled for the number and shows where the code went, masked, with Change number", () => {
    expect(verify).toContain('title: "Confirm your mobile number"');
    expect(verify).toContain("sentTo={attempt.phoneMasked}");
    expect(verify).toContain("onChangeNumber={onCancel}");
    expect(verify).not.toContain("goes straight to an agent");
  });
});

describe("inquiry page sidebar (B4-3, P15)", () => {
  const page = code("src/app/inquiry/page.tsx");

  it("has the P15 heading and lede, visible on phones", () => {
    expect(page).toContain("Request availability and price</h1>");
    expect(page).toMatch(/<p className="mt-1\.5 text-\[0\.95rem\] leading-relaxed text-ink-600">\s*Tell us who to reply to\. We check your dates with the operator and send one total price\.\s*<\/p>/);
  });

  it("shows one line of hours and no initials avatar", () => {
    // Review J S4: the hours only; no channel claim the page cannot back (email is optional, WhatsApp needs consent).
    expect(page).toContain("We reply {supportHoursLine()}.");
    expect(page).not.toContain("WhatsApp or email");
    expect(page).not.toContain("Who replies");
    expect(page).not.toContain("initials");
    // The body pads for the phone bar (globals.css); the page does not add it a second time.
    expect(page).toContain('className="container-page py-6 pb-8"');
    expect(page).not.toContain("--sticky-bar-h,0px");
  });
});

describe("inquiry confirmation (B4-3, P16)", () => {
  const page = code("src/app/inquiry/confirmation/page.tsx");

  it("links guests to the tracker with the reference, not to My inquiries", () => {
    expect(page).toContain("const trackHref = `/inquiry/track?ref=${encodeURIComponent(reference)}`;");
    expect(page).toMatch(/<ButtonLink href=\{trackHref\}[^>]*>\s*Track this inquiry\s*<\/ButtonLink>/);
    expect(page).not.toContain('href="/account/inquiries"');
  });

  it("has a 44px copy button with a name that includes the reference", () => {
    expect(page).toContain("aria-label={`Copy reference ${reference}`}");
    expect(page).toMatch(/className="[^"]*min-h-11 min-w-11[^"]*"/);
  });

  it("states the hours, out-of-hours aware, and a name and time only when the server sent both", () => {
    expect(page).toContain("`We’re closed now. We reply after ${SLA.businessStart} ${SLA_TZ_LABEL}.`");
    expect(page).toContain("{firstName && deadline && (");
    expect(page).not.toContain("AgentCard");
    expect(page).not.toContain("CheckCircle2");
    expect(page).not.toContain("Travelling in the next 48 hours?");
  });

  it("lists the next steps with none ticked", () => {
    expect(page).toContain("<NextSteps agentName={firstName ?? undefined} />");
  });
});
