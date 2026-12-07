import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * System pages and the contact forms state nothing they cannot know
 * (frontend review 140, FR-7, FR-16; build plan 07 B1-5). These are client
 * or boundary components with no render harness, so their copy is pinned on
 * the source, whitespace collapsed.
 */
const root = process.cwd();
/**
 * Source with block and line comments removed (so a comment that names an old
 * claim cannot fail or mask a test), then whitespace collapsed.
 */
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");

describe("route and root error boundaries", () => {
  const route = read("src/app/error.tsx");
  const global = read("src/app/global-error.tsx");

  it("use the preview's headings and lines", () => {
    expect(route).toContain("Something went wrong on our side");
    expect(route).toContain("If you were paying, check your booking status before trying again.");
    expect(route).toContain("We can&apos;t load experiences right now");
    expect(route).toContain("Your existing bookings are not affected.");
    expect(global).toContain("Something went wrong on our side");
    expect(global).toContain("If you were paying, check your booking status before trying again.");
  });

  it("offer Try again, Find my booking and WhatsApp", () => {
    for (const src of [route, global]) {
      expect(src).toContain("Try again");
      expect(src).toContain("Find my booking");
      expect(src).toContain('href="/manage-booking"');
    }
    expect(route).toContain("whatsAppUrl(");
  });

  it("never claim nothing was charged or where vouchers are", () => {
    for (const src of [route, global]) {
      expect(src).not.toMatch(/nothing has been charged/i);
      expect(src).not.toMatch(/vouchers are already/i);
      expect(src).not.toMatch(/fallen over|broke at our end/i);
    }
  });
});

describe("maintenance page", () => {
  const src = read("src/app/maintenance/page.tsx");

  it("uses the preview's copy", () => {
    expect(src).toContain("We&apos;re doing some work on the site");
    expect(src).toContain("Please try again shortly. Existing bookings are not changed.");
  });

  it("drops the fixed times and the promises it cannot keep", () => {
    expect(src).not.toMatch(/Started \d|expected back by|Back within the hour|back shortly/i);
    expect(src).not.toMatch(/Scheduled maintenance/);
    expect(src).not.toMatch(/already in your email|delivered when you booked|book it manually/i);
  });

  it("keeps the emergency card only when a number is configured", () => {
    expect(src).toContain("{hasEmergency && (");
  });
});

describe("contact and concierge compose a message instead of faking a send", () => {
  const pages = {
    contact: read("src/app/contact/page.tsx"),
    concierge: read("src/app/concierge/page.tsx"),
  };

  it.each(Object.entries(pages))("%s does not call the mock quote request", (_name, src) => {
    expect(src).not.toMatch(/requestQuote/);
    expect(src).not.toMatch(/from "@\/lib\/api"/);
  });

  it.each(Object.entries(pages))("%s offers WhatsApp and, when configured, email", (_name, src) => {
    expect(src).toContain("Open WhatsApp with this message");
    expect(src).toContain("Open an email with this message");
    expect(src).toContain("{siteConfig.supportEmail && (");
    expect(src).toContain("openWhatsApp(");
    expect(src).toContain("mailto:${siteConfig.supportEmail}");
    expect(src).toContain("Your message is ready in WhatsApp. Press send there.");
    expect(src).toContain("Your message is ready in your email app. Press send there.");
    expect(src).toContain("Nothing is sent until you press send there.");
  });

  it.each(Object.entries(pages))("%s shows no success and no reply time", (_name, src) => {
    expect(src).not.toMatch(/message received|request received/i);
    expect(src).not.toMatch(/one working day|within two hours|two hours|usually much sooner/i);
    expect(src).not.toMatch(/named (person|coordinator)/i);
    expect(src).not.toMatch(/scored monthly|issued the same day|all-in/i);
  });

  it("contact puts every field in the message", () => {
    const src = pages.contact;
    for (const field of ["form.topic", "form.message", "form.name", "form.email", "form.phone"]) {
      expect(src).toContain(field);
    }
    expect(src).toMatch(/function composeContactMessage/);
  });

  it("concierge puts every field in the message, email and budget included", () => {
    const src = pages.concierge;
    for (const label of ['"Name"', '"Phone"', '"Email"', '"Dates in Dubai"', '"Number of guests"', '"Budget"']) {
      expect(src).toContain(label);
    }
    expect(src).toContain("form.notes");
  });

  it("contact and concierge keep their validation", () => {
    expect(pages.contact).toContain('next.name = "Enter your name."');
    expect(pages.contact).toContain('next.email = "Enter a valid email address."');
    expect(pages.contact).toContain('next.message = "Tell us what you need help with."');
    expect(pages.concierge).toContain("if (!form.name.trim() || !form.phone.trim()) return;");
  });
});

describe("no heading over an empty list (FR-3)", () => {
  it("concierge shows Premium experiences only when there is one", () => {
    const src = read("src/app/concierge/page.tsx");
    expect(src).toMatch(/\{premium\.length > 0 && \( <section[^>]*> <SectionHeading title="Premium experiences"/);
  });

  it("inquiry confirmation shows While you wait only when there is one", () => {
    const src = read("src/app/inquiry/confirmation/page.tsx");
    expect(src).toMatch(/\{crossSell\.length > 0 && \( <section[^>]*> <h2[^>]*>While you wait<\/h2>/);
  });
});

describe("review form is withdrawn", () => {
  it("/reviews/[booking] is a server component that calls notFound()", () => {
    const src = read("src/app/reviews/[booking]/page.tsx");
    expect(src).not.toContain('"use client"');
    expect(src).toContain('import { notFound } from "next/navigation";');
    expect(src).toContain("notFound();");
    expect(src).not.toMatch(/submitReview|bookingByReference|lib\/data\/bookings/);
  });

  it("the route stays out of search", () => {
    expect(read("src/app/reviews/layout.tsx")).toContain("robots: { index: false");
  });
});

describe("decorative voucher component is gone", () => {
  it("voucher.tsx no longer exists", () => {
    expect(existsSync(join(root, "src/components/commerce/voucher.tsx"))).toBe(false);
  });
});
