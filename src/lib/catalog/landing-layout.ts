/**
 * Which sections each landing page shows, and in what order (frontend review
 * 140, FR-28, FR-22; preview spec P07; build plan 11, B5-3).
 *
 * The landing pages used to share one skeleton: photo hero, benefits grid,
 * cards, comparison, body, sister reviews, FAQ. A landing page now follows its
 * job:
 *
 *  - **ticket** pages lead with the ticket options as a comparison list, then
 *    "Before you go" from the attraction's practical facts, then the questions;
 *  - **intent** pages (a traveller, a need, a type of day) lead with the
 *    listings or with their own body, each with its own order;
 *  - the **last-minute** page shows only listings that book online, with an
 *    empty state when there are none, and makes no availability promise.
 *
 * No page has a benefits grid any more.
 *
 * Presentation only, keyed by slug: it never changes a slug, a price, the
 * resolved listing list or anything sent to the server, and the page's URL,
 * title and canonical do not depend on it. The JSON-LD names only what the
 * layout renders (review L, B-2).
 */

export type LandingKind = "ticket" | "intent" | "last_minute";

export type LandingSection =
  /** Ticket options as a comparison list, with one primary action (ticket pages). */
  | "options"
  /** The attraction's practical facts as a definition list (ticket pages). */
  | "before_you_go"
  /** The resolved listings as a grid of cards. */
  | "listings"
  /** The side-by-side table, when the page has one and two or more listings resolve. */
  | "comparison"
  /** Packages whose parts all resolve today. */
  | "combos"
  /** The page's own body copy. */
  | "body"
  /** The page's questions. */
  | "faq"
  /** Related pages and categories. */
  | "links";

export interface LandingLayout {
  kind: LandingKind;
  sections: readonly LandingSection[];
  /** Ticket pages: words a listing title must contain to count as a ticket option. */
  optionMatch?: string;
  /** Ticket pages: the attraction whose practical facts fill "Before you go". */
  attractionSlug?: string;
}

const TICKET_SECTIONS = ["options", "before_you_go", "faq", "combos", "body", "links"] as const satisfies readonly LandingSection[];

/** The order an intent page takes when it has no entry below. */
export const DEFAULT_INTENT_SECTIONS = ["listings", "comparison", "combos", "body", "faq", "links"] as const satisfies readonly LandingSection[];

export const LANDING_LAYOUTS: Readonly<Record<string, LandingLayout>> = {
  /* Ticket pages: the options first. */
  "burj-khalifa-tickets": { kind: "ticket", sections: TICKET_SECTIONS, optionMatch: "Burj Khalifa", attractionSlug: "burj-khalifa" },
  "dubai-frame-tickets": { kind: "ticket", sections: TICKET_SECTIONS, optionMatch: "Dubai Frame", attractionSlug: "dubai-frame" },
  "atlantis-aquaventure-tickets": {
    kind: "ticket",
    sections: TICKET_SECTIONS,
    optionMatch: "Aquaventure",
    attractionSlug: "atlantis-aquaventure",
  },

  /* Last minute: what books online now, nothing promised about availability. */
  "last-minute-dubai-activities": { kind: "last_minute", sections: ["listings", "faq", "body", "links"] },

  /* Intent pages: each with its own order. */
  "dubai-activities-for-indians": { kind: "intent", sections: ["listings", "comparison", "body", "combos", "faq", "links"] },
  // A page about paying: the answer is the body, the listings come after it.
  "dubai-activities-with-upi": { kind: "intent", sections: ["body", "faq", "listings", "links"] },
  "dubai-activities-with-hotel-pickup": { kind: "intent", sections: ["listings", "comparison", "faq", "body", "links"] },
  // A page about packages: the packages lead.
  "dubai-attraction-combos": { kind: "intent", sections: ["combos", "listings", "body", "faq", "links"] },
  "abu-dhabi-day-tours-from-dubai": { kind: "intent", sections: ["listings", "combos", "body", "faq", "links"] },
  "desert-safari-dubai": { kind: "intent", sections: ["listings", "comparison", "body", "combos", "faq", "links"] },
  "marina-cruise-dubai": { kind: "intent", sections: ["listings", "comparison", "faq", "combos", "body", "links"] },
  "dubai-activities-for-families": { kind: "intent", sections: DEFAULT_INTENT_SECTIONS },
  "dubai-activities-for-couples": { kind: "intent", sections: ["listings", "combos", "faq", "body", "links"] },
  "luxury-experiences-in-dubai": { kind: "intent", sections: ["listings", "body", "combos", "faq", "links"] },
};

/** The layout of a landing page; an unknown slug gets the default intent order. */
export function landingLayoutFor(slug: string): LandingLayout {
  return LANDING_LAYOUTS[slug] ?? { kind: "intent", sections: DEFAULT_INTENT_SECTIONS };
}

/** True when a listing title names the ticket (case-insensitive). False when there is nothing to match. */
export function isTicketOption(title: string, optionMatch: string | undefined): boolean {
  const needle = optionMatch?.trim().toLowerCase();
  return !!needle && title.toLowerCase().includes(needle);
}

/**
 * Whether the sticky bar shows: only once the in-page action has scrolled
 * up out of view, never while it is on screen or still below the fold.
 */
export function landingBarVisible(entry: { isIntersecting: boolean; top: number } | null): boolean {
  return !!entry && !entry.isIntersecting && entry.top < 0;
}
