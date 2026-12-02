import { describe, expect, it } from "vitest";
import { legalPages, splitLegalText } from "@/lib/data/legal";

/**
 * Legal pages, plan 11 B7-1 (frontend review 140, P27). Only structure and
 * links may change in `lib/data/legal.ts`; the wording waits for the owner
 * (O-1 holds two sentences). These tests pin the slugs, titles and dates, the
 * two O-1 sentences byte for byte, and prove the cookie tables carry the same
 * words as the bullet lists they replace.
 */

const all = Object.values(legalPages);
const sectionsOf = (slug: string) => legalPages[slug].sections;

describe("legal slugs and metadata source", () => {
  it("keeps the seven legal slugs, titles and dates; About is its own page now", () => {
    expect(Object.fromEntries(all.map((p) => [p.slug, [p.title, p.updated]]))).toEqual({
      "cancellation-policy": ["Cancellation & refund policy", "22 September 2026"],
      "price-guarantee": ["How our prices work", "2 December 2026"],
      terms: ["Terms of service", "2 December 2026"],
      privacy: ["Privacy policy", "2 December 2026"],
      cookies: ["Cookie policy", "22 September 2026"],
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

/** The cookie bullets as they read before B7-1, word for word. */
const ORIGINAL_COOKIE_LINES: Record<string, string[]> = {
  "Strictly necessary": [
    "__Host-outlyy_customer_session, keeps you signed in after a one-time code; expires with the session",
    "outlyy_customer, a flag that tells the site to show account links; no personal data",
    "__Host-outlyy_admin_session, outlyy_admin_pending, staff sign-in only, 8 hours",
    "outlyy_consent, the cookie choice you made on this banner, so we do not ask again; 6 months",
    "Local storage: your cart, saved list, comparison tray, recent searches and currency choice, stored in your browser, never sent to us except when you submit an enquiry",
  ],
  "Measurement and attribution": [
    "outlyy_sid, groups your page views into one visit; 30 minutes",
    "outlyy_aid, a random identifier that lets us count returning visits; 1 year",
    "outlyy_attr, remembers how you first reached us (search, ad, referral) including advertising click identifiers such as gclid or fbclid; 1 year",
    "_ga, _ga_<id>, set by Google Analytics to count visits and distinguish one device from another; up to 2 years. These are Google's cookies, not ours, and are the only third-party cookies on this site.",
  ],
};

/** Same words in the same order: separators (",", ";", ":", a full stop before the note) and spacing are all a split may drop. */
const words = (s: string) =>
  s
    .replace(/[,;:]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/\.$/, ""));

describe("cookie tables", () => {
  const cookieSections = sectionsOf("cookies").filter((s) => s.table);

  it("replace exactly the two bullet lists, one row per line", () => {
    expect(cookieSections.map((s) => s.heading)).toEqual(Object.keys(ORIGINAL_COOKIE_LINES));
    for (const s of cookieSections) {
      expect(s.bullets).toBeUndefined();
      expect(s.table).toHaveLength(ORIGINAL_COOKIE_LINES[s.heading].length);
    }
  });

  it("every row carries its original line's words, in order", () => {
    for (const s of cookieSections) {
      s.table!.forEach((row, i) => {
        const joined = [row.name, row.purpose, row.lifetime, row.note].filter(Boolean).join(" ");
        expect(words(joined)).toEqual(words(ORIGINAL_COOKIE_LINES[s.heading][i]));
      });
    }
  });

  it("names are the identifiers and lifetimes are durations", () => {
    const rows = cookieSections.flatMap((s) => s.table!);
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
