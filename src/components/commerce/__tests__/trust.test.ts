import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WHATSAPP_HOURS_LINE } from "@/lib/claims";
import * as trust from "../trust";
import { CARD_METHODS, PaymentMethods, TrustSummary } from "../trust";

/**
 * The trust row says what the listing's mode really does (frontend review
 * 140, FR-14): an instant listing is paid by card on Stripe's page; an
 * inquiry listing is checked with the operator first. WhatsApp gives its
 * hours, never a reply time. Payment marks are only the cards Stripe takes.
 */

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'");

describe("TrustSummary by mode", () => {
  it("instant: total before paying, card on Stripe's page, cancellation terms, WhatsApp hours", () => {
    const t = text(renderToStaticMarkup(h(TrustSummary, { mode: "instant" })));
    expect(t).toContain("See your total before you pay");
    expect(t).toContain("Pay by card on Stripe's payment page");
    expect(t).toContain("Cancellation terms on this page");
    expect(t).toContain(WHATSAPP_HOURS_LINE);
    expect(t).not.toMatch(/operator/i);
  });

  it("inquiry: operator check, confirmed total before paying, cancellation terms, WhatsApp hours", () => {
    const t = text(renderToStaticMarkup(h(TrustSummary, { mode: "inquiry" })));
    expect(t).toContain("We check your date and price with the operator");
    expect(t).toContain("See the confirmed total before you pay");
    expect(t).toContain("Cancellation terms on this page");
    expect(t).toContain(WHATSAPP_HOURS_LINE);
    expect(t).not.toMatch(/Stripe/);
  });

  it.each(["instant", "inquiry"] as const)("%s: no reply time, no UPI, no unconditional free cancellation", (mode) => {
    const t = text(renderToStaticMarkup(h(TrustSummary, { mode })));
    expect(t).not.toMatch(/\d+\s?min|hours? to reply|UPI|Free cancellation/i);
  });
});

describe("PaymentMethods", () => {
  it("CARD_METHODS is the two cards Stripe takes, with no wallet or UPI mark", () => {
    expect([...CARD_METHODS]).toEqual(["Visa", "Mastercard"]);
    const t = text(renderToStaticMarkup(h(PaymentMethods, { methods: CARD_METHODS })));
    expect(t).toContain("Visa");
    expect(t).toContain("Mastercard");
    expect(t).not.toMatch(/UPI|GPay|PhonePe|Paytm|RuPay|Netbanking|EMI|Razorpay/);
  });
});

describe("trust module exports (build plan 11, B5-1)", () => {
  it("keeps TrustSummary, PaymentMethods and CARD_METHODS", () => {
    expect(typeof trust.TrustSummary).toBe("function");
    expect(typeof trust.PaymentMethods).toBe("function");
    expect(trust.CARD_METHODS).toBeDefined();
  });

  it("no longer exports the marquee, the stat strip or the icon cards", () => {
    expect(Object.keys(trust)).not.toContain("TrustMarquee");
    expect(Object.keys(trust)).not.toContain("SocialProofStrip");
    expect(Object.keys(trust)).not.toContain("WhyOutlyy");
  });

  it("the design-system page no longer uses them, and the marquee keyframes are gone (review L, B-1)", () => {
    const page = readFileSync(join(process.cwd(), "src/app/design-system/page.tsx"), "utf8");
    expect(page).not.toMatch(/TrustMarquee|WhyOutlyy/);
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).not.toMatch(/--animate-marquee|@keyframes marquee/);
  });
});
