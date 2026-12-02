import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BANNED_PHRASES, SUPPORT_HOURS_SHORT, WHATSAPP_HOURS_LINE } from "@/lib/claims";
import { STICKY_BAR_ATTR } from "@/components/ui/sticky-action-bar";
import { whatsAppUrl, type WhatsAppContext } from "@/lib/whatsapp";
import {
  FloatingWhatsApp,
  FLOATING_WHATSAPP_HIDE_CLASS,
  WhatsAppButton,
  WhatsAppCard,
  WhatsAppLine,
} from "../whatsapp";

/**
 * WhatsApp controls (frontend review 140, package F-2, contract 1.5 row 2):
 * `WhatsAppLine` is one sentence, a real link and the hours, never a reply
 * time; `FloatingWhatsApp` hides itself while a sticky bar is shown;
 * `WhatsAppCard` and `WhatsAppButton` are unchanged.
 */

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const ctx: WhatsAppContext = { intent: "general", placement: "faq" };
const source = readFileSync(join(process.cwd(), "src/components/commerce/whatsapp.tsx"), "utf8");

/** React escapes text and attribute values in static markup. */
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

describe("WhatsAppLine", () => {
  it("reads as one sentence with the hours: the preview's default", () => {
    const html = renderToStaticMarkup(h(WhatsAppLine, { context: ctx }));
    expect(text(html)).toBe(`Need a person? WhatsApp us, ${SUPPORT_HOURS_SHORT}.`);
    expect(html.startsWith("<p")).toBe(true);
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it("links to the wa.me chat with the page context, so it works without JavaScript", () => {
    const html = renderToStaticMarkup(h(WhatsAppLine, { context: ctx }));
    expect(html).toContain(`href="${escapeHtml(whatsAppUrl(ctx))}"`);
    expect(whatsAppUrl(ctx)).toMatch(/^https:\/\/wa\.me\/\d+\?text=/);
  });

  it("takes the caller's lead and link text", () => {
    const html = renderToStaticMarkup(
      h(WhatsAppLine, {
        context: { intent: "availability", placement: "attraction" },
        lead: "Tell us the date and we'll check with the operator.",
      }),
    );
    expect(text(html)).toBe(`Tell us the date and we'll check with the operator. WhatsApp us, ${SUPPORT_HOURS_SHORT}.`);
    const custom = renderToStaticMarkup(h(WhatsAppLine, { context: ctx, linkLabel: "Message us" }));
    expect(text(custom)).toContain("Message us,");
  });

  it("promises hours, never a reply time", () => {
    const t = text(renderToStaticMarkup(h(WhatsAppLine, { context: ctx })));
    for (const phrase of BANNED_PHRASES) expect(t).not.toMatch(phrase.pattern);
    expect(t).not.toMatch(/\bminutes?\b|\bhours? to reply\b/i);
  });

  it("opens the chat through openWhatsApp on click (one event, one window)", () => {
    expect(source).toMatch(/event\.preventDefault\(\);\s*openWhatsApp\(context\);/);
  });
});

describe("FloatingWhatsApp", () => {
  it("hides itself while the sticky bar marks <html>", () => {
    expect(FLOATING_WHATSAPP_HIDE_CLASS).toBe(`[html[${STICKY_BAR_ATTR}]_&]:hidden`);
    const html = renderToStaticMarkup(h(FloatingWhatsApp, { context: ctx }));
    expect(html).toContain(escapeHtml(FLOATING_WHATSAPP_HIDE_CLASS));
    const raised = renderToStaticMarkup(h(FloatingWhatsApp, { context: ctx, raised: true }));
    expect(raised).toContain(escapeHtml(FLOATING_WHATSAPP_HIDE_CLASS));
  });

  it("keeps its name for screen readers", () => {
    const html = renderToStaticMarkup(h(FloatingWhatsApp, { context: ctx }));
    expect(text(html)).toContain("Chat with us on WhatsApp");
  });
});

describe("WhatsAppCard and WhatsAppButton unchanged", () => {
  it("card prints its title, body default and the hours line", () => {
    const t = text(renderToStaticMarkup(h(WhatsAppCard, { context: ctx })));
    expect(t).toContain("Not sure? Ask a human.");
    expect(t).toContain(WHATSAPP_HOURS_LINE);
    expect(t).toContain("Chat with a Dubai expert");
  });

  it("button prints the intent's label or the caller's", () => {
    expect(text(renderToStaticMarkup(h(WhatsAppButton, { context: { intent: "activity" } })))).toContain("Ask on WhatsApp");
    expect(text(renderToStaticMarkup(h(WhatsAppButton, { context: ctx, label: "Ask us" })))).toContain("Ask us");
  });
});
