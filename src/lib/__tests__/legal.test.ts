import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { legalPages, splitLegalText, type LegalPage } from "@/lib/data/legal";

/**
 * Legal pages, plan 11 B7-1 (frontend review 140, P27). These tests pin the
 * slugs, titles and dates, the two O-1 sentences byte for byte, and prove the
 * measurement cookie table carries the same words as the bullet list it
 * replaced.
 *
 * 3 Dec 2026 (owner: "Update privacy page"): the privacy sign-in line and
 * processor list follow the code, and the SMS switch decides whether the
 * phone code and MSG91 are named; the strictly necessary cookie table lists
 * every cookie the code sets, and a source scan fails when a new `*_COOKIE`
 * constant is not in it.
 */

const all = Object.values(legalPages);
const sectionsOf = (slug: string) => legalPages[slug].sections;

describe("legal slugs and metadata source", () => {
  it("keeps the seven legal slugs, titles and dates; About is its own page now", () => {
    expect(Object.fromEntries(all.map((p) => [p.slug, [p.title, p.updated]]))).toEqual({
      "cancellation-policy": ["Cancellation & refund policy", "22 September 2026"],
      "price-guarantee": ["How our prices work", "2 December 2026"],
      terms: ["Terms of service", "2 December 2026"],
      privacy: ["Privacy policy", "8 December 2026"],
      cookies: ["Cookie policy", "8 December 2026"],
      "data-rights": ["Your data rights & how to complain", "22 September 2026"],
      disclaimer: ["Disclaimer", "2 December 2026"],
    });
    for (const [key, page] of Object.entries(legalPages)) expect(page.slug).toBe(key);
  });
});

describe("payment wording signed by the owner (O-1, 2 Dec 2026)", () => {
  it("price page: online tickets are paid by card; enquiry experiences are confirmed before payment", () => {
    const text = sectionsOf("price-guarantee").flatMap((s) => s.paragraphs);
    expect(text).toContain(
      "Tickets you book online are paid by card on Stripe's payment page. For experiences we check first, you send an enquiry, we check the date and the exact price with the operator, and we come back to you in writing with the confirmed price before anything is payable. For those experiences the listing price is our best current information, not a quotation.",
    );
    expect(text.join(" ")).not.toMatch(/do not take payment on this website/i);
  });

  it("terms: no reply-time figure for enquiries", () => {
    const text = sectionsOf("terms").flatMap((s) => s.paragraphs);
    expect(text).toContain(
      "Sending an enquiry does not create a booking and does not oblige you to pay anything. We check the date and price with the operator and reply with a written confirmation during our working hours.",
    );
    expect(text.join(" ")).not.toMatch(/about 30 minutes/i);
  });
});

/* ---------------------------------------------------------------------------
 * Privacy: sign-in and processors follow the code and the SMS switch
 * (security audit L10: NEXT_PUBLIC_SMS_OTP_ENABLED, inlined by next.config.mjs)
 * ------------------------------------------------------------------------ */

const SIGN_IN_OFF =
  "When you sign in: your email address, plus the one-time code we email you or, if you use Google, your Google account ID. We also keep the profile and preferences you choose to save.";
const SIGN_IN_ON =
  "When you sign in: your email address, plus the one-time code we email you or, if you use Google, your Google account ID. If you sign in with a phone code instead: your phone number and the code we send you by SMS. We also keep the profile and preferences you choose to save.";
const MSG91 = "MSG91, delivery of sign-in codes by SMS";
const NEW_PROCESSORS = [
  "Supabase, database hosting (Mumbai, India region), and the accounts behind email and Google sign-in",
  "Resend, transactional email delivery, including sign-in codes",
  "Google, sign-in with Google if you choose it: Google confirms your email address and account ID to us",
  "Cloudflare, a bot check (Turnstile) on the sign-in page before we email you a code; Cloudflare sees your IP address and the browser running the check",
  // Reworded to match Consent Mode (src/lib/google-tag.ts): the tag loads denied and sends cookieless pings before consent.
  "Google, website analytics (Google Analytics 4): until you accept measurement cookies, Google gets only cookieless pings with no device identifier; after you accept, it may set its cookies",
  // Analytics plan O3 and O4 (release O-R3): both load only after measurement consent.
  "Microsoft, recordings and heatmaps of how our public pages are used (Microsoft Clarity), only if you accept measurement cookies; what you type and the personal details we show you are hidden from the recordings",
  "PostHog, product analytics hosted in the EU, only if you accept measurement cookies",
];
/** Processors that stay exactly as they were. */
const KEPT_PROCESSORS = [
  "Vercel, website and application hosting (Mumbai, India region)",
  "Pexels, stock photography shown on the site (no personal data is sent to them)",
  "Our WhatsApp messaging provider, named here before we switch WhatsApp messaging on",
  "Stripe, payment processing for online bookings",
];

