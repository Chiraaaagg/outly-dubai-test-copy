import { describe, expect, it } from "vitest";
import { activities } from "../data/activities";
import { toPublicActivity } from "../catalog/public-activity";
import { matches, sortActivities } from "../search";
import type { Activity, SearchFilters } from "../types";

/**
 * Ranking with and without the supplier block (security audit M3b, review
 * LOW-6). The browser only gets `PublicActivity` from /api/catalog, which has
 * no `supplier`, so "Recommended" must not read `supplier.reliability`
 * unguarded. Server-side ranking, which always has the block, is unchanged.
 * Runs on the bundled development fixtures.
 */

const f: SearchFilters = {};
const slugs = (xs: readonly { slug: string }[]) => xs.map((a) => a.slug);

describe("sortActivities on public activities", () => {
  const publicList = activities.map(toPublicActivity);

  it("sorts every sort key without throwing and keeps every listing", () => {
    for (const sort of ["recommended", "price_asc", "price_desc", "duration", "rating", "popularity"] as const) {
      const sorted = sortActivities(publicList, sort, f);
      expect(sorted).toHaveLength(publicList.length);
      expect(new Set(slugs(sorted))).toEqual(new Set(slugs(publicList)));
      for (const a of sorted) expect("supplier" in a).toBe(false);
    }
  });

  it("ranks a missing supplier block as the neutral midpoint (50), the same for every listing", () => {
    const neutral: Activity[] = activities.map((a) => ({ ...a, supplier: { ...a.supplier, reliability: 50 } }));
    expect(slugs(sortActivities(publicList, "recommended", f))).toEqual(slugs(sortActivities(neutral, "recommended", f)));
  });

  it("filters public activities exactly as the full ones", () => {
    const filters: SearchFilters[] = [{ q: "desert" }, { pickup: true }, { privateOnly: true }, { duration: "short" }];
    for (const filter of filters) {
      expect(publicList.filter((a) => matches(a, filter)).map((a) => a.slug)).toEqual(activities.filter((a) => matches(a, filter)).map((a) => a.slug));
    }
  });
});

describe("server-side ranking still uses the supplier score", () => {
  it("of two otherwise identical full activities, the more reliable supplier ranks first", () => {
    const base = activities[0];
    const weak: Activity = { ...base, slug: "weak-supplier", supplier: { ...base.supplier, reliability: 0 } };
    const strong: Activity = { ...base, slug: "strong-supplier", supplier: { ...base.supplier, reliability: 100 } };
    expect(slugs(sortActivities([weak, strong], "recommended", f))).toEqual(["strong-supplier", "weak-supplier"]);
    expect(slugs(sortActivities([strong, weak], "recommended", f))).toEqual(["strong-supplier", "weak-supplier"]);
  });
});
