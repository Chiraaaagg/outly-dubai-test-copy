import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AedAmount, DIRHAM_PATH, DIRHAM_SYMBOL_ID, DIRHAM_VIEWBOX, DirhamSign, DirhamSignDefs, PriceText } from "../dirham-sign";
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

  it("is a small inline SVG that uses the shared outline, hidden from assistive technology, never focusable", () => {
    expect(html).toBe(
      `<svg class="dirham-sign" viewBox="${DIRHAM_VIEWBOX}" fill="currentColor" aria-hidden="true" focusable="false"><use href="#${DIRHAM_SYMBOL_ID}"></use></svg>`,
    );
    expect(text(html)).toBe("");
  });

  it("paints in the text colour, never a fixed colour or a gradient", () => {
    expect(html).toContain('fill="currentColor"');
    expect(html).not.toMatch(/Gradient|#[0-9a-f]{3,6}\b|rgb\(/i);
  });

  it("the shared outline is defined once, hidden, with no fill or stroke of its own (they come from each <svg>)", () => {
    const defs = renderToStaticMarkup(h(DirhamSignDefs));
    expect(defs).toBe(
      `<svg class="dirham-sign-defs" aria-hidden="true" focusable="false"><symbol id="${DIRHAM_SYMBOL_ID}" viewBox="${DIRHAM_VIEWBOX}" overflow="visible"><path d="${DIRHAM_PATH}"></path></symbol></svg>`,
    );
  });

  it("the root layout renders the outline for every page (review 118 D7)", () => {
    const layout = readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf8");
    expect(layout.match(/<DirhamSignDefs \/>/g)).toHaveLength(1);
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
    expect(render("AED pricing")).toBe("AED pricing");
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
    // A digit must follow (review 118 D5).
    expect(aedAmountParts("AED pricing if you're here")).toBeNull();
    expect(aedAmountParts("AED NaN")).toBeNull();
    expect(aedAmountParts("AED 0.05")).toEqual({ negative: false, amount: "0.05" });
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

describe("globals.css: weight, strike-through, shared outline (review 118)", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

  /** Slope and cap of a `clamp(0px, calc((1em - 16px) * k), Npx)` stroke rule. */
  function strokeRule(selectorStart: string): { slope: number; cap: number } {
    const i = css.indexOf(selectorStart);
    expect(i, selectorStart).toBeGreaterThan(-1);
    const m = /stroke-width:\s*clamp\(0px, calc\(\(1em - 16px\) \* ([\d.]+)\), ([\d.]+)px\)/.exec(css.slice(i, i + 300))!;
    return { slope: Number(m[1]), cap: Number(m[2]) };
  }

  it("bold and semibold thicken only from 16px text, and the gap between the bars never drops under 1px", () => {
    const [, , , height] = DIRHAM_VIEWBOX.split(" ").map(Number);
    // The two bars' facing edges in the outline: 150.53 (upper bar bottom) and 183.92 (lower bar top).
    const barGap = 183.92 - 150.53;
    for (const rule of [strokeRule(":is(.font-bold,"), strokeRule(":is(.font-semibold,")]) {
      for (let px = 8; px <= 72; px += 0.5) {
        const stroke = Math.min(rule.cap, Math.max(0, (px - 16) * rule.slope));
        if (px <= 16) expect(stroke).toBe(0);
        // Cap height at its 0.68em lower bound for the two fonts (the CSS uses 1cap, 0.7em fallback).
        const gapPx = ((barGap - stroke) * 0.68 * px) / height;
        if (stroke > 0) expect(gapPx, `${px}px`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("normal and medium text inside a bold block is not thickened, and that reset comes last", () => {
    const bold = css.indexOf(":is(.font-bold,");
    const semibold = css.indexOf(":is(.font-semibold,");
    const reset = css.indexOf(":is(.font-normal, .font-medium) .dirham-sign {");
    expect(bold).toBeGreaterThan(-1);
    expect(semibold).toBeGreaterThan(bold);
    expect(reset).toBeGreaterThan(semibold);
    expect(css.slice(reset, reset + 80)).toContain("stroke-width: 0;");
  });

  it("a struck-through price draws one line across the sign and the digits", () => {
    const i = css.indexOf(":is(.line-through, s, del) .aed-amount {");
    expect(i).toBeGreaterThan(-1);
    const rule = css.slice(i, css.indexOf("}", i));
    expect(rule).toContain("display: inline-block;");
    expect(rule).toMatch(/background: linear-gradient\(currentColor, currentColor\)/);
    // A background line: kept in print.
    expect(rule).toContain("print-color-adjust: exact;");
    expect(rule).toContain("-webkit-print-color-adjust: exact;");
  });

  it("the shared outline is kept out of layout without display: none", () => {
    const i = css.indexOf(".dirham-sign-defs {");
    const rule = css.slice(i, css.indexOf("}", i));
    expect(rule).toContain("width: 0;");
    expect(rule).not.toContain("display: none");
  });
});
