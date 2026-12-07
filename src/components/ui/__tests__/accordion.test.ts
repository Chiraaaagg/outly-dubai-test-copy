import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Accordion,
  ACCORDION_TRIGGER_CLASS,
  faqAnchorIds,
  faqIndexForHash,
  nextTriggerIndex,
} from "@/components/ui/accordion";
import type { Faq } from "@/lib/types";

/**
 * The FAQ accordion (ibrandify Single Open Accordion, adapted; frontend review
 * 140, package F-2, pick 27): one answer open at a time, every answer in the
 * server HTML, closed answers `hidden` (no tab stops inside), no region role,
 * 44px triggers, optional per-question links opened from the URL hash.
 */

const source = readFileSync(join(process.cwd(), "src/components/ui/accordion.tsx"), "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const FAQS: Faq[] = [
  { q: "When do I pay?", a: "After we confirm your date and price." },
  { q: "Can I cancel?", a: "Yes, under the terms on the listing." },
  { q: "Is pickup included?", a: "Only where the listing says so." },
];

const render = (props: Record<string, unknown>) =>
  renderToStaticMarkup(h(Accordion, { items: FAQS, ...props } as Parameters<typeof Accordion>[0]));
const count = (html: string, needle: RegExp) => (html.match(needle) ?? []).length;

describe("Accordion markup", () => {
  it("renders every question and every answer, closed ones included", () => {
    const html = render({ defaultOpen: -1 });
    expect(count(html, /aria-expanded=/g)).toBe(FAQS.length);
    for (const item of FAQS) expect(html).toContain(item.q);
    expect(html).toContain("After we confirm your date and price.");
    expect(html).toContain("Only where the listing says so.");
  });

  it("keeps the rendered question count equal to the items (what the FAQPage JSON-LD counts)", () => {
    const many: Faq[] = [
      ...FAQS,
      { q: "When do I pay?", a: "Duplicate question text still renders." },
      { q: "Empty answer?", a: "" },
    ];
    const html = renderToStaticMarkup(h(Accordion, { items: many, defaultOpen: -1 }));
    expect(count(html, /<button[^>]*aria-expanded=/g)).toBe(many.length);
    expect(count(html, /<h3/g)).toBe(many.length);
  });

  it("opens one item at a time: the default first, or none with -1", () => {
    const first = render({});
    expect(count(first, /aria-expanded="true"/g)).toBe(1);
    expect(count(first, /hidden=""/g)).toBe(FAQS.length - 1);
    const none = render({ defaultOpen: -1 });
    expect(count(none, /aria-expanded="true"/g)).toBe(0);
    expect(count(none, /hidden=""/g)).toBe(FAQS.length);
    const second = render({ defaultOpen: 1 });
    expect(second).toMatch(/aria-expanded="true"[^>]*>.*?Can I cancel\?/);
  });

  it("closes panels with hidden, not by height or opacity alone, and keeps no region role", () => {
    expect(code).toContain("hidden={!isOpen}");
    expect(code).not.toContain('role="region"');
    expect(render({})).not.toContain('role="region"');
    expect(code).not.toContain("grid-rows-[0fr]");
    expect(code).not.toContain("opacity-0");
  });

  it("upgrades closed panels to hidden=until-found and opens the item find-in-page matches", () => {
    expect(code).toContain('el.setAttribute("hidden", "until-found")');
    expect(code).toContain('addEventListener("beforematch"');
  });

  it("ties each button to its panel by aria-controls", () => {
    const html = render({});
    const controls = [...html.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1]);
    expect(controls).toHaveLength(FAQS.length);
    for (const id of controls) expect(html).toContain(`id="${id}"`);
    expect(new Set(controls).size).toBe(FAQS.length);
  });

  it("uses the caller's heading level, h3 by default", () => {
    expect(count(render({}), /<h3/g)).toBe(FAQS.length);
    expect(count(render({ headingLevel: 2 }), /<h2/g)).toBe(FAQS.length);
  });
});

