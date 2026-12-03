import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COUNTRIES } from "@/components/checkout/phone-input";
import { orderCountries, PhoneField, type PhoneFieldProps } from "../phone-field";

/**
 * PhoneField (frontend review 140, Batch 2 B2-2; preview C10): a wrapper over
 * the imported Phone Input (no fork). Pins the visible label tied to the
 * number input (and matching its accessible name), the hint and error wiring,
 * the "(optional)" mark, UAE and India first, and 16px text in a 48px field.
 */

function render(over: Partial<PhoneFieldProps> = {}): string {
  return renderToStaticMarkup(h(PhoneField, { id: "phone", label: "Mobile number", required: true, value: "", ...over }));
}

describe("PhoneField", () => {
  it("labels the number input above it, and its accessible name is the label", () => {
    const html = render();
    expect(html).toMatch(/<label[^>]*for="phone"[^>]*>Mobile number<\/label>/);
    expect(html).toMatch(/<input[^>]*id="phone"/);
    expect(html).toMatch(/<input[^>]*aria-label="Mobile number"/);
    expect(html).toMatch(/<input[^>]*type="tel"/);
    expect(html).toMatch(/<input[^>]*autoComplete="tel-national"/i);
    expect(html.indexOf("<label")).toBeLessThan(html.indexOf("<input"));
  });

  it("ties the hint and the error to the number input, and announces the error", () => {
    const plain = render({ hint: "We reply on WhatsApp to this number." });
    expect(plain).toMatch(/<p[^>]*id="phone-hint"[^>]*>We reply on WhatsApp to this number.<\/p>/);
    expect(plain).toMatch(/<input[^>]*aria-describedby="phone-hint"/);
    expect(plain).not.toContain('role="alert"');

    const html = render({ hint: "Hint.", error: "Enter your full mobile number, without the country code." });
    expect(html).toMatch(/<div role="alert"[^>]*id="phone-error"[^>]*>.*<svg[^>]*aria-hidden="true".*Enter your full mobile number/s);
    expect(html).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<input[^>]*aria-describedby="phone-hint phone-error"/);
  });

  it("marks an optional number as (optional) and never shows a * mark", () => {
    expect(render({ required: false })).toMatch(/>Mobile number<span[^>]*> \(optional\)<\/span><\/label>/);
    expect(render({ required: true })).not.toContain("(optional)");
    expect(render({ required: true })).toMatch(/<input[^>]*required=""/);
    expect(render()).not.toMatch(/>\s*\*\s*</);
  });

  it("starts on the UAE, and on the given country when there is one", () => {
    expect(render()).toContain('aria-label="Country code: United Arab Emirates +971"');
    expect(render({ defaultCountry: "IN" })).toContain('aria-label="Country code: India +91"');
    expect(render({ countryOrder: ["IN", "AE"] })).toContain('aria-label="Country code: India +91"');
  });

  it("is a 48px field with 16px number text and the C10 focus ring", () => {
    const html = render();
    expect(html).toMatch(/<input[^>]*class="[^"]*text-base[^"]*"/);
    expect(html).not.toMatch(/<input[^>]*type="tel"[^>]*class="[^"]*text-sm/);
    expect(html).toMatch(/class="[^"]*h-12[^"]*focus-within:border-ink-900[^"]*focus-within:ring-sun-500\/40[^"]*"/);
    expect(html).not.toContain("dark:");
  });
});

describe("orderCountries", () => {
  it("puts UAE then India first and keeps every other country once, in the import's order", () => {
    const list = orderCountries(["AE", "IN"]);
    expect(list.slice(0, 2).map((c) => c.code)).toEqual(["AE", "IN"]);
    expect(list).toHaveLength(COUNTRIES.length);
    expect(new Set(list.map((c) => c.code)).size).toBe(COUNTRIES.length);
    const rest = COUNTRIES.filter((c) => c.code !== "AE" && c.code !== "IN").map((c) => c.code);
    expect(list.slice(2).map((c) => c.code)).toEqual(rest);
  });

  it("follows the order it is given", () => {
    expect(orderCountries(["in", "ae"]).slice(0, 2).map((c) => c.code)).toEqual(["IN", "AE"]);
  });
});
