import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { faqAnchorIds } from "@/components/ui/accordion";
import { BANNED_PHRASES } from "@/lib/claims";
import { FAQ_GROUPS, FAQ_ID_PREFIX } from "../../faq/faq-data";
import SupportPage from "../page";
import { SUPPORT_PROBLEMS } from "../support-links";

/**
 * Help page (frontend review 140, Batch 7, package B7-4; preview P24; owner
 * pick 34): booking finder first, then five problem links, then one
 * "Talk to us" block with a single WhatsApp link and the hours.
 */

const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const text = (html: string) => decode(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

const html = renderToStaticMarkup(h(SupportPage));

describe("Help page order", () => {
  it("is headed Help, then Find your booking, Common problems, Talk to us", () => {
    expect(html).toMatch(/<h1[^>]*>Help<\/h1>/);
    const h2s = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => text(m[1]));
    expect(h2s).toEqual(["Find your booking", "Common problems", "Talk to us"]);
  });
});

describe("booking finder", () => {
  const form = html.match(/<form[\s\S]*?<\/form>/)?.[0] ?? "";

  it("is a GET form to Find my booking, so it works without JavaScript", () => {
    expect(form).toMatch(/action="\/manage-booking"/);
    expect(form).toMatch(/method="get"/);
  });

  it("uses the shared Field with a label tied to the reference input", () => {
    expect(form).toMatch(/<label[^>]*for="support-reference"[^>]*>[\s\S]*?Booking reference/);
    expect(form).toMatch(/<input[^>]*id="support-reference"[^>]*>/);
    const input = form.match(/<input[^>]*id="support-reference"[^>]*>/)![0];
    expect(input).toContain('name="reference"');
    expect(input).toContain("required");
    expect(input).toContain('aria-describedby="support-reference-hint"');
  });

  it("has one submit button, Find booking", () => {
    expect(form.match(/<button[^>]*type="submit"[^>]*>/g) ?? []).toHaveLength(1);
    expect(text(form)).toContain("Find booking");
  });
});

describe("problem links", () => {
  it("lists the five problems as plain links", () => {
    expect(SUPPORT_PROBLEMS.map((p) => p.label)).toEqual([
      "My driver hasn't arrived",
      "Change or cancel a booking",
      "A payment problem",
      "Meals or dietary needs weren't met",
      "I need a GST invoice",
    ]);
    const list = html.match(/<ul aria-labelledby="common-problems"[\s\S]*?<\/ul>/)?.[0] ?? "";
    expect(list.match(/<li>/g) ?? []).toHaveLength(5);
    for (const p of SUPPORT_PROBLEMS) expect(list).toContain(`href="${p.href}"`);
  });

  it("every FAQ link names a group or a question that exists", () => {
    const known = new Set([
      ...FAQ_GROUPS.map((g) => g.id),
      ...FAQ_GROUPS.flatMap((g) => faqAnchorIds(g.faqs, FAQ_ID_PREFIX)),
    ]);
    for (const p of SUPPORT_PROBLEMS.filter((x) => x.href.startsWith("/faq#"))) {
      expect(known.has(p.href.slice("/faq#".length)), p.href).toBe(true);
    }
  });
});

describe("Talk to us", () => {
  it("has exactly one WhatsApp link on the page, with the hours", () => {
    expect(html.match(/href="https:\/\/wa\.me\//g) ?? []).toHaveLength(1);
    expect(text(html)).toMatch(/Message us on WhatsApp, 10am–6pm GST, Mon–Sat\./);
  });

  it("promises no reply time and no removed operations claim", () => {
    const page = text(html);
    for (const b of BANNED_PHRASES) expect(page, b.id).not.toMatch(b.pattern);
    expect(page).not.toMatch(/₹|25,000/);
  });
});
