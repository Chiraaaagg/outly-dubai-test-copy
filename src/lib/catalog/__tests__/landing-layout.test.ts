import { describe, expect, it } from "vitest";
import {
  DEFAULT_INTENT_SECTIONS,
  LANDING_LAYOUTS,
  isTicketOption,
  landingBarVisible,
  landingLayoutFor,
} from "@/lib/catalog/landing-layout";
import { attractionBySlug } from "@/lib/data/collections";
import { landingBySlug, landingPages } from "@/lib/data/landing-pages";

/**
 * Landing page layouts (frontend review 140, FR-28, FR-22, FR-15; preview
 * spec P07; build plan 11, B5-3): pages follow their job instead of one
 * shared skeleton. Pure data and helpers; no catalogue read.
 */

describe("landing layouts", () => {
  it("every landing page has its own entry", () => {
    const missing = landingPages.map((p) => p.slug).filter((slug) => !(slug in LANDING_LAYOUTS));
    expect(missing).toEqual([]);
  });

  it("landing pages no longer share one section list", () => {
    const lists = new Set(landingPages.map((p) => landingLayoutFor(p.slug).sections.join(",")));
    expect(lists.size).toBeGreaterThan(1);
    // A ticket page and an intent page in particular differ.
    expect(landingLayoutFor("dubai-frame-tickets").sections).not.toEqual(
      landingLayoutFor("dubai-activities-for-families").sections,
    );
  });

  it("no section appears twice on a page, and every page keeps its questions", () => {
    for (const p of landingPages) {
      const { sections } = landingLayoutFor(p.slug);
      expect(new Set(sections).size, p.slug).toBe(sections.length);
      // The FAQPage JSON-LD is built from the same questions, so they always render.
      expect(sections, p.slug).toContain("faq");
    }
  });

  it("ticket pages lead with their options and name an attraction that exists", () => {
    const tickets = Object.entries(LANDING_LAYOUTS).filter(([, l]) => l.kind === "ticket");
    expect(tickets.length).toBeGreaterThan(0);
    for (const [slug, layout] of tickets) {
      expect(layout.sections[0], slug).toBe("options");
      expect(layout.sections, slug).toContain("before_you_go");
      expect(layout.optionMatch?.trim(), slug).toBeTruthy();
      expect(attractionBySlug(layout.attractionSlug ?? ""), slug).toBeDefined();
      expect(landingBySlug(slug), slug).toBeDefined();
    }
  });

  it("only ticket pages show options or Before you go", () => {
    for (const [slug, layout] of Object.entries(LANDING_LAYOUTS)) {
      if (layout.kind === "ticket") continue;
      expect(layout.sections, slug).not.toContain("options");
      expect(layout.sections, slug).not.toContain("before_you_go");
    }
  });

  it("the last-minute page lists first and has no comparison or combos", () => {
    const layout = landingLayoutFor("last-minute-dubai-activities");
    expect(layout.kind).toBe("last_minute");
    expect(layout.sections[0]).toBe("listings");
    expect(layout.sections).not.toContain("comparison");
    expect(layout.sections).not.toContain("combos");
  });

  it("an unknown slug gets the default intent order", () => {
    expect(landingLayoutFor("no-such-page")).toEqual({ kind: "intent", sections: DEFAULT_INTENT_SECTIONS });
  });
});

describe("last-minute copy (P07)", () => {
  const page = landingBySlug("last-minute-dubai-activities")!;

  it("heads the page with the two days and the online-now sentence", () => {
    expect(page.h1).toBe("Booking for the next two days");
    expect(page.heroSub).toBe("These can be booked online now. For anything else, message us and we check with the operator.");
  });

  it("keeps its title and promises no availability in the header", () => {
    expect(page.meta.title).toBe("Last-Minute Dubai Activities");
    expect(`${page.h1} ${page.heroSub}`).not.toMatch(/availab|guarantee|verified/i);
  });
});

describe("isTicketOption", () => {
  it("matches the ticket name in a title, ignoring case", () => {
    expect(isTicketOption("Synthetic Dubai Frame entry ticket", "Dubai Frame")).toBe(true);
    expect(isTicketOption("synthetic dubai frame ticket", "Dubai Frame")).toBe(true);
  });

  it("does not match another listing, or when there is nothing to match", () => {
    expect(isTicketOption("Synthetic museum admission", "Dubai Frame")).toBe(false);
    expect(isTicketOption("Synthetic Dubai Frame ticket", undefined)).toBe(false);
    expect(isTicketOption("Synthetic Dubai Frame ticket", "  ")).toBe(false);
  });
});

describe("landingBarVisible", () => {
  it("shows the bar only once the in-page action has scrolled up out of view", () => {
    expect(landingBarVisible({ isIntersecting: false, top: -120 })).toBe(true);
  });

  it("hides it while the action is on screen, still below the fold, or not measured", () => {
    expect(landingBarVisible({ isIntersecting: true, top: 200 })).toBe(false);
    expect(landingBarVisible({ isIntersecting: true, top: -10 })).toBe(false);
    expect(landingBarVisible({ isIntersecting: false, top: 900 })).toBe(false);
    expect(landingBarVisible(null)).toBe(false);
  });
});
