import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SisterBrandLine, exportDateLabel } from "../sister-reviews";
import { SISTER_REVIEWS_CAPTURED_ON, sisterReviewStats } from "@/lib/data/sister-reviews";

/**
 * The sister-company line for product pages (frontend review 140, D-8
 * default, FR-20, package B3-0): one sentence with the stored count and its
 * export date, no review cards, no stars.
 */

describe("SisterBrandLine", () => {
  const html = renderToStaticMarkup(h(SisterBrandLine));

  it("states the stored count with its export date, in the preview's words", () => {
    expect(html).toContain("OUTLYY is new and has no reviews of its own yet.");
    expect(html).toContain(
      `Our sister company Holiday Planner has ${sisterReviewStats.total} Google reviews (as exported on ${exportDateLabel(SISTER_REVIEWS_CAPTURED_ON)}).`,
    );
  });

  it("is one paragraph: no cards, stars, rating or heading", () => {
    expect(html.startsWith("<p")).toBe(true);
    expect(html.split("<p").length - 1).toBe(1);
    expect(html).not.toMatch(/<h\d|role="img"|out of 5|average/);
  });

  it("links to the Google listing only when it is configured", () => {
    // The unit project sets no NEXT_PUBLIC_SISTER_REVIEWS_URL.
    expect(html).not.toContain("<a ");
  });
});

describe("exportDateLabel", () => {
  it("is fixed text, independent of locale and time zone", () => {
    expect(exportDateLabel("2026-09-23")).toBe("23 Sep 2026");
    expect(exportDateLabel("2027-01-05")).toBe("5 Jan 2027");
  });
});
