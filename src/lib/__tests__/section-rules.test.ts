import { describe, expect, it } from "vitest";
import { contentLines, itineraryStops, meetingSection, productSections } from "../catalog/section-rules";
import type { ItineraryStop } from "../types";

/**
 * Which product sections print (frontend review 140, build plan 11 §1.4,
 * package B3-0): a section with nothing to say is not printed. Synthetic data.
 */

type Input = Parameters<typeof productSections>[0];

function listing(over: Partial<Input> = {}): Input {
  return {
    inclusions: ["Hotel pickup and drop-off"],
    exclusions: ["Gratuities"],
    itinerary: [
      { time: "15:00", title: "Pickup", detail: "" },
      { time: "16:00", title: "Dunes", detail: "" },
    ],
    pickupIncluded: true,
    meetingPoint: "Your hotel lobby",
    pickupZones: ["Dubai Marina"],
    importantInfo: ["Bring a jacket"],
    mealNote: "Vegetarian buffet",
    faqs: [{ q: "Is dinner included?", a: "Yes." }],
    ...over,
  };
}

const stop = (time: string, title = "Stop"): ItineraryStop => ({ time, title, detail: "" });

describe("contentLines", () => {
  it("drops blank and whitespace-only lines and trims the rest", () => {
    expect(contentLines(["  Water ", "", "   ", "Snacks"])).toEqual(["Water", "Snacks"]);
    expect(contentLines(undefined)).toEqual([]);
  });
});

describe("itineraryStops", () => {
  it("needs at least two stops with times", () => {
    expect(itineraryStops([stop("09:00")])).toEqual([]);
    expect(itineraryStops([stop("09:00"), stop("")])).toEqual([]);
    expect(itineraryStops([stop("09:00"), stop("11:00")])).toHaveLength(2);
  });

  it("a stop without a title does not count", () => {
    expect(itineraryStops([stop("09:00"), stop("11:00", " ")])).toEqual([]);
  });
});

describe("meetingSection", () => {
  it("pickup prints, with covered areas only when listed", () => {
    expect(meetingSection({ pickupIncluded: true, meetingPoint: "Lobby", pickupZones: [] })).toEqual({ kind: "pickup", meetingPoint: "Lobby", zones: [] });
    expect(meetingSection({ pickupIncluded: true, meetingPoint: " ", pickupZones: ["Deira", ""] })).toEqual({ kind: "pickup", meetingPoint: null, zones: ["Deira"] });
  });

  it("without pickup it prints only when a meeting point is written", () => {
    expect(meetingSection({ pickupIncluded: false, meetingPoint: "Gate 4", pickupZones: [] })).toEqual({ kind: "meeting", meetingPoint: "Gate 4" });
    expect(meetingSection({ pickupIncluded: false, meetingPoint: "  ", pickupZones: ["Deira"] })).toBeNull();
  });
});

describe("productSections", () => {
  it("a full listing prints every section", () => {
    expect(productSections(listing())).toEqual({
      included: true,
      itinerary: true,
      meeting: true,
      cancellation: true,
      goodToKnow: true,
      food: true,
      faq: true,
    });
  });

  it("an empty listing prints only cancellation", () => {
    expect(
      productSections(
        listing({
          inclusions: [" "],
          exclusions: [],
          itinerary: [stop("09:00")],
          pickupIncluded: false,
          meetingPoint: "",
          pickupZones: [],
          importantInfo: [""],
          mealNote: "  ",
          faqs: [],
        }),
      ),
    ).toEqual({ included: false, itinerary: false, meeting: false, cancellation: true, goodToKnow: false, food: false, faq: false });
  });

  it("either list makes the included section print", () => {
    expect(productSections(listing({ inclusions: [], exclusions: ["Gratuities"] })).included).toBe(true);
    expect(productSections(listing({ inclusions: ["Water"], exclusions: [] })).included).toBe(true);
  });

  it("FAQ entries that send customers elsewhere do not count (FR-13)", () => {
    expect(productSections(listing({ faqs: [{ q: "Where can I book?", a: "Book at https://example.org" }] })).faq).toBe(false);
  });
});