/** legal.ts reads the switch once at import, so each case re-imports it. */
async function privacyWithSms(flag: "on" | "off"): Promise<LegalPage> {
  vi.stubEnv("NEXT_PUBLIC_SMS_OTP_ENABLED", flag);
  vi.resetModules();
  const mod = await import("@/lib/data/legal");
  return mod.legalPages.privacy;
}
const textOf = (page: LegalPage) => page.sections.flatMap((s) => [...s.paragraphs, ...(s.bullets ?? [])]);
const processorsOf = (page: LegalPage) => page.sections.find((s) => s.heading === "Who else sees your data")?.bullets ?? [];

describe("privacy: sign-in and processors follow the code", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("SMS codes off (the default): email code and Google only; no phone code, no MSG91", async () => {
    const page = await privacyWithSms("off");
    const text = textOf(page);
    expect(text).toContain(SIGN_IN_OFF);
    expect(text.join(" ")).not.toMatch(/MSG91/i);
    expect(text.join(" ")).not.toMatch(/phone code|by SMS/i);
    expect(text.join(" ")).not.toContain("your phone number and the one-time code we send you");
    expect(processorsOf(page)).toEqual(expect.arrayContaining([...NEW_PROCESSORS, ...KEPT_PROCESSORS]));
    expect(processorsOf(page)).toHaveLength(NEW_PROCESSORS.length + KEPT_PROCESSORS.length);
  });

  it("SMS codes on: the phone code sentence and MSG91 come back", async () => {
    const page = await privacyWithSms("on");
    const text = textOf(page);
    expect(text).toContain(SIGN_IN_ON);
    expect(text).not.toContain(SIGN_IN_OFF);
    expect(processorsOf(page)).toContain(MSG91);
    expect(processorsOf(page)).toEqual(expect.arrayContaining([...NEW_PROCESSORS, ...KEPT_PROCESSORS]));
    expect(processorsOf(page)).toHaveLength(NEW_PROCESSORS.length + KEPT_PROCESSORS.length + 1);
  });

  it("the Google Analytics lines match Consent Mode: cookieless pings before consent, never 'nothing leaves'", async () => {
    // src/lib/google-tag.ts loads the tag on every page with every consent signal denied,
    // so Google gets cookieless pings before consent. The copy must say so.
    const { googleTagBootstrap } = await import("@/lib/google-tag");
    expect(googleTagBootstrap("G-TEST")).toContain("'analytics_storage':'denied'");
    const ga = processorsOf(legalPages.privacy).filter((b) => b.includes("Google Analytics"));
    expect(ga).toHaveLength(1);
    expect(ga[0]).toMatch(/cookieless pings/);
    expect(ga[0]).not.toMatch(/only where you have accepted/);
    const cookieText = legalPages.cookies.sections.flatMap((s) => s.paragraphs).join(" ");
    expect(cookieText).toMatch(/cookieless pings/);
    expect(cookieText).not.toMatch(/no analytics event leaves your browser/);
  });

  it("only the exact value \"on\" names MSG91", async () => {
    for (const flag of ["", "true", "ON"]) {
      vi.stubEnv("NEXT_PUBLIC_SMS_OTP_ENABLED", flag);
      vi.resetModules();
      const { legalPages: pages } = await import("@/lib/data/legal");
      expect(textOf(pages.privacy).join(" "), flag).not.toMatch(/MSG91/i);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Cookie tables
 * ------------------------------------------------------------------------ */

/** The measurement bullets as they read before B7-1, word for word. */
const ORIGINAL_MEASUREMENT_LINES = [
  "outlyy_sid, groups your page views into one visit; 30 minutes",
  "outlyy_aid, a random identifier that lets us count returning visits; 1 year",
  "outlyy_attr, remembers how you first reached us (search, ad, referral) including advertising click identifiers such as gclid or fbclid; 1 year",
  // Added with the GA4 bridge (analytics plan, batch O1): set only after measurement consent.
  "outlyy_auth_evt, notes that you have just signed in or created an account, so that sign-in is counted once; 2 minutes",
  // O-R3 (analytics plan O5): Google's cookies are no longer the only third-party ones.
  "_ga, _ga_<id>, set by Google Analytics to count visits and distinguish one device from another; up to 2 years. These are Google's cookies, not ours.",
  "_clck, _clsk, set by Microsoft Clarity to recognise a returning browser and to group one visit's pages into a session; 1 year (_clck), 1 day (_clsk). These are Microsoft's cookies, not ours. Microsoft may also set a cookie called CLID on its own clarity.ms domain.",
  "ph_<project key>_posthog and other ph_ entries, kept by PostHog in your browser's storage, not as cookies: a random identifier and the current visit; until you turn measurement off or clear this site's data. This is PostHog's storage, not ours.",
  "outlyy_uid, your account ID, kept in your browser's storage only while you are signed in, so Google Analytics and PostHog can tell your visits belong to one account; until you sign out or turn measurement off",
];

/** Same words in the same order: separators (",", ";", ":", a full stop before the note) and spacing are all a split may drop. */
const words = (s: string) =>
  s
    .replace(/[,;:]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/\.$/, ""));

/**
 * Every cookie the code sets, by the name the deployed site uses (`__Host-`
 * whenever APP_ENV is not "development"; see the setters). Sources:
 * customer-session.ts, session.ts, oauth-cookie.ts, email-start-cookie.ts,
 * src/proxy.ts and src/lib/currency.ts (outlyy_ccy), src/lib/consent.ts,
 * src/lib/analytics.ts (after consent only).
 */
const COOKIES_THE_CODE_SETS = [
  "__Host-outlyy_customer_session",
  "outlyy_customer",
  "__Host-outlyy_email_start",
  "__Host-outlyy_oauth",
  "__Host-outlyy_guest_session",
  "__Host-outlyy_ticket_access",
  "outlyy_inquiry_receipt",
  "outlyy_ccy",
  "__Host-outlyy_admin_session",
  "outlyy_admin_pending",
  "outlyy_consent",
  "outlyy_sid",
  "outlyy_aid",
  "outlyy_attr",
  "outlyy_auth_evt",
  // Local storage, not a cookie (src/lib/analytics-identity.ts), listed in the same table.
  "outlyy_uid",
];

describe("cookie tables", () => {
  const cookieSections = sectionsOf("cookies").filter((s) => s.table);
  const rows = cookieSections.flatMap((s) => s.table!);
  /** Table names, with a row that names two cookies ("_ga, _ga_<id>") split. */
  const tableNames = rows.flatMap((r) => r.name.split(", "));

  it("two tables, no bullet lists", () => {
    expect(cookieSections.map((s) => s.heading)).toEqual(["Strictly necessary", "Measurement and attribution"]);
    for (const s of cookieSections) expect(s.bullets).toBeUndefined();
  });

  it("measurement rows carry their original line's words, in order", () => {
    const table = cookieSections.find((s) => s.heading === "Measurement and attribution")!.table!;
    expect(table).toHaveLength(ORIGINAL_MEASUREMENT_LINES.length);
    table.forEach((row, i) => {
      const joined = [row.name, row.purpose, row.lifetime, row.note].filter(Boolean).join(" ");
      expect(words(joined)).toEqual(words(ORIGINAL_MEASUREMENT_LINES[i]));
    });
  });

  it("strictly necessary rows: names and lifetimes from the setters", () => {
    const table = cookieSections.find((s) => s.heading === "Strictly necessary")!.table!;
    expect(table.map((r) => [r.name, r.lifetime])).toEqual([
      ["__Host-outlyy_customer_session", "30 days, or until you sign out"],
      ["outlyy_customer", "same as the sign-in cookie"],
      ["__Host-outlyy_email_start", "15 minutes, deleted once you are signed in"],
      ["__Host-outlyy_oauth", "10 minutes, deleted when you come back from Google"],
      ["__Host-outlyy_guest_session", "24 hours"],
      ["__Host-outlyy_ticket_access", "up to 24 hours"],
      ["outlyy_inquiry_receipt", "24 hours"],
      ["outlyy_ccy", "1 year"],
      ["__Host-outlyy_admin_session", "8 hours"],
      ["outlyy_admin_pending", "10 minutes"],
      ["outlyy_consent", "6 months"],
      ["Local storage", undefined],
    ]);
    for (const r of table) expect(r.purpose.length, r.name).toBeGreaterThan(10);
    expect(table[table.length - 1].purpose).toBe(
      "your cart, saved list, comparison tray, recent searches and currency choice, stored in your browser, never sent to us except when you submit an enquiry",
    );
    expect(table.find((r) => r.name === "__Host-outlyy_email_start")!.purpose).toMatch(/never the address/);
  });

  it("every cookie the code sets is in a table, and the tables name nothing else of ours", () => {
    for (const name of COOKIES_THE_CODE_SETS) expect(tableNames, name).toContain(name);
    const ours = tableNames.filter((n) => n.includes("outlyy_"));
    expect([...ours].sort()).toEqual([...COOKIES_THE_CODE_SETS].sort());
  });

  it("no cookie constant in the source is missing from the list above", () => {
    const root = process.cwd();
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(root, dir))) {
        const rel = `${dir}/${name}`;
        if (statSync(join(root, rel)).isDirectory()) {
          if (name !== "__tests__" && name !== "node_modules") walk(rel);
        } else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) files.push(rel);
      }
    };
    walk("src");
    const found = new Set<string>();
    for (const f of files) {
      const src = readFileSync(join(root, f), "utf8");
      for (const m of src.matchAll(/const [A-Z_]*COOKIE[A-Z_]*\s*=\s*"(outlyy_[a-z_]+)"/g)) found.add(m[1]);
    }
    // The analytics cookies are named in one object, written only after consent.
    for (const m of readFileSync(join(root, "src/lib/analytics.ts"), "utf8").matchAll(/"(outlyy_[a-z_]+)"/g)) found.add(m[1]);
    expect(found.size).toBeGreaterThan(10);
    const listed = new Set(COOKIES_THE_CODE_SETS.map((n) => n.replace(/^__Host-/, "")));
    for (const name of found) expect(listed.has(name), `${name} is set by the code but not in the cookie policy`).toBe(true);
  });

  it("the ticket access lifetime covers the longest entry the code can write (checkout grant, 24 hours)", () => {
    // Read as text: capability.service.ts is server-only. A ticket-link exchange lives 12 hours
    // (accessSessionMs); a checkout grant up to checkoutGrantMaxMs, so the cookie can live 24.
    const src = readFileSync(join(process.cwd(), "src/server/services/capability.service.ts"), "utf8");
    const hours = (field: string) => Number(new RegExp(`${field}:\\s*(\\d+)\\s*\\*\\s*3600_000`).exec(src)?.[1]);
    expect(hours("accessSessionMs")).toBe(12);
    expect(hours("checkoutGrantMaxMs")).toBe(24);
    expect(rows.find((r) => r.name === "__Host-outlyy_ticket_access")?.lifetime).toBe(`up to ${Math.max(hours("accessSessionMs"), hours("checkoutGrantMaxMs"))} hours`);
  });

  it("names are the identifiers and lifetimes are durations", () => {
    expect(rows.map((r) => r.name)).toContain("outlyy_consent");
    expect(rows.find((r) => r.name === "outlyy_sid")?.lifetime).toBe("30 minutes");
    expect(rows.find((r) => r.name === "outlyy_consent")?.lifetime).toBe("6 months");
  });
});

