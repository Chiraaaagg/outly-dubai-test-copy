import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { faqAnchorIds } from "@/components/ui/accordion";
import { BANNED_PHRASES } from "@/lib/claims";
import FaqPage from "../page";
import { allFaqs, FAQ_GROUPS, FAQ_ID_PREFIX, faqPageJsonLd } from "../faq-data";

/**
 * FAQ page (frontend review 140, Batch 7, package B7-4; preview P26; D-15):
 * the FAQPage JSON-LD names exactly the questions the page renders, five
 * plain groups, a link per question, the removed answers stay removed and
 * one closing WhatsApp line replaces the band.
 */

const decode = (s: string) =>
  s
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const text = (html: string) => decode(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

const html = renderToStaticMarkup(h(FaqPage));

function renderedJsonLd() {
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]) as { "@type": string; mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
}

describe("FAQ JSON-LD matches the page", () => {
  it("has as many questions as the page renders, in the same order", () => {
    const ld = renderedJsonLd();
    expect(ld["@type"]).toBe("FAQPage");
    const triggers = html.match(/<button[^>]*aria-expanded=/g) ?? [];
    expect(triggers.length).toBe(allFaqs().length);
    expect(ld.mainEntity.length).toBe(triggers.length);
    expect(ld.mainEntity.map((q) => q.name)).toEqual(allFaqs().map((f) => f.q));
    expect(ld).toEqual(faqPageJsonLd());
  });

  it("renders every answer in the server HTML, closed ones included", () => {
    // Without the JSON-LD, which names every answer too.
    const page = decode(html.replace(/<script[\s\S]*?<\/script>/g, ""));
    for (const f of allFaqs()) {
      expect(page, f.q).toContain(f.q);
      expect(page, f.q).toContain(f.a);
    }
  });
});

describe("FAQ layout", () => {
  it("is headed Questions, with five plain groups and no kicker", () => {
    expect(html).toMatch(/<h1[^>]*>Questions<\/h1>/);
    expect(FAQ_GROUPS).toHaveLength(5);
    const h2s = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => text(m[1]));
    expect(h2s).toEqual(FAQ_GROUPS.map((g) => g.title));
    expect(html).not.toMatch(/kicker/i);
  });

  it("keeps the old group ids so existing links land on a group", () => {
    for (const id of ["inquiry", "payments", "pickup", "cancellations", "food"]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  it("gives every question its own link, unique across the page", () => {
    const ids = FAQ_GROUPS.flatMap((g) => faqAnchorIds(g.faqs, FAQ_ID_PREFIX));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`href="#${id}"`);
    }
  });

  it("group chips are 44px", () => {
    const nav = html.match(/<nav aria-label="Question groups"[\s\S]*?<\/nav>/)?.[0] ?? "";
    const chips = nav.match(/<a [^>]*>/g) ?? [];
    expect(chips).toHaveLength(5);
    for (const chip of chips) expect(chip).toContain("min-h-11");
  });

  it("closes with one WhatsApp line and no WhatsApp band", () => {
    expect(html.match(/href="https:\/\/wa\.me\//g) ?? []).toHaveLength(1);
    expect(text(html)).toContain("Not answered here? Message us on WhatsApp,");
  });
});

describe("FAQ answers (D-15, FR-18)", () => {
  const all = allFaqs();

  it("drops the offline voucher, tax-at-source and UPI answers", () => {
    const words = all.map((f) => `${f.q} ${f.a}`).join(" ");
    expect(words).not.toMatch(/offline|without internet/i);
    expect(words).not.toMatch(/\bTCS\b|tax collected at source|income tax/i);
    expect(words).not.toMatch(/\bUPI\b/);
    expect(words).not.toMatch(/deposit/i);
  });

  it("answers a yes/no question with the answer first", () => {
    const OPENERS = /^(Yes|No|It depends|It can|Sometimes|On some|Ask us|Cards)\b/;
    for (const f of all.filter((x) => /^(Do|Does|Is|Can|Which)\b/.test(x.q))) {
      expect(f.a, f.q).toMatch(OPENERS);
    }
  });

  it("states no reply time and no other banned phrase", () => {
    const page = text(html);
    for (const b of BANNED_PHRASES) expect(page, b.id).not.toMatch(b.pattern);
  });
});
