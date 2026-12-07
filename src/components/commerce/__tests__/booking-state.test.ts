import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BookingStateProvider,
  bookingDateLabel,
  bookingGuestsLabel,
  initialBookingSelection,
  mergeSelection,
  staleDateBump,
  useBookingSelection,
  useDubaiToday,
  useBookingSheet,
  useBookingSnapshot,
  usePublishBooking,
  useWidgetInView,
  type BookingSelection,
} from "../booking-state";
import type { Variant } from "@/lib/types";
import { EMPTY_PAX } from "@/lib/utils";

/**
 * Shared booking state (frontend review 140, build plan 11 §1.3, package
 * B3-0). Server render only (node, no DOM): the provider's initial values,
 * the hooks' behaviour outside it, and the pure helpers. Synthetic data.
 */

const variant = (id: string, over: Partial<Variant> = {}): Variant => ({
  id,
  name: id,
  blurb: "",
  delta: { inr: 0, aed: 0 },
  highlights: [],
  isPrivate: false,
  ...over,
});

const LISTING = { timeSlots: ["15:00", "16:00"], variants: [variant("shared"), variant("premium", { recommended: true })] };

function Probe() {
  const [selection] = useBookingSelection();
  const snapshot = useBookingSnapshot();
  const sheet = useBookingSheet();
  const { inView } = useWidgetInView();
  return h("pre", null, JSON.stringify({ selection, snapshot, open: sheet.open, inView }));
}

function OutsideProbe() {
  const snapshot = useBookingSnapshot();
  const sheet = useBookingSheet();
  const view = useWidgetInView();
  const publish = usePublishBooking();
  publish({ chosen: true, dateLabel: null, guestsLabel: null, total: null, cta: { label: "x", disabled: false }, bookable: true });
  sheet.openSheet();
  view.ref(null);
  return h("pre", null, JSON.stringify({ snapshot, open: sheet.open, inView: view.inView }));
}

function TodayProbe() {
  return h("pre", null, JSON.stringify({ today: useDubaiToday() }));
}

const read = (html: string) => JSON.parse(html.replace(/^<pre>|<\/pre>$/g, "").replace(/&quot;/g, '"'));

describe("initialBookingSelection: the widget's initial values today", () => {
  it("page date, first stored time, two adults, the recommended option, no extras", () => {
    expect(initialBookingSelection(LISTING, "2026-12-05")).toEqual({
      date: "2026-12-05",
      time: "15:00",
      pax: EMPTY_PAX,
      variantId: "premium",
      addOnIds: [],
    });
  });

  it("without a page date it is Dubai today, even at 21:00 UTC (already the next day in Dubai)", () => {
    expect(initialBookingSelection(LISTING, undefined, new Date("2026-12-04T21:00:00Z")).date).toBe("2026-12-05");
  });

  it("first option when none is recommended; none when the listing has no options", () => {
    expect(initialBookingSelection({ timeSlots: [], variants: [variant("a"), variant("b")] }).variantId).toBe("a");
    const bare = initialBookingSelection({ timeSlots: [], variants: [] });
    expect(bare.variantId).toBeUndefined();
    expect(bare.time).toBeUndefined();
  });
});

describe("mergeSelection", () => {
  const base: BookingSelection = { date: "2026-12-05", time: "15:00", pax: EMPTY_PAX, variantId: "shared", addOnIds: [] };

  it("replaces only the keys in the patch", () => {
    expect(mergeSelection(base, { date: "2026-12-06" })).toEqual({ ...base, date: "2026-12-06" });
  });

  it("an explicit undefined clears the time", () => {
    expect(mergeSelection(base, { time: undefined }).time).toBeUndefined();
  });

  it("returns the same object when nothing changes", () => {
    expect(mergeSelection(base, { date: base.date, pax: base.pax })).toBe(base);
    expect(mergeSelection(base, {})).toBe(base);
  });
});

describe("labels", () => {
  it("date label is Dubai-calendar text with no locale drift", () => {
    expect(bookingDateLabel("2026-12-05")).toBe("Sat 5 Dec");
    expect(bookingDateLabel("2027-01-01")).toBe("Fri 1 Jan");
    expect(bookingDateLabel("2027-02-30")).toBeNull();
    expect(bookingDateLabel("")).toBeNull();
    expect(bookingDateLabel(undefined)).toBeNull();
  });

  it("guests label counts every guest", () => {
    expect(bookingGuestsLabel(EMPTY_PAX)).toBe("2 guests");
    expect(bookingGuestsLabel({ adult: 1, child: 0, infant: 0, senior: 0 })).toBe("1 guest");
    expect(bookingGuestsLabel({ adult: 2, child: 1, infant: 1, senior: 1 })).toBe("5 guests");
    expect(bookingGuestsLabel({ adult: 0, child: 0, infant: 0, senior: 0 })).toBeNull();
  });
});

describe("BookingStateProvider", () => {
  it("hands the initial selection to readers; no snapshot before the widget publishes; sheet closed; action assumed on screen", () => {
    const initial = initialBookingSelection(LISTING, "2026-12-05");
    const html = renderToStaticMarkup(h(BookingStateProvider, { initial, children: h(Probe) }));
    expect(read(html)).toEqual({ selection: initial, snapshot: null, open: false, inView: true });
  });

  it("useBookingSelection outside the provider throws a named error", () => {
    expect(() => renderToStaticMarkup(h(Probe))).toThrow(/useBookingSelection must be used inside <BookingStateProvider>/);
  });

  it("the read-only hooks are safe outside the provider", () => {
    expect(read(renderToStaticMarkup(h(OutsideProbe)))).toEqual({ snapshot: null, open: false, inView: true });
  });
});

describe("the Dubai date across build and hydration (Batch 3 review S1)", () => {
  it("the server render uses the page's date, so a page built on an earlier day hydrates without a mismatch", () => {
    const initial = initialBookingSelection(LISTING, "2026-11-30");
    const html = renderToStaticMarkup(h(BookingStateProvider, { initial, today: "2026-11-30", children: h(TodayProbe) }));
    expect(read(html)).toEqual({ today: "2026-11-30" });
  });

  it("outside a provider with no date it is the Dubai date at render, as before", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T21:00:00Z"));
    try {
      expect(read(renderToStaticMarkup(h(TodayProbe)))).toEqual({ today: "2026-12-03" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("staleDateBump: an untouched selection on a past server date moves to the live date", () => {
    const first = initialBookingSelection(LISTING, "2026-11-30");
    expect(staleDateBump(first, first, "2026-11-30", "2026-12-02")).toBe("2026-12-02");
  });

  it("staleDateBump: never moves a chosen or restored selection, a page-given date, or a current date", () => {
    const first = initialBookingSelection(LISTING, "2026-11-30");
    const restored = mergeSelection(first, { date: "2026-11-30", time: "16:00" });
    expect(staleDateBump(restored, first, "2026-11-30", "2026-12-02")).toBeNull();
    const linked = initialBookingSelection(LISTING, "2026-11-29");
    expect(staleDateBump(linked, linked, "2026-11-30", "2026-12-02")).toBeNull();
    expect(staleDateBump(first, first, undefined, "2026-12-02")).toBeNull();
    expect(staleDateBump(first, first, "2026-11-30", "2026-11-30")).toBeNull();
  });
});
