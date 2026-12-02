import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Activity, AddOn, Variant } from "@/lib/types";

/**
 * The booking widget (frontend review 140, preview C6, package B3-3): the
 * order is date, guests, option, time, extras, total, primary action, one
 * line of what happens next; options print their own price, extras their
 * unit, and no "+" difference is left. The widget reads the page's booking
 * state, so it renders inside `BookingHost`. Server render only (node, no
 * DOM; effects do not run). Synthetic listing and figures.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }) }));
// A plain anchor in place of the router-aware link: no app router is mounted in a static render.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { AppProvider } = await import("@/components/providers/app-provider");
const { BookingWidget, UNAVAILABLE_TEXT, allTimesSoldOut, soldOutReason } = await import("../booking-widget");
const { SHEET_FOOTER_CLASS } = await import("../sheet-footer");
const { BookingHost, BookingWidgetHost, bookingSheetTitle, placementFor, slotClass } = await import("../booking-widget-host");

const variant = (id: string, over: Partial<Variant> = {}): Variant => ({
  id,
  name: `Option ${id}`,
  blurb: "",
  delta: { inr: 0, aed: 0 },
  highlights: [],
  isPrivate: false,
  ...over,
});

const addOn = (id: string, over: Partial<AddOn> = {}): AddOn => ({
  id,
  name: `Extra ${id}`,
  description: "",
  price: { inr: 2000, aed: 90 },
  perPerson: true,
  category: "access",
  ...over,
});

function listing(over: Partial<Activity> = {}): Activity {
  return {
    slug: "synthetic-safari",
    title: "Synthetic safari",
    subtitle: "",
    tier: "B",
    categorySlug: "desert-safari",
    secondaryCategorySlugs: [],
    collectionSlugs: [],
    images: ["/x.jpg"],
    imageAlt: "",
    rating: 0,
    reviewCount: 0,
    bookedThisMonth: 0,
    durationMinutes: 360,
    isPrivate: false,
    pickupIncluded: false,
    pickupZones: [],
    confirmation: "manual",
    fulfilmentMode: "instant",
    freeCancellationHours: 24,
    mobileVoucher: true,
    dietary: [],
    suitability: [],
    location: "Dubai",
    meetingPoint: "",
    timeSlots: ["15:00", "16:00"],
    price: { adult: { inr: 3000, aed: 135 }, child: { inr: 2000, aed: 90 } },
    quoteOnly: false,
    inclusions: [],
    exclusions: [],
    itinerary: [],
    importantInfo: [],
    cancellationPolicy: "",
    variants: [
      variant("shared", { recommended: true }),
      variant("premium", { delta: { inr: 800, aed: 34 } }),
      variant("private", { isPrivate: true, delta: { inr: 4000, aed: 180 } }),
    ],
    addOns: [addOn("quad"), addOn("photos", { perPerson: false, price: { inr: 1000, aed: 45 } }), addOn("water", { price: { inr: 0, aed: 0 } })],
    faqs: [],
    relatedSlugs: [],
    comboSlugs: [],
    ...over,
  } as unknown as Activity;
}

const render = (activity: Activity, placement?: "column" | "sheet" | "pending") =>
  renderToStaticMarkup(
    h(AppProvider, null, h(BookingHost, { activity, children: h(BookingWidget, { activity, placement }) })),
  );

/** The inner HTML of the `<div>` that starts at `start` (counts nested divs). */
function divAt(html: string, start: number): string {
  let depth = 0;
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index);
  }
  return html.slice(start);
}

const at = (html: string, step: string) => {
  const i = html.indexOf(`data-booking-step="${step}"`);
  expect(i, step).toBeGreaterThan(-1);
  return i;
};