describe("Accordion targets and motion", () => {
  it("gives every trigger at least 44px and a visible focus outline", () => {
    expect(ACCORDION_TRIGGER_CLASS).toContain("min-h-11");
    expect(ACCORDION_TRIGGER_CLASS).toContain("focus-visible:outline-3");
    expect(render({})).toContain("min-h-11");
  });

  it("does not rotate the icon; plus and minus swap, colour transitions only", () => {
    expect(code).not.toMatch(/rotate-/);
    expect(code).toContain("<Minus");
    expect(code).toContain("<Plus");
    expect(code).not.toMatch(/transition-(transform|all|\[grid)/);
  });

  it("has no kicker, no title card and no category pill from the source", () => {
    expect(code).not.toMatch(/Good to know/i);
    expect(code).not.toContain("uppercase");
    expect(code).not.toContain("No questions available");
  });
});

describe("Accordion keyboard", () => {
  it("moves between questions with the arrows, Home and End, wrapping at the ends", () => {
    expect(nextTriggerIndex("ArrowDown", 0, 3)).toBe(1);
    expect(nextTriggerIndex("ArrowDown", 2, 3)).toBe(0);
    expect(nextTriggerIndex("ArrowUp", 0, 3)).toBe(2);
    expect(nextTriggerIndex("Home", 2, 3)).toBe(0);
    expect(nextTriggerIndex("End", 0, 3)).toBe(2);
    expect(nextTriggerIndex("Enter", 0, 3)).toBe(-1);
    expect(nextTriggerIndex("ArrowDown", 0, 0)).toBe(-1);
  });
});

describe("Accordion links per question", () => {
  it("builds stable, URL-safe, unique ids from the question text", () => {
    expect(faqAnchorIds(FAQS)).toEqual(["faq-when-do-i-pay", "faq-can-i-cancel", "faq-is-pickup-included"]);
    expect(faqAnchorIds([{ q: "Café & tips?", a: "" }], "help")).toEqual(["help-cafe-tips"]);
    expect(faqAnchorIds([{ q: "Same", a: "" }, { q: "Same", a: "" }])).toEqual(["faq-same", "faq-same-2"]);
    expect(faqAnchorIds([{ q: "؟", a: "" }])).toEqual(["faq-1"]);
  });

  it("finds the item the hash names, decoded, and -1 otherwise", () => {
    const ids = faqAnchorIds(FAQS);
    expect(faqIndexForHash("#faq-can-i-cancel", ids)).toBe(1);
    expect(faqIndexForHash("faq-is-pickup-included", ids)).toBe(2);
    expect(faqIndexForHash("#faq%2Dcan%2Di%2Dcancel", ids)).toBe(1);
    expect(faqIndexForHash("", ids)).toBe(-1);
    expect(faqIndexForHash("#", ids)).toBe(-1);
    expect(faqIndexForHash("#elsewhere", ids)).toBe(-1);
    expect(faqIndexForHash("#%E0%A4%A", ids)).toBe(-1);
  });

  it("linkable: each item carries its id and a named link to it", () => {
    const html = render({ linkable: true, idPrefix: "visa" });
    for (const id of faqAnchorIds(FAQS, "visa")) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`href="#${id}"`);
    }
    expect(html).toContain('aria-label="Link to this question: Can I cancel?"');
    expect(count(html, /<a [^>]*class="[^"]*w-11/g)).toBe(FAQS.length);
  });

  it("without linkable: no ids from the text and no links (today's pages unchanged)", () => {
    const html = render({});
    expect(html).not.toContain('id="faq-');
    expect(html).not.toContain('href="#');
  });

  it("opens the item named in the hash, on load and on hashchange", () => {
    expect(code).toContain("faqIndexForHash(window.location.hash, ids)");
    expect(code).toContain('addEventListener("hashchange", fromHash)');
    expect(code).toContain('removeEventListener("hashchange", fromHash)');
  });
});

describe("Accordion props kept for today's callers", () => {
  it("keeps items, defaultOpen, className and onToggle", () => {
    for (const prop of ["items", "defaultOpen", "className", "onToggle", "linkable", "idPrefix", "headingLevel"]) {
      expect(code).toMatch(new RegExp(`\\b${prop}\\??:`));
    }
    expect(code).toContain("defaultOpen = 0");
  });
});
