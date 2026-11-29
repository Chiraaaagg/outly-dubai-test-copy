import { aedAmountParts } from "@/lib/currency";
import { cn } from "@/lib/utils";

/**
 * The UAE Dirham sign (Unicode U+20C3, UAE DIRHAM SIGN), shown in place of the
 * text "AED" in prices on screen.
 *
 * ## Source
 *
 * The outline is the Central Bank of the UAE's own: the single filled path of
 * the symbol on page 4 of "The Guidelines for the National Currency Symbol
 * 'UAE Dirham'", version 1.0
 * (https://www.centralbank.ae/media/e4ebcgtb/the_guidelines_for_the_national_currency_symbol_uae_dirham_english.pdf),
 * copied point for point from the PDF's vector drawing (no tracing): moved so
 * its top-left corner is 0,0, flipped from PDF (y up) to SVG (y down) and
 * rounded to two decimals. The fill rule is the PDF's own (non-zero). Nothing
 * about the shape is redrawn: the "D", its two bars and the pointed terminals
 * are exactly as published. The CBUAE told Unicode the glyph is original and
 * needs no licence for inclusion (U+20C3); there is no 21st.dev component for
 * a glyph. How it was extracted: work record 117 (dirham symbol).
 *
 * Fonts do not carry U+20C3 yet, hence an inline SVG rather than the
 * character.
 *
 * ## Rules it follows (UAE Design System, currency symbol pattern; CBUAE
 * guideline pages 10, 11 and 22)
 *
 *   - directly before the number, always on its left (`.aed-amount` isolates
 *     the amount as left-to-right, so an RTL context cannot flip it);
 *   - the height of the digits on their baseline: `1cap` where the browser
 *     supports it, 0.7em otherwise, sized in em so it scales with the text;
 *   - `currentColor`: black, white or the text colour, never a gradient;
 *   - not superscript or subscript, never a logo, and never in place of the
 *     word "Dirhams" in an amount written in words;
 *   - weight: the published outline matches regular and medium digits; inside
 *     bold text of 16px and up a thin `currentColor` stroke thickens it
 *     (globals.css), the "minor adjustments to stroke weight" page 10 allows,
 *     never so much that the gap between the bars drops under 1px;
 *   - only before a number: never as a label on its own (the currency
 *     choosers say "AED");
 *   - struck through with the digits on a "was" price (globals.css).
 *
 * The sign is decorative to assistive technology (`aria-hidden`). Screen
 * readers hear "AED" from the visually hidden text in `<AedAmount>` instead.
 *
 * ## One outline per page (review 118 D7)
 *
 * The outline is defined once, as `<symbol id="dirham-sign">` in
 * `<DirhamSignDefs>`, rendered by the root layout (server HTML, so it is there
 * before any script and for every route, static or client). Each sign is a
 * small `<svg><use href="#dirham-sign"/></svg>`. Fill and stroke are not set
 * on the shared path, so it takes `currentColor` and the bold stroke from the
 * `<svg>` that uses it (globals.css).
 */

/** viewBox width and height: the published outline's own proportions (1.15 : 1). */
export const DIRHAM_VIEWBOX = "0 0 384.53 334.44";

/** The CBUAE outline, in viewBox units. Non-zero fill. */
export const DIRHAM_PATH =
  "M275.81 167.22C275.81 172.94 275.68 178.51 275.43 183.93L100.31 183.96L100.31 150.52L275.44 150.49C275.68 155.89 275.81 161.46 275.81 167.22ZM151.89 317.73L100.31 317.73L100.31 217.4L271.89 217.38C260.78 280.56 224.98 315.93 151.89 317.73ZM100.31 16.74L151.45 16.74C220.25 16.74 260.1 47.22 272 117.04L100.31 117.06ZM381.52 157.19L384.53 160.02L384.53 151.42C384.53 132.45 371.25 117.03 354.91 117.03L328.81 117.03C310.55 40.93 248.32 0 155.76 0C96.81 0 89.24 0 33.42 0C33.42 0 50.18 14.09 50.18 58.44L50.18 117.07L19.31 117.07C13.31 117.07 7.68 114.75 3.02 110.37L0 107.53L0 116.14C0 135.1 13.29 150.53 29.62 150.53L50.18 150.53L50.18 183.97L19.31 183.97C13.31 183.97 7.68 181.65 3.02 177.27L0 174.44L0 183.04C0 201.99 13.29 217.41 29.62 217.41L50.18 217.41L50.18 278.61C50.18 321.72 33.42 334.44 33.42 334.44L155.76 334.44C251.23 334.44 311.47 293.22 329.03 217.37L365.22 217.36C371.22 217.36 376.85 219.68 381.52 224.06L384.53 226.9L384.53 218.3C384.53 199.34 371.25 183.92 354.91 183.92L333.84 183.93C334.19 178.48 334.39 172.91 334.39 167.2C334.39 161.49 334.19 155.92 333.81 150.49L365.22 150.48C371.22 150.48 376.85 152.8 381.52 157.19Z";

/** The id of the shared outline `<DirhamSignDefs>` defines. */
export const DIRHAM_SYMBOL_ID = "dirham-sign";

/**
 * The shared outline, once per page. Rendered by the root layout only; a page
 * without it shows no sign (the hidden "AED" text still reads).
 */
export function DirhamSignDefs() {
  return (
    <svg className="dirham-sign-defs" aria-hidden="true" focusable="false">
      {/* overflow visible: the bold stroke reaches past the viewBox edge and must not be clipped. */}
      <symbol id={DIRHAM_SYMBOL_ID} viewBox={DIRHAM_VIEWBOX} overflow="visible">
        <path d={DIRHAM_PATH} />
      </symbol>
    </svg>
  );
}

/** The sign alone. Decorative: always pair it with text that says "AED" (as `<AedAmount>` does). */
export function DirhamSign({ className }: { className?: string }) {
  return (
    <svg className={cn("dirham-sign", className)} viewBox={DIRHAM_VIEWBOX} fill="currentColor" aria-hidden="true" focusable="false">
      <use href={`#${DIRHAM_SYMBOL_ID}`} />
    </svg>
  );
}

/**
 * A dirham amount on screen: the sign, then the number.
 *
 * `amount` is the number exactly as a formatter printed it ("1,234",
 * "229.00"); this component never formats. Screen readers and
 * `textContent` read "AED 1,234" from the visually hidden text, so the
 * accessible name of a button that holds a price is unchanged.
 */
export function AedAmount({ amount, negative = false, className }: { amount: string; negative?: boolean; className?: string }) {
  return (
    <span className={cn("aed-amount", className)}>
      {negative ? "-" : null}
      <DirhamSign />
      <span className="sr-only">{"AED "}</span>
      {amount}
    </span>
  );
}

/**
 * Any formatted price string, on screen.
 *
 * A dirham amount ("AED 1,234", "AED 229.00", "-AED 50.00") renders as
 * `<AedAmount>`; anything else (₹, $, "INR 560.00", "Free") renders as the
 * text it is. Keep passing the plain string (`priceIn`, `formatIn`,
 * `formatMinor`, `Intl.NumberFormat`) to attributes, toasts, analytics and
 * messages: this is for visible text only.
 */
export function PriceText({ text, className }: { text: string; className?: string }) {
  const aed = aedAmountParts(text);
  if (aed) return <AedAmount amount={aed.amount} negative={aed.negative} className={className} />;
  return className ? <span className={className}>{text}</span> : <>{text}</>;
}