describe("BookingWidget order (preview C6)", () => {
  it("date, guests, option, time, extras, total, action, next line", () => {
    const html = render(listing());
    const option = html.indexOf("Choose your option");
    const extras = html.indexOf("Add extras (3)");
    expect(option).toBeGreaterThan(-1);
    expect(extras).toBeGreaterThan(-1);
    const order = [at(html, "date"), at(html, "guests"), option, at(html, "time"), extras, at(html, "total"), at(html, "action"), at(html, "next")];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("the date is labelled for the listing and has a More dates control", () => {
    expect(render(listing())).toContain("Visit date");
    expect(render(listing({ openDatedTicket: true }))).toContain("Planned visit date");
    expect(render(listing({ fulfilmentMode: "inquiry" }))).toContain("Preferred date");
    expect(render(listing())).toContain("More dates");
  });
});

describe("option and extra prices (C6, FR-32)", () => {
  it("each option shows its own price per adult; a private option the party price; never a difference", () => {
    const html = render(listing());
    expect(html).toContain("per adult");
    // Two adults by default (EMPTY_PAX).
    expect(html).toContain("for your 2 guests");
    expect(html).not.toMatch(/\+\s*<span class="ccy/);
    expect(html).not.toMatch(/ pp</);
    expect(html).not.toContain(">Included<");
  });

  it("extras show their unit, and no charge in words", () => {
    const html = render(listing());
    expect(html).toContain("per guest");
    expect(html).toContain("per booking");
    expect(html).toContain("No extra charge");
  });

  it("two extras or fewer are shown open, with their legend", () => {
    const html = render(listing({ addOns: [addOn("quad")] }));
    expect(html).not.toContain("Add extras (");
    expect(html).toContain("Optional extras");
  });
});

describe("primary action and what happens next", () => {
  it("instant: Book now, then the card line; WhatsApp as one line", () => {
    const html = render(listing());
    expect(html).toContain(">Book now<");
    expect(html).toContain("You pay by card on Stripe&#x27;s page. Nothing is charged before you confirm.");
    expect(html).toContain("Ask us on WhatsApp");
    expect(html.indexOf(">Book now<")).toBeLessThan(html.indexOf("You pay by card on Stripe"));
  });

  it("inquiry: the request action, then the reply line; no card marks", () => {
    const html = render(listing({ fulfilmentMode: "inquiry" }));
    expect(html).toContain("Request availability &amp; price");
    expect(html).toMatch(/we reply/);
    expect(html).toContain("Indicative. We confirm the final price before you pay.");
    expect(html).not.toContain("Visa");
  });

  it("instant listing with no price: Price on request, no Book now, WhatsApp is the action", () => {
    const html = render(listing({ price: { adult: { inr: 0, aed: 0 } } }));
    expect(html).toContain("Price on request");
    expect(html).not.toContain(">Book now<");
    expect(html).not.toContain("You pay by card on Stripe");
    expect(html).toMatch(/WhatsApp/);
  });
});

/** React escapes text and attribute values in static markup. */
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

describe("P12 states (review S6)", () => {
  it("currently unavailable: banner first, last known price, the inquiry button kept (D19) with Ask us about dates beside it", () => {
    const html = render(listing({ currentlyUnavailable: true, fulfilmentMode: "inquiry" }));
    expect(html).toContain(escapeHtml(UNAVAILABLE_TEXT));
    expect(html.indexOf(escapeHtml(UNAVAILABLE_TEXT))).toBeLessThan(at(html, "date"));
    expect(html).toContain("Price when last available");
    expect(html).toContain("Request availability &amp; price");
    expect(html).toContain("Ask us about dates");
    expect(html.indexOf("Request availability &amp; price")).toBeLessThan(html.indexOf("Ask us about dates"));
    expect(html).toMatch(/we reply/);
    // One WhatsApp control: the secondary button, not also the line.
    expect(html).not.toContain("Ask us on WhatsApp");
    expect(html).not.toContain("Indicative. We confirm the final price before you pay.");
  });

  it("currently unavailable: See similar experiences only when the page has them", () => {
    const activity = listing({ currentlyUnavailable: true, fulfilmentMode: "inquiry" });
    expect(render(activity)).not.toContain("See similar experiences");
    const html = renderToStaticMarkup(
      h(AppProvider, null, h(BookingHost, { activity, children: h(BookingWidget, { activity, similarHref: "#related" }) })),
    );
    expect(html).toMatch(/<a href="#related"[^>]*min-h-11[^>]*>See similar experiences<\/a>/);
  });

  it("a bookable listing has no banner and keeps its primary button", () => {
    const html = render(listing());
    expect(html).not.toContain(UNAVAILABLE_TEXT);
    expect(html).toContain(">Book now<");
  });

  it("sold out for the date: only when listed times are on screen and none can be booked", () => {
    expect(allTimesSoldOut([{ status: "sold_out" }, { status: "sold_out" }], false)).toBe(true);
    expect(allTimesSoldOut([{ status: "sold_out" }, { status: "limited" }], false)).toBe(false);
    expect(allTimesSoldOut([{ status: "sold_out" }], true)).toBe(false);
    expect(allTimesSoldOut([], false)).toBe(false);
    expect(allTimesSoldOut(null, false)).toBe(false);
  });

  it("the reason beside the disabled button names the date", () => {
    expect(soldOutReason("2026-12-05")).toBe("No start times can be booked on Sat 5 Dec.");
    expect(soldOutReason("not a date")).toBe("No start times can be booked on this date.");
  });
});

describe("placement", () => {
  it("in the page column the widget is a card; in the sheet the sheet is the surface and the action block is its footer", () => {
    const column = render(listing(), "column");
    const sheet = render(listing(), "sheet");
    expect(column).toContain("shadow-[var(--shadow-lift)]");
    expect(column).not.toContain(SHEET_FOOTER_CLASS);
    expect(sheet).not.toContain("shadow-[var(--shadow-lift)]");
    expect(sheet).toContain(SHEET_FOOTER_CLASS);
  });

  it("the sheet footer holds only the total and the action, and is sticky only with the height for it (review S2)", () => {
    expect(SHEET_FOOTER_CLASS).toContain("[@media(min-height:560px)]:sticky");
    expect(SHEET_FOOTER_CLASS).not.toMatch(/(^| )sticky( |$)/);
    const sheet = render(listing(), "sheet");
    const footer = divAt(sheet, sheet.lastIndexOf("<div", sheet.indexOf(SHEET_FOOTER_CLASS)));
    expect(footer).toContain('data-booking-step="total"');
    expect(footer).toContain('data-booking-step="action"');
    expect(footer).not.toContain('data-booking-step="next"');
    expect(footer).not.toContain("You pay by card on Stripe");
    expect(sheet).toContain("You pay by card on Stripe");
  });

  it("the width is unknown on the server: pending, shown from 1024px only, with id book", () => {
    expect(placementFor(null)).toBe("pending");
    expect(placementFor(true)).toBe("column");
    expect(placementFor(false)).toBe("sheet");
    expect(slotClass("pending")).toBe("hidden lg:block");
    expect(slotClass("column")).toBeUndefined();
    const activity = listing();
    const html = renderToStaticMarkup(
      h(AppProvider, null, h(BookingHost, { activity, children: h(BookingWidgetHost, { activity }) })),
    );
    expect(html).toMatch(/^<div id="book" class="hidden lg:block">/);
    expect(html).toContain(">Book now<");
  });

  it("names the booking sheet by listing mode", () => {
    expect(bookingSheetTitle("Dubai Frame ticket", "instant")).toBe("Book Dubai Frame ticket");
    expect(bookingSheetTitle("Private tour", "inquiry")).toBe("Check availability");
    expect(bookingSheetTitle("Private tour", "inquiry", { quoteOnly: true })).toBe("Request a quote");
  });
});

/* Source pins: "state moved, markup reordered, labels from helpers" (build plan 11, B3-3 acceptance). */
const root = process.cwd();
const code = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const WIDGET = code("src/components/commerce/booking-widget.tsx");
const COMBO = code("src/components/commerce/combo-booking.tsx");

describe("booking widget source", () => {
  it.each([
    ["booking-widget.tsx", WIDGET],
    ["combo-booking.tsx", COMBO],
  ])("%s prints no + difference label", (_name, src) => {
    expect(src).not.toMatch(/\+<PriceText|\+<Amount/);
    expect(src).not.toMatch(/" pp"/);
  });

  it("keeps the cart, route, start-times and analytics calls", () => {
    expect(WIDGET).toContain("computeBreakdown(activity, shownPax, variantId, addOnIds)");
    expect(WIDGET).toContain("toCartItem(activity, {");
    expect(WIDGET).toContain("addToCart(item);");
    expect(WIDGET).toContain("router.push(cta.route);");
    expect(WIDGET).toContain("fetchStartTimes({ productId: activity.productId!, variantId: variantId!, date }, signal)");
    expect(WIDGET).toContain("restoreLineGuests(activity, retimeItem, restoreReason, variantId)");
    for (const event of ['track("inquiry_item_added"', 'track("checkout_started"', 'track("variant_selected"', 'track("time_selected"']) {
      expect(WIDGET).toContain(event);
    }
    expect(COMBO).toContain("router.push(cta.route);");
    expect(COMBO).toContain('track(inquiryMode ? "inquiry_item_added" : "checkout_started"');
  });

  it("reads the selection from the shared booking state and labels prices from the helpers", () => {
    expect(WIDGET).toContain("useBookingSelection()");
    expect(WIDGET).toContain("usePublishBooking()");
    expect(WIDGET).toContain("optionPriceLabel(activity, v.id, shownPax)");
    expect(WIDGET).toContain("extraUnitLabel(a)");
    expect(COMBO).toContain("useBookingSelection()");
    expect(COMBO).toContain("extraUnitLabel(u)");
  });

  it("publishes the reason with the disabled state, and the same bookable rule as the entry and the bar (S6, S7)", () => {
    expect(WIDGET).toContain("cta: { label: askOnly ? \"Ask us\" : cta.primary, disabled: submitting || soldOutForDate, reason: ctaReason },");
    expect(WIDGET).toContain("bookable: listingBookable(activity),");
    expect(WIDGET).toContain("disabled={soldOutForDate}");
    expect(WIDGET).toContain("aria-describedby={soldOutForDate ? ctaReasonId : undefined}");
  });

  it("a restore with no times on screen still opens the closed sheet, and the notice has a place (S5)", () => {
    expect(WIDGET).toMatch(/if \(!el\) \{\s*if \(inSheet && !sheetOpen\) openSheet\(\);\s*setFocusTimes\(false\);/);
    expect(WIDGET).toContain("{timeNotice && !pickerTimes && !pickerLoading && activity.timeSlots.length <= 1 && !dateOnlyView?.blocked ? (");
  });

  it("keeps the StickyBookingBar import path working", () => {
    expect(WIDGET).toContain('export { StickyBookingBar } from "./sticky-booking-bar";');
  });
});
