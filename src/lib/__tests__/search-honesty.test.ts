import { describe, expect, it } from "vitest";
import { activities } from "../data/activities";
import { priceDisplayFor } from "../catalog/price-display";
import { matches, POPULAR_SEARCHES, searchActivities, sortActivities, suggest } from "../search";
import type { Activity, SearchFilters } from "../types";

/**
 * Search tells the truth (frontend review 140, FR-1, FR-4, FR-15; build plan
 * 07, B1-2). A listing with no price never leads the results; date and rating
 * are not filters; the suggested searches carry no popularity or price claim.
 * Runs on the bundled development fixtures with one synthetic change each.
 */

const ZERO = { inr: 0, aed: 0 };
const free = (a: Activity): Activity => ({ ...a, price: { ...a.price, adult: ZERO } });
const onRequest = (a: Activity) => priceDisplayFor(a).kind === "on_request";

describe("a listing with no price never sorts first", () => {
  const f: SearchFilters = {};
  const best = sortActivities(activities, "recommended", f)[0];
  // The listing that would rank first, with its price taken away.
  const list = activities.map((a) => (a.slug === best.slug ? free(a) : a));

  it("under Recommended it falls behind every priced listing", () => {
    const sorted = searchActivities({ sort: "recommended" }, list).activities;
    expect(onRequest(sorted[0])).toBe(false);
    const firstOnRequest = sorted.findIndex(onRequest);
    expect(sorted.slice(firstOnRequest).every(onRequest)).toBe(true);
  });

  it("under Price: low to high it is not shown as the cheapest", () => {
    const sorted = sortActivities(list, "price_asc", f);
    expect(onRequest(sorted[0])).toBe(false);
    expect(onRequest(sorted[sorted.length - 1])).toBe(true);
  });

  it("the priced listings keep their order", () => {
    const priced = (xs: Activity[]) => xs.filter((a) => !onRequest(a)).map((a) => a.slug);
    expect(priced(sortActivities(list, "recommended", f))).toEqual(
      priced(sortActivities(activities, "recommended", f)).filter((s) => s !== best.slug),
    );
  });
});

describe("date and rating are not filters", () => {
  const a = activities[0];

  it("matches() ignores a rating no listing can meet", () => {
    expect(matches({ ...a, rating: 0 }, { rating: 4.5 })).toBe(true);
  });

  it("matches() ignores a date", () => {
    expect(matches(a, { date: "2026-12-25", when: "tomorrow" })).toBe(true);
  });

  it("relaxing the instant filter names no confirmation time", () => {
    const inquiryOnly = activities.map((x) => ({ ...x, fulfilmentMode: "inquiry" as const }));
    const relaxed = searchActivities({ instant: true }, inquiryOnly).relaxed;
    expect(relaxed).toBeDefined();
    expect(relaxed!.message).not.toMatch(/two hours|\d+ ?h\b|rating|on other dates/i);
  });
});

describe("suggested searches", () => {
  it("carry no popularity, curation or price claim and no date link", () => {
    for (const s of POPULAR_SEARCHES) {
      // "from" only as a price prefix ("from ₹…", "from AED…", "from 99"); "Day tours from Dubai" is a place.
      expect(s.sub).not.toMatch(/most searched|popular|curated|\bfrom\s*(₹|AED|\d)|₹|AED|included/i);
      expect(s.href).not.toMatch(/when=|date=/);
    }
  });

  it("an activity suggestion with no price says so instead of from ₹0", () => {
    const a = activities[0];
    const [hit] = suggest(a.title, 1, [free(a)]);
    expect(hit.sub).toContain("Price on request");
    expect(hit.sub).not.toMatch(/from ₹/);
  });
});
