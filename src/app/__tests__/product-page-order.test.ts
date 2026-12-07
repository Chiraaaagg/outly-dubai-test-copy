import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BookingStateProvider, initialBookingSelection } from "@/components/commerce/booking-state";
import {
  CHECKOUT_HOTEL_TEXT,
  HOTEL_CHECK_ID,
  HotelCheck,
  NOT_FOUND_TEXT,
  coveredText,
  hotelCheckVariantId,
} from "@/components/commerce/hotel-check";
import type { Activity } from "@/lib/types";

/**
 * Product and combo pages (frontend review 140, build plan 11 package B3-4;
 * preview P06, P09 to P12; owner decisions of 2 December 2026). The pages
 * are async server components that read the catalogue, so the order and the
 * wiring are pinned on the source; the helpers they call are tested in
 * `src/lib/__tests__` (listing-facts, section-rules) and
 * `src/components/commerce/__tests__` (booking widget, entry, bar, gallery).
 * Synthetic ids only.
 */

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
/** Source without block and line comments, so a comment that names a removed block does not count. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const PRODUCT = "src/app/activities/[slug]/page.tsx";
const COMBO = "src/app/combos/[slug]/page.tsx";

/** Positions of each marker in the source; -1 when missing. */
function positions(src: string, markers: readonly string[]): number[] {
  return markers.map((m) => src.indexOf(m));
}

