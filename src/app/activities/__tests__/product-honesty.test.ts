import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The product page, the combo page and the booking widget say only what
 * their fields say (frontend review 140, build plan 07 B1-3: FR-1, FR-2,
 * FR-6, FR-11 to FR-14). The pages are async server components that read the
 * catalogue, so they are pinned on the source; the helpers they call are
 * tested in `src/lib/__tests__`.
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
/** Source without block and line comments, so a comment that names an old claim does not count. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const PRODUCT = "src/app/activities/[slug]/page.tsx";
const COMBO = "src/app/combos/[slug]/page.tsx";
const WIDGET = "src/components/commerce/booking-widget.tsx";
const COMBO_BOOKING = "src/components/commerce/combo-booking.tsx";
// B3-3: the sticky bar moved out of the widget file (booking-widget.tsx re-exports it).
const STICKY_BAR = "src/components/commerce/sticky-booking-bar.tsx";

describe("product page metadata", () => {
  it("is built by listingMetadata from the page's fields, never the supplier SEO fields", () => {
    const src = code(PRODUCT);
    expect(src).toContain("listingMetadata(");
    expect(src).not.toMatch(/\.seo\./);
    expect(src).not.toMatch(/keywords:/);
  });
});

describe("product page claims", () => {
  it("renders no verified-supplier or bestseller badge and no reply-time figure", () => {
    const src = code(PRODUCT);
    expect(src).not.toContain("VerifiedSupplierBadge");
    expect(src).not.toContain("BestsellerBadge");
    expect(src).not.toMatch(/~30 min|within 2 hours|30 minutes/);
    expect(src).not.toMatch(/refund the booking in full|scorecard/);
  });

  // B3-4: the badges and pills gave way to the facts row (preview C5). Confirmation and cancellation come from
  // listingFacts, which shows "Instant confirmation" only where isInstantConfirmation says so and states an
  // open-dated ticket as non-refundable (src/lib/__tests__/listing-facts.test.ts).
  it("states confirmation and cancellation through listingFacts in the facts row, with no badge or pill", () => {
    const src = code(PRODUCT);
    expect(src).toContain("const facts = listingFacts(activity);");
    expect(src).toContain("<FactsRow");
    expect(src).not.toMatch(/<(Instant|ConfirmFirst|FreeCancellation|Veg|SeniorFriendly|Private)Badge\b|<Badge\b/);
    expect(src).not.toContain('from "@/components/ui/badge"');
    // An open-dated ticket's terms replace the policy sentence.
    expect(src).toMatch(/openDatedTicket \? \(\s*<TicketTerms/);
  });

  it("prices through priceDisplayFor on the one PriceBlock (main column, every width)", () => {
    const src = code(PRODUCT);
    expect(src).toContain('priceDisplayFor(activity, { surface: "page" })');
    const blocks = src.match(/<PriceBlock\b[^>]*>/g) ?? [];
    expect(blocks).toHaveLength(1);
    for (const b of blocks) expect(b).toContain("display={priceDisplay}");
  });

  it("states cancellation from cancellationSummary, with the self-service line only when allowed", () => {
    const src = code(PRODUCT);
    expect(src).toContain("cancellationSummary(activity, activity.fulfilmentMode)");
    expect(src).toContain("{cancellation.selfService && (");
    expect(src).not.toContain("{activity.cancellationPolicy}");
    expect(src).not.toMatch(/\{" "\}\s*,/);
  });

  it("makes no behavioural cross-sell claim and offers only packages that resolve", () => {
    const src = code(PRODUCT);
    expect(src).not.toMatch(/Frequently booked together|usually add|Bundle and save/);
    expect(src).toContain('title="Goes well with this"');
    expect(src).toContain('title="Also sold as a package"');
    expect(src).toMatch(/comboSavings\(combo, comboParts\)/);
    expect(src).toMatch(/resolution\.state !== "incomplete"/);
  });

  it("feeds the FAQ accordion and the FAQPage JSON-LD from the same filtered list", () => {
    const src = code(PRODUCT);
    expect(src).toContain("const faqs = customerSafeFaqs(activity.faqs);");
    expect(src).toContain("<Accordion items={faqs} />");
    expect(src).toContain("mainEntity: faqs.map(");
    expect(src).not.toMatch(/activity\.faqs\.(length|map)/);
  });

  // B3-4: the "Why book this with OUTLYY" block (TrustSummary) is removed from the product page.
  it("has no Why book this with OUTLYY block", () => {
    const src = code(PRODUCT);
    expect(src).not.toContain("<TrustSummary");
    expect(src).not.toContain("Why book this with OUTLYY");
  });
});

describe("combo page", () => {
  it("computes the saving with comboSavings and never renders the stored comparison figure", () => {
    const src = code(COMBO);
    expect(src).toContain("comboSavings(combo, included)");
    expect(src).not.toContain("separatePrice");
    expect(src).not.toContain("line-through");
    expect(src).not.toContain("₹");
    expect(src).not.toMatch(/named coordinator|Check the maths/);
  });

  it("shows no price, table or booking panel while the package is incomplete", () => {
    const src = code(COMBO);
    const split = src.indexOf('resolution.state === "incomplete" ? (');
    expect(split).toBeGreaterThan(-1);
    expect(src).toContain("This package is being updated. Message us and we&apos;ll price these together for your date.");
    // The price table and the booking panel sit only in the priced branch, after the incomplete one.
    expect(src.indexOf("<ComboBooking")).toBeGreaterThan(src.indexOf("This package is being updated"));
    expect(src.indexOf("The maths")).toBeGreaterThan(src.indexOf("This package is being updated"));
  });

  it("says You save only for a computed saving", () => {
    const src = code(COMBO);
    for (const m of src.matchAll(/You save/g)) {
      const before = src.slice(Math.max(0, (m.index ?? 0) - 200), m.index);
      expect(before).toContain('resolution.state === "saving"');
    }
  });

  it("titles the page with the combo name and puts no rupee or saving in the metadata unless computed", () => {
    const src = code(COMBO);
    expect(src).toContain("title: c.name,");
    expect(src).toMatch(/resolution\.state === "saving"\s*\?\s*` \$\{priceInDisplay\(resolution\.saving, "AED"\)\}/);
  });
});

describe("booking widget labels", () => {
  it("shows no unsourced saving, named coordinator or full payment-mark wall", () => {
    const src = code(WIDGET);
    expect(src).not.toMatch(/You save|named coordinator/);
    expect(src).not.toContain("breakdown.savings");
    for (const m of src.match(/<PaymentMethods\b[^>]*>/g) ?? []) expect(m).toContain("methods={CARD_METHODS}");
    expect(src).toContain("You pay by card on Stripe&apos;s page. Nothing is charged before you confirm.");
    expect(src).toContain("{PRICE_NOTE.inquiry}");
  });

  it("prices the quote-only header and the sticky bar through priceDisplayFor", () => {
    const src = code(WIDGET);
    expect(src).toContain('priceDisplayFor(activity, { surface: "page" })');
    expect(code(STICKY_BAR)).toContain('priceDisplayFor(activity, { surface: "page" })');
    expect(src).toContain("Price on request");
    expect(src).not.toMatch(/priceIn\(activity\.price\.adult/);
  });

  it("shows no Book now and no card line beside Price on request on an instant listing (FR-1)", () => {
    const src = code(WIDGET);
    expect(src).toContain('from "@/lib/catalog/price-display"');
    expect(src).toMatch(/noOnlineBooking = !inquiryMode && !bookableOnline\(activity\)/);
    // D19: a currently unavailable listing keeps its inquiry button; only a listing with no price is ask-us only.
    expect(src).toContain("const askOnly = noOnlineBooking;");
    // The sticky bar reads the widget's snapshot: not bookable online shows "Not bookable right now" and "Ask us".
    // The widget publishes the rule the bar and the entry read from the fields before it publishes (review S7).
    expect(src).toContain("bookable: listingBookable(activity),");
    expect(code(STICKY_BAR)).toContain("return a.fulfilmentMode !== \"instant\" || bookableOnline(a);");
    expect(code(STICKY_BAR)).toContain('summary.kind === "unbookable" ? ASK_US_TEXT : actionLabel');
    // The primary button and the Stripe line each sit behind the gate.
    expect(src).toMatch(/\{!askOnly && \(\s*<Button[\s\S]{0,500}?\{cta\.primary\}/);
    expect(src).toMatch(/askOnly \? null : inquiryMode \? \(\s*<ResponsePromise \/>\s*\) : \(\s*<div[\s\S]{0,300}?You pay by card on Stripe&apos;s page/);
    // An inquiry listing with no price shown drops the "Indicative" note.
    expect(src).toMatch(/priceOnRequest \? null : <p className="pt-1">\{PRICE_NOTE\.inquiry\}<\/p>/);
  });

  it("leaves the add-to-cart path untouched", () => {
    const src = code(WIDGET);
    expect(src).toContain("computeBreakdown(activity, shownPax, variantId, addOnIds)");
    expect(src).toContain("addToCart(item);");
    expect(src).toContain("router.push(cta.route);");
  });
});

describe("combo booking panel", () => {
  it("reads the saving from the resolution, never from the stored comparison figure", () => {
    const src = code(COMBO_BOOKING);
    expect(src).not.toContain("separatePrice");
    expect(src).not.toContain("line-through");
    expect(src).toContain('resolution.state === "saving"');
  });
});
