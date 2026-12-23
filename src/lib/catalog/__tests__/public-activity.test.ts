import { describe, expect, it } from "vitest";
import { toPublicActivity } from "@/lib/catalog/public-activity";
import { activities } from "@/lib/data/activities";
import type { Activity } from "@/lib/types";

/**
 * Public-Activity projection (security audit M3b). The booking widgets are
 * Client Components, so the object the activity page hands them is serialised
 * into the RSC payload a visitor can read. `toPublicActivity` must drop the
 * server-only `supplier` block (id, name, source, reliability, verifiedSince —
 * "Drives ranking, never shown publicly", PRD §9.6) while keeping every field
 * the page renders. Synthetic catalogue data only; no DB or env.
 */

const sample = activities[0] as Activity;

describe("toPublicActivity", () => {
  it("omits the server-only supplier block", () => {
    // The fixture must actually carry a supplier, or the test proves nothing.
    expect(sample.supplier).toBeDefined();

    const pub = toPublicActivity(sample);
    expect("supplier" in pub).toBe(false);
    expect((pub as Record<string, unknown>).supplier).toBeUndefined();
  });

  it("retains the fields the page renders", () => {
    const pub = toPublicActivity(sample);
    // A spread of rendered fields across the booking widgets and page body.
    expect(pub.slug).toBe(sample.slug);
    expect(pub.title).toBe(sample.title);
    expect(pub.price).toEqual(sample.price);
    expect(pub.variants).toEqual(sample.variants);
    expect(pub.timeSlots).toEqual(sample.timeSlots);
    expect(pub.fulfilmentMode).toBe(sample.fulfilmentMode);
  });

  it("does not mutate the source activity", () => {
    toPublicActivity(sample);
    expect(sample.supplier).toBeDefined();
  });

  it("strips supplier from every catalogue entry", () => {
    for (const a of activities) {
      expect("supplier" in toPublicActivity(a)).toBe(false);
    }
  });
});

/**
 * Comparison projection (security audit M3c). The landing-page template hands
 * its comparison listings to <ComparisonTable>, a Client Component, by mapping
 * the full Activity[] through `toPublicActivity`. Every row must lose the
 * supplier block, and the fields the table renders must survive, or the RSC
 * payload would still ship supplier on 7 landing routes.
 */
describe("comparison projection for ComparisonTable", () => {
  // Mirrors the call site: comparison.map(toPublicActivity).
  const comparison = activities.slice(0, 3).map(toPublicActivity);

  it("omits supplier from every projected listing", () => {
    expect(comparison.length).toBeGreaterThanOrEqual(2);
    for (const a of comparison) {
      expect("supplier" in a).toBe(false);
      expect((a as Record<string, unknown>).supplier).toBeUndefined();
    }
  });

  it("retains every field the comparison table reads", () => {
    for (const a of comparison) {
      // The fields ROWS and the header read in compare.tsx.
      expect(a.slug).toBeDefined();
      expect(a.title).toBeDefined();
      expect(a.images).toBeDefined();
      expect(a.price).toBeDefined();
      expect(a.variants).toBeDefined();
      expect(a.fulfilmentMode).toBeDefined();
      expect(typeof a.durationMinutes).toBe("number");
      expect(typeof a.pickupIncluded).toBe("boolean");
      expect(a.pickupZones).toBeDefined();
      expect(typeof a.freeCancellationHours).toBe("number");
      expect(a.dietary).toBeDefined();
      expect(typeof a.isPrivate).toBe("boolean");
      expect(a.confirmation).toBeDefined();
    }
  });
});