describe("product page order (preview P09 to P12)", () => {
  const src = code(PRODUCT);

  it("gallery, title, facts, price, mobile entry, included, day, pickup or meeting, cancellation, good to know, FAQ, similar, sister line", () => {
    const markers = [
      "<Gallery",
      "<h1",
      "<FactsRow",
      "<PriceBlock",
      "<BookingEntry activity={publicActivity}",
      "<InclusionsSection",
      'id="itinerary"',
      'id="meeting"',
      'id="cancellation"',
      'id="good-to-know"',
      "<Accordion items={faqs} />",
      'id="related"',
      "<SisterBrandLine",
    ];
    const at = positions(src, markers);
    markers.forEach((m, i) => expect(at[i], `${m} is on the page`).toBeGreaterThan(-1));
    for (let i = 1; i < at.length; i++) expect(at[i], `${markers[i]} comes after ${markers[i - 1]}`).toBeGreaterThan(at[i - 1]);
  });

  it("the unavailable notice is the first thing after the title", () => {
    const h1 = src.indexOf("<h1");
    const notice = src.indexOf("{activity.currentlyUnavailable && (");
    expect(notice).toBeGreaterThan(h1);
    expect(notice).toBeLessThan(src.indexOf("{activity.subtitle}"));
    expect(notice).toBeLessThan(src.indexOf("<FactsRow"));
  });

  it("prints sections by the section rules", () => {
    expect(src).toContain("productSections(");
    expect(src).toContain("const stops = itineraryStops(activity.itinerary);");
    expect(src).toContain("const meeting = meetingSection(activity);");
    expect(src).toContain("{sections.itinerary && (");
    expect(src).toContain("{meeting && (");
    expect(src).toContain("{(sections.goodToKnow || sections.food) && (");
    expect(src).not.toContain("activity.itinerary.map(");
    expect(src).not.toContain("activity.pickupZones.map(");
  });

  it("the facts row's pickup action links to the hotel check", () => {
    expect(src).toMatch(/pickupAction=\{\s*hotelCheck \? \(/);
    expect(src).toContain(`href="#${HOTEL_CHECK_ID}"`);
    expect(src).toMatch(/<HotelCheck productId=\{activity\.productId\} variants=\{activity\.variants\} instant=\{activity\.fulfilmentMode === "instant"\} \/>/);
  });

  it("prints no cover claim before the pickup list is read (review S4)", () => {
    expect(src).not.toContain("We show whether it is covered before you pay.");
  });

  it("the unavailable notice keeps the inquiry (D19); the widget gets the similar link (P12)", () => {
    expect(src).toContain("Send us an inquiry");
    expect(src).toContain('similarHref={related.length > 0 ? "#related" : undefined}');
  });

  it("mounts the booking state around the whole body: host, entry, widget in the aside, bar at the end", () => {
    const host = src.indexOf("<BookingHost activity={publicActivity} initialDate={date} today={dubaiToday()}>");
    const hostEnd = src.indexOf("</BookingHost>");
    expect(host).toBeGreaterThan(-1);
    expect(host).toBeLessThan(src.indexOf("<Gallery"));
    expect(src.indexOf("<StickyBookingBar activity={publicActivity} />")).toBeGreaterThan(src.indexOf("<SisterBrandLine"));
    expect(src.indexOf("<StickyBookingBar activity={publicActivity} />")).toBeLessThan(hostEnd);
    const aside = src.indexOf("<aside");
    expect(src.indexOf("<BookingWidgetHost")).toBeGreaterThan(aside);
    expect(src).toMatch(/<BookingWidgetHost\s+activity=\{publicActivity\}\s+initialDate=\{date\}/);
    expect(src.indexOf("<BookingWidgetHost")).toBeLessThan(src.indexOf("</aside>"));
    // The slot carries id="book" in the column and in the sheet; the page does not.
    expect(src).not.toContain('id="book"');
    expect(src).not.toContain("<BookingWidget ");
  });

  it("drops the Why-book block, the WhatsApp band, the sister cards and the floating WhatsApp button", () => {
    for (const gone of ["<TrustSummary", "<WhatsAppCard", "<FloatingWhatsApp", "<WhatsAppButton", "<SisterBrandReviews", "Why book this with OUTLYY", "Still deciding?"]) {
      expect(src, gone).not.toContain(gone);
    }
  });

  it("keeps the canonical URL, the metadata builder and the JSON-LD graph", () => {
    expect(src).toContain("alternates: { canonical: `/activities/${activity.slug}` },");
    expect(src).toContain("listingMetadata(activity, { mode: activity.fulfilmentMode })");
    expect(src).toContain('"@type": "Product",');
    expect(src).toContain("mainEntity: faqs.map(");
    expect(src).toContain('"@type": "BreadcrumbList",');
  });

  it("has no kicker and no pill row", () => {
    expect(src).not.toMatch(/\bkicker=/);
    expect(src).not.toContain("<Badge");
  });
});

describe("combo page (preview P06)", () => {
  const src = code(COMBO);

  it("stays static (generateStaticParams, no force-dynamic) and passes the build's Dubai date to the booking state (review S1)", () => {
    expect(src).not.toContain("force-dynamic");
    expect(src).not.toMatch(/export const dynamic\b/);
    expect(src).toContain("export function generateStaticParams() {\n  return combos.map((c) => ({ slug: c.slug }));\n}");
    expect(src).toContain("const today = dubaiToday();");
    expect(src).toContain("<BookingHost initialDate={today} today={today}>");
  });

  it("puts host, entry, panel and bar only in the priced branch", () => {
    const notice = src.indexOf("This package is being updated");
    const host = src.indexOf("<BookingHost initialDate={today} today={today}>");
    expect(host).toBeGreaterThan(notice);
    const entry = src.indexOf("<ComboBookingEntry combo={combo}");
    const panel = src.indexOf("<ComboBookingHost combo={combo} resolution={resolution} />");
    const bar = src.indexOf("<ComboStickyBookingBar combo={combo} />");
    const hostEnd = src.indexOf("</BookingHost>");
    expect(entry).toBeGreaterThan(src.indexOf("As a package"));
    expect(panel).toBeGreaterThan(src.indexOf("<aside"));
    expect(panel).toBeLessThan(src.indexOf("</aside>"));
    expect(bar).toBeGreaterThan(panel);
    expect(hostEnd).toBeGreaterThan(bar);
    expect(src).not.toContain('id="book"');
  });

  it("one WhatsApp control: the panel's, or the button of the being-updated notice", () => {
    for (const gone of ["<TrustSummary", "<WhatsAppCard", "<FloatingWhatsApp", "Why book this with OUTLYY"]) {
      expect(src, gone).not.toContain(gone);
    }
    const buttons = src.match(/<WhatsAppButton\b/g) ?? [];
    expect(buttons).toHaveLength(1);
    expect(src.indexOf("<WhatsAppButton")).toBeLessThan(src.indexOf("<BookingHost"));
  });

  it("keeps the title and canonical URL", () => {
    expect(src).toContain("title: c.name,");
    expect(src).toContain("alternates: { canonical: `/combos/${c.slug}` },");
  });
});

/* ---------------------------------------------------------------------------
 * "Check my hotel" (preview P11): read-only disclosure on the pickup list
 * ------------------------------------------------------------------------ */

const variants = (ids: string[]) =>
  ids.map((id) => ({ id, name: `Option ${id}`, blurb: "", delta: { inr: 0, aed: 0 }, highlights: [], isPrivate: false })) as Activity["variants"];

describe("hotelCheckVariantId", () => {
  it("checks the option chosen in the booking panel", () => {
    expect(hotelCheckVariantId(variants(["shared", "private"]), "private")).toBe("private");
  });

  it("falls back to the only option, and to none when several and none is chosen", () => {
    expect(hotelCheckVariantId(variants(["shared"]))).toBe("shared");
    expect(hotelCheckVariantId(variants(["shared", "private"]))).toBeNull();
    expect(hotelCheckVariantId(variants(["shared", "private"]), "gone")).toBeNull();
    expect(hotelCheckVariantId([])).toBeNull();
  });
});

describe("HotelCheck", () => {
  const listing = { timeSlots: [], variants: variants(["shared"]) };
  const render = () =>
    renderToStaticMarkup(
      h(BookingStateProvider, { initial: initialBookingSelection(listing, "2026-12-05"), children: h(HotelCheck, { productId: "00000000-0000-4000-8000-000000000000", variants: listing.variants }) }),
    );

  it("starts closed: a 44px disclosure button named Check my hotel, its panel hidden, nothing asked yet", () => {
    const html = render();
    expect(html).toContain(`id="${HOTEL_CHECK_ID}"`);
    expect(html).toMatch(/<button type="button" aria-expanded="false" aria-controls="[^"]+"[^>]*min-h-11[^>]*>Check my hotel/);
    expect(html).toMatch(/<div id="[^"]+-panel" hidden=""/);
    expect(html).not.toContain("Your hotel");
  });

  it("says covered only for a real entry; a search with no match is not found, never not covered (review S4)", () => {
    expect(coveredText("Synthetic Hotel One")).toBe("Covered. The operator collects from Synthetic Hotel One.");
    expect(NOT_FOUND_TEXT).toBe("We can't find that hotel on the operator's list. Message us and we'll check with the operator.");
    expect(NOT_FOUND_TEXT).not.toMatch(/not covered/i);
    expect(NOT_FOUND_TEXT).not.toContain("—");
    const src = read("src/components/commerce/hotel-check.tsx");
    expect(src).not.toMatch(/Not covered/);
    // The checkout sentence and the result come only with a hotel picked from the loaded list.
    expect(src).toMatch(/\{open && chosen \? \(\s*<>\s*<p className="font-semibold text-ink-900">\{coveredText\(chosen\.name\)\}<\/p>\s*\{instant \? <p className="leading-relaxed text-ink-700">\{CHECKOUT_HOTEL_TEXT\}<\/p> : null\}/);
  });

  it("before the list is read, the instant listing's closed check says nothing about cover", () => {
    const html = renderToStaticMarkup(
      h(
        BookingStateProvider,
        {
          initial: initialBookingSelection(listing, "2026-12-05"),
          children: h(HotelCheck, { productId: "00000000-0000-4000-8000-000000000000", variants: listing.variants, instant: true }),
        },
      ),
    );
    expect(html).not.toContain(CHECKOUT_HOTEL_TEXT);
    expect(html).not.toMatch(/covered/i);
  });

  it("a click on the facts row link opens the check again (review N5)", () => {
    const src = read("src/components/commerce/hotel-check.tsx");
    expect(src).toContain("e.target.closest(`a[href=\"#${HOTEL_CHECK_ID}\"]`)");
  });

  it("is read-only: it neither writes the cart nor sends the hotel anywhere", () => {
    const src = read("src/components/commerce/hotel-check.tsx");
    expect(src).not.toMatch(/addToCart|useCart|localStorage|sessionStorage|method: "POST"/);
    expect(src).toContain("fetchPickupHotels(productId, variantId)");
  });
});