describe("splitLegalText", () => {
  it("never changes a character", () => {
    for (const page of all) {
      for (const s of page.sections) {
        for (const text of [...s.paragraphs, ...(s.bullets ?? [])]) {
          expect(splitLegalText(text, s.links).map((seg) => seg.text).join("")).toBe(text);
        }
      }
    }
  });

  it("links email addresses with mailto", () => {
    expect(splitLegalText("Questions: help@example.com.")).toEqual([
      { text: "Questions: " },
      { text: "help@example.com", href: "mailto:help@example.com" },
      { text: "." },
    ]);
  });

  it("links the first occurrence of a reference phrase", () => {
    expect(splitLegalText("See our cookie policy, and our cookie policy again.", [{ text: "our cookie policy", href: "/cookies" }])).toEqual([
      { text: "See " },
      { text: "our cookie policy", href: "/cookies" },
      { text: ", and our cookie policy again." },
    ]);
  });

  it("every reference phrase is found in its own section, so no link silently disappears", () => {
    for (const page of all) {
      for (const s of page.sections) {
        for (const link of s.links ?? []) {
          const text = [...s.paragraphs, ...(s.bullets ?? [])];
          expect(text.some((t) => t.includes(link.text)), `${page.slug} / ${s.heading}: "${link.text}"`).toBe(true);
          expect(link.href.startsWith("/")).toBe(true);
        }
      }
    }
  });

  it("links the references named in the plan", () => {
    const hrefs = (slug: string) => sectionsOf(slug).flatMap((s) => (s.links ?? []).map((l) => l.href));
    expect(hrefs("privacy")).toEqual(expect.arrayContaining(["/cookies", "/account/profile"]));
    expect(hrefs("cookies")).toContain("/privacy");
    expect(hrefs("terms")).toContain("/cancellation-policy");
    expect(hrefs("data-rights")).toContain("/account/profile");
  });
});
