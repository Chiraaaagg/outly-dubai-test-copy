import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookingSnapshot } from "../booking-state";
import type { Activity, Combo } from "@/lib/types";

/**
 * Sticky booking bar and mobile booking entry (frontend review 140, preview
 * C7 and P09 to P12, package B3-3; owner decision D-9). The bar reads the
 * widget's snapshot and never computes a price; one button by listing mode
 * that opens the booking sheet; hidden and inert while an in-page action is
 * on screen; no WhatsApp button. Server render (node, no DOM) and pure
 * helpers. Synthetic listing.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { ASK_US_TEXT, NOT_BOOKABLE_TEXT, ComboStickyBookingBar, StickyBookingBar, barSummary, barVisible, bookingActionLabel, listingBookable } = await import("../sticky-booking-bar");
const { BookingEntry, ComboBookingEntry } = await import("../booking-entry");
const { BookingHost } = await import("../booking-widget-host");

const listing = (over: Partial<Activity> = {}): Activity =>
  ({
    slug: "synthetic-frame",
    title: "Synthetic frame",
    fulfilmentMode: "instant",
    quoteOnly: false,
    confirmation: "manual",
    price: { adult: { inr: 1200, aed: 55 } },
    variants: [],
    addOns: [],
    timeSlots: ["10:00"],
    freeCancellationHours: 0,
    durationMinutes: 60,
    images: [],
    ...over,
  }) as unknown as Activity;

const snap = (over: Partial<BookingSnapshot> = {}): BookingSnapshot => ({
  chosen: false,
  dateLabel: "Sat 5 Dec",
  guestsLabel: "2 guests",
  total: { inr: 2400, aed: 110 },
  cta: { label: "Book now", disabled: false },
  bookable: true,
  ...over,
});

const inHost = (child: ReturnType<typeof h>, activity?: Activity) => renderToStaticMarkup(h(BookingHost, { activity, children: child }));

describe("bookingActionLabel (C7)", () => {
  it("one label per listing mode", () => {
    expect(bookingActionLabel("instant")).toBe("Book now");
    expect(bookingActionLabel("inquiry")).toBe("Check availability");
    expect(bookingActionLabel("instant", { quoteOnly: true })).toBe("Request a quote");
    expect(bookingActionLabel("inquiry", { quoteOnly: true })).toBe("Request a quote");
  });
});

describe("barSummary", () => {
  it("before the widget publishes, or before a choice: the listing's price", () => {
    expect(barSummary(null)).toEqual({ kind: "before" });
    expect(barSummary(snap())).toEqual({ kind: "before" });
  });

  it("after a choice: the date and guests over the widget's total", () => {
    expect(barSummary(snap({ chosen: true }))).toEqual({ kind: "selection", line: "Sat 5 Dec · 2 guests", total: { inr: 2400, aed: 110 } });
    expect(barSummary(snap({ chosen: true, total: null }))).toEqual({ kind: "selection", line: "Sat 5 Dec · 2 guests", total: null });
    expect(barSummary(snap({ chosen: true, dateLabel: null }))).toEqual({ kind: "selection", line: "2 guests", total: { inr: 2400, aed: 110 } });
  });

  it("a listing that cannot be booked online says so, chosen or not", () => {
    expect(barSummary(snap({ bookable: false }))).toEqual({ kind: "unbookable" });
    expect(barSummary(snap({ bookable: false, chosen: true }))).toEqual({ kind: "unbookable" });
    expect(NOT_BOOKABLE_TEXT).toBe("Not bookable right now");
    expect(ASK_US_TEXT).toBe("Ask us");
  });
});

describe("bookable before the widget publishes (Batch 3 review S7)", () => {
  it("listingBookable: from the listing's fields, the rule the widget publishes", () => {
    expect(listingBookable(listing())).toBe(true);
    expect(listingBookable(listing({ price: { adult: { inr: 0, aed: 0 } } }))).toBe(false);
    expect(listingBookable(listing({ fulfilmentMode: "inquiry", price: { adult: { inr: 0, aed: 0 } } }))).toBe(true);
    // D19: a currently unavailable listing stays an inquiry listing; its inquiry action stays.
    expect(listingBookable(listing({ fulfilmentMode: "inquiry", currentlyUnavailable: true }))).toBe(true);
    expect(listingBookable(listing({ quoteOnly: true, price: { adult: { inr: 0, aed: 0 } } }))).toBe(true);
  });

  it("barSummary: with no snapshot the listing's value decides; a snapshot decides once published", () => {
    expect(barSummary(null, false)).toEqual({ kind: "unbookable" });
    expect(barSummary(null, true)).toEqual({ kind: "before" });
    expect(barSummary(snap(), false)).toEqual({ kind: "before" });
    expect(barSummary(snap({ bookable: false }), true)).toEqual({ kind: "unbookable" });
  });

  it("the server HTML of the bar and the entry never says Book now for a listing that cannot be booked online", () => {
    for (const activity of [listing({ price: { adult: { inr: 0, aed: 0 } } })]) {
      const bar = inHost(h(StickyBookingBar, { activity }), activity);
      expect(bar).toContain(NOT_BOOKABLE_TEXT);
      expect(bar).toContain(`>${ASK_US_TEXT}<`);
      expect(bar).not.toContain(">Book now<");
      const entry = inHost(h(BookingEntry, { activity }), activity);
      expect(entry).toContain(`>${ASK_US_TEXT}<`);
      expect(entry).not.toContain(">Book now<");
      expect(entry).not.toContain("More dates");
    }
  });
});

describe("currently unavailable (D19): the entry and the bar keep the inquiry action", () => {
  it("Check availability, never Not bookable right now", () => {
    const activity = listing({ fulfilmentMode: "inquiry", currentlyUnavailable: true });
    const bar = inHost(h(StickyBookingBar, { activity }), activity);
    expect(bar).toContain(">Check availability<");
    expect(bar).not.toContain(NOT_BOOKABLE_TEXT);
    const entry = inHost(h(BookingEntry, { activity }), activity);
    expect(entry).toContain(">Check availability<");
  });
});

describe("barVisible", () => {
  it("hidden while an in-page action is on screen or the sheet is open", () => {
    expect(barVisible(false, false)).toBe(true);
    expect(barVisible(true, false)).toBe(false);
    expect(barVisible(false, true)).toBe(false);
    expect(barVisible(true, true)).toBe(false);
  });
});

describe("StickyBookingBar", () => {
  it("starts hidden and inert (the in-page action counts as on screen until observed), phones only", () => {
    const html = inHost(h(StickyBookingBar, { activity: listing() }), listing());
    expect(html).toContain('data-visible="false"');
    expect(html).toMatch(/\binert=""/);
    expect(html).toContain("lg:hidden");
    expect(html).toContain('aria-label="Book this experience"');
  });

  it("before a choice: the listing's price and one button that opens the sheet; no WhatsApp", () => {
    const html = inHost(h(StickyBookingBar, { activity: listing() }), listing());
    expect(html).toContain("per adult");
    expect(html).toContain(">Book now<");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toMatch(/WhatsApp/);
    expect((html.match(/<button/g) ?? []).length).toBe(1);
  });

  it("from on a listing with options; Check availability on inquiry; Price on request with no price", () => {
    const many = listing({ variants: [{ id: "a" }, { id: "b" }] as Activity["variants"] });
    expect(inHost(h(StickyBookingBar, { activity: many }), many)).toMatch(/from /);
    const inquiry = listing({ fulfilmentMode: "inquiry" });
    expect(inHost(h(StickyBookingBar, { activity: inquiry }), inquiry)).toContain(">Check availability<");
    const onRequest = listing({ quoteOnly: true, price: { adult: { inr: 0, aed: 0 } } });
    const html = inHost(h(StickyBookingBar, { activity: onRequest }), onRequest);
    expect(html).toContain("Price on request");
    expect(html).toContain(">Request a quote<");
  });

  it("combo bar: package price and the mode's button", () => {
    const combo = { bundlePrice: { inr: 8000, aed: 369 }, fulfilmentMode: "inquiry" } as Pick<Combo, "bundlePrice" | "fulfilmentMode">;
    const html = inHost(h(ComboStickyBookingBar, { combo }));
    expect(html).toContain('aria-label="Book this package"');
    expect(html).toMatch(/from/);
    // The bundle price is per adult (review N3).
    expect(html).toContain("per adult");
    expect(html).toContain(">Check availability<");
  });

  it("source: reads the snapshot, opens the sheet, computes no price", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/sticky-booking-bar.tsx"), "utf8");
    expect(src).toContain("useBookingSnapshot()");
    // Focus the clicked button first, so the sheet returns focus to it (review N6).
    expect(src).toMatch(/e\.currentTarget\.focus\(\);\s*sheet\.openSheet\(\);/);
    expect(src).not.toMatch(/computeBreakdown|optionPriceLabel|scaleMoney|WhatsAppButton/);
  });
});

describe("BookingEntry (mobile, after the price)", () => {
  it("date strip of five days with More dates, the guests row, one action; phones only", () => {
    const html = inHost(h(BookingEntry, { activity: listing() }), listing());
    expect(html).toContain("lg:hidden");
    expect(html).toContain("Visit date");
    expect(html).toContain("More dates");
    // Five day chips and the More dates button carry aria-pressed.
    expect((html.match(/aria-pressed=/g) ?? []).length).toBe(6);
    expect(html).toContain("2 adults");
    expect(html).toContain(">Book now<");
    expect(html).not.toMatch(/WhatsApp/);
  });

  it("quote only: just Request a quote", () => {
    const quote = listing({ quoteOnly: true });
    const html = inHost(h(BookingEntry, { activity: quote }), quote);
    expect(html).toContain(">Request a quote<");
    expect(html).not.toContain("More dates");
  });

  it("combo entry: first activity date and the mode's action", () => {
    const html = inHost(h(ComboBookingEntry, { combo: { fulfilmentMode: "instant" } }));
    expect(html).toContain("First activity date");
    expect(html).toContain(">Book now<");
  });

  it("source: opens the sheet and never adds to the cart", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/booking-entry.tsx"), "utf8");
    expect(src).toMatch(/e\.currentTarget\.focus\(\);\s*openSheet\(\);/);
    expect(src).toContain("onClick={openFrom}");
    expect(src).not.toMatch(/addToCart|computeBreakdown|fetchStartTimes|router\.push/);
  });
});
