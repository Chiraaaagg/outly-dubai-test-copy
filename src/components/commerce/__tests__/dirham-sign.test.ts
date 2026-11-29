import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AedAmount, DIRHAM_PATH, DIRHAM_VIEWBOX, DirhamSign, PriceText } from "../dirham-sign";
import { Amount } from "../price";
import { aedAmountParts, allDisplays, formatIn, priceInDisplay, usdFromAed } from "@/lib/currency";

/**
 * The Dirham sign in place of "AED" in prices on screen (owner decision,
 * record 117). Plain-text formatters are unchanged; the sign is decorative to
 * assistive technology and "AED" stays as screen-reader text, so the
 * accessible name and `textContent` still read "AED 1,234". Synthetic figures.
 */

/** What a screen reader and `textContent` get: tags dropped (the sign has no text). */
function text(html: string): string {
  return html.replace(/<[^>]+>/g, "");
}

describe("DirhamSign", () => {
  const html = renderToStaticMarkup(h(DirhamSign));

  it("is one inline SVG path, hidden from assistive technology and never focusable", () => {
    expect(html.startsWith('<svg class="dirham-sign"')).toBe(true);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html.match(/<path /g)).toHaveLength(1);
    expect(text(html)).toBe("");
  });

  it("paints in the text colour, never a fixed colour or a gradient", () => {
    expect(html).toContain('fill="currentColor"');
    expect(html).not.toMatch(/Gradient|#[0-9a-f]{3,6}\b|rgb\(/i);
  });

  it("keeps the published outline's proportions, every point inside the viewBox", () => {
    const [, , w, hgt] = DIRHAM_VIEWBOX.split(" ").map(Number);
    expect(w / hgt).toBeCloseTo(1.15, 2);
    expect(DIRHAM_PATH).toMatch(/^M[\d. MLCZ]+$/);
    const nums = DIRHAM_PATH.match(/\d+(?:\.\d+)?/g)!.map(Number);
    const xs = nums.filter((_, i) => i % 2 === 0);
    const ys = nums.filter((_, i) => i % 2 === 1);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(w);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(hgt);
    // The "D" and its counters: one outer outline, three counters (between and outside the two bars).
    expect(DIRHAM_PATH.match(/M/g)).toHaveLength(4);
  });
});

describe("AedAmount", () => {
  it("puts the sign directly before the number, with AED for screen readers", () => {
    const html = renderToStaticMarkup(h(AedAmount, { amount: "1,234" }));
    expect(html).toMatch(/^<span class="aed-amount"><svg class="dirham-sign"[^>]*>.*<\/svg><span class="sr-only">AED <\/span>1,234<\/span>$/);
    expect(text(html)).toBe("AED 1,234");
  });

  it("keeps a minus sign before the Dirham sign, as Intl prints it", () => {
    const html = renderToStaticMarkup(h(AedAmount, { amount: "50.00", negative: true }));
    expect(html).toContain('<span class="aed-amount">-<svg class="dirham-sign"');
    expect(text(html)).toBe("-AED 50.00");
  });
});

describe("PriceText", () => {
  const render = (t: string) => renderToStaticMarkup(h(PriceText, { text: t }));

  it("shows the Dirham sign for every dirham format the app prints, the number unchanged", () => {
    for (const t of [formatIn(1234, "AED"), "AED 560.50", "AED 229.00", "-AED 28.00"]) {
      const html = render(t);
      expect(html, t).toContain('class="dirham-sign"');
      expect(text(html).replace(/\s+/g, " "), t).toBe(t.replace(/\s+/g, " "));
    }
    // The visible number is exactly the formatter's.
    expect(render(formatIn(1234567, "AED"))).toContain('<span class="sr-only">AED </span>1,234,567</span>');
    expect(render(new Intl.NumberFormat("en-GB", { style: "currency", currency: "AED", minimumFractionDigits: 2 }).format(1320))).toContain(
      '<span class="sr-only">AED </span>1,320.00</span>',
    );
  });

  it("leaves rupees, dollars and words as the text they are", () => {
    expect(render(formatIn(5800, "INR"))).toBe("₹5,800");
    expect(render(formatIn(68, "USD"))).toBe("$68");
    expect(render("INR 14,000.00")).toBe("INR 14,000.00");
    expect(render("Free")).toBe("Free");
    // "AED" not followed by an amount is not a price.
    expect(render("Charged in AED")).toBe("Charged in AED");
  });
});

describe("plain-text formatters stay plain (emails, PDFs, JSON-LD, analytics, aria-labels)", () => {
  it("formatIn, priceInDisplay and allDisplays still print 'AED 1,234'", () => {
    expect(formatIn(1234, "AED")).toBe("AED 1,234");
    expect(priceInDisplay({ inr: 29000, aed: 1234 }, "AED")).toBe("AED 1,234");
    expect(allDisplays({ inr: 5800, aed: 249 }).AED).toBe("AED 249");
  });

  it("aedAmountParts splits only dirham amounts", () => {
    expect(aedAmountParts("AED 1,234")).toEqual({ negative: false, amount: "1,234" });
    expect(aedAmountParts("-AED 50.00")).toEqual({ negative: true, amount: "50.00" });
    expect(aedAmountParts("₹5,800")).toBeNull();
    expect(aedAmountParts("AED")).toBeNull();
    expect(aedAmountParts("Charged in AED 5")).toBeNull();
  });
});

describe("<Amount> (static prices)", () => {
  it("ships the three renderings; the dirham one shows the sign and reads AED", () => {
    const html = renderToStaticMarkup(h(Amount, { money: { inr: 5800, aed: 249 } }));
    expect(html).toContain('<span class="ccy-v ccy-inr">₹5,800</span>');
    expect(html).toContain(`<span class="ccy-v ccy-usd">$${usdFromAed(249)}</span>`);
    const aed = html.match(/<span class="ccy-v ccy-aed">(.*?)<\/span><span class="ccy-v ccy-usd">/)![1];
    expect(aed).toContain('class="dirham-sign"');
    expect(text(aed)).toBe("AED 249");
  });
});
