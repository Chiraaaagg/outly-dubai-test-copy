import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Curated surfaces (frontend review 140, FR-2, FR-3; build plan 07, B1-4).
 *
 * These pages are server components that read the live catalogue, so their
 * honesty rules are pinned on the source: every curated list goes through
 * `resolveCurated` and is guarded on its `source`, every count printed is the
 * length of what is rendered, and combos go through `comboSavings`.
 */
const root = process.cwd();
/** Source without block and line comments, so a comment that names an old claim cannot fail or mask a test. */
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const HOME = "src/app/page.tsx";
const COLLECTION = "src/app/collections/[slug]/page.tsx";
const ATTRACTION = "src/app/attractions/[slug]/page.tsx";
const CATEGORY = "src/app/categories/[slug]/page.tsx";
const ACTIVITIES = "src/app/activities/page.tsx";
const LANDING = "src/components/pages/landing-page.tsx";

const CURATED_PAGES = [HOME, COLLECTION, ATTRACTION, LANDING];
// The category page has no curated block since plan 11 B5-2 (preview P03: the grid leads),
// so it is checked only for counts and claims.
const ALL = [...CURATED_PAGES, CATEGORY, ACTIVITIES];

describe("curated lists are resolved before they render", () => {
  it.each(CURATED_PAGES)("%s imports resolveCurated and guards on its source", (file) => {
    const src = read(file);
    expect(src).toContain('from "@/lib/catalog/curated"');
    expect(src).toMatch(/resolveCurated\(/);
    expect(src).toMatch(/source\s*(!==|===)\s*"none"|hasActivities/);
  });

  it.each(ALL)("%s prints no count taken from a slug list", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/\.activitySlugs\.length/);
    expect(src).not.toMatch(/\.includedSlugs\.length/);
    expect(src).not.toMatch(/\.featuredSlugs\.length/);
  });

  it.each(ALL)("%s makes no curation or ordering claim", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/ordered deliberately/i);
    expect(src).not.toMatch(/deliberate number/i);
    expect(src).not.toMatch(/send our own families/i);
    expect(src).not.toMatch(/people book most/i);
  });

  it('"hand-picked" appears only behind source === "curated"', () => {
    for (const file of ALL) {
      const src = read(file);
      for (let at = src.indexOf("hand-picked"); at !== -1; at = src.indexOf("hand-picked", at + 1)) {
        const before = src.slice(Math.max(0, at - 200), at);
        expect(before, `${file} @${at}`).toMatch(/source === "curated"/);
      }
    }
  });
});

describe("combos show a saving only when computed", () => {
  it.each([HOME, ATTRACTION, LANDING])("%s resolves each combo with comboSavings and drops incomplete ones", (file) => {
    const src = read(file);
    expect(src).toMatch(/comboSavings\(/);
    expect(src).toMatch(/state !== "incomplete"/);
    expect(src).not.toMatch(/separatePrice/);
  });

  // The attraction hub shows no combo cards since plan 11 B5-3 (preview P05): one
  // "Also sold as a package" row instead, only for a verified saving.
  it.each([HOME, LANDING])("%s passes the computed resolution to every ComboCard", (file) => {
    expect(read(file)).toMatch(/<ComboCard[^>]*resolution=\{/);
  });

  it("the landing combo cards use the photo of a part, not the branded tile", () => {
    const src = read(LANDING);
    expect(src).toMatch(/comboPhoto\(/);
    // The card takes the chosen photo as its own input (no combo copy with a swapped heroImage).
    expect(src).toMatch(/photo=\{photo\}/);
    expect(src).not.toMatch(/heroImage: photo/);
  });

  it("the home combo rail needs at least two live packages and is called Better together", () => {
    const src = read(HOME);
    expect(src).toMatch(/liveCombos\.length >= 2/);
    expect(src).toContain('title="Better together"');
  });

  it("the attraction band shows only a computed saving and no behavioural kicker", () => {
    const src = read(ATTRACTION);
    expect(src).toMatch(/state === "saving"/);
    expect(src).not.toMatch(/Most families pair this/);
    expect(src).not.toMatch(/All-in pricing|Cheaper together|Asked constantly/);
    expect(src).not.toMatch(/watch for one/);
  });

  it('the attraction hub says "Also sold as a package" only behind a verified saving', () => {
    const src = read(ATTRACTION);
    const at = src.indexOf("Also sold as a package");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(Math.max(0, at - 600), at)).toMatch(/savingCombo\.resolution\.state === "saving"/);
    expect(src).not.toMatch(/<ComboCard\b/);
  });
});

describe("home page", () => {
  it("traveller tiles carry the resolved count and hide under three", () => {
    const src = read(HOME);
    expect(src).toMatch(/count: resolved\.items\.length/);
    expect(src).toMatch(/resolved\.source === "none" \? \[\]/);
    expect(src).toMatch(/min: 3/);
  });

  it('"Good places to start" sorts on a stable rule, not on booking counts', () => {
    const src = read(HOME);
    expect(src).toContain('title="Good places to start"');
    expect(src).toMatch(/goodPlacesToStart\(/);
    expect(src).not.toMatch(/bookedThisMonth/);
    expect(src).not.toMatch(/sort=popularity/);
  });

  it("the hero search is HeroSearch: one text field with no date or guests", () => {
    const src = read(HOME);
    const hero = read("src/components/pages/home-hero.tsx");
    const search = read("src/components/commerce/search-box.tsx");
    const heroSearch = search.slice(search.indexOf("export function HeroSearch"));
    // The page draws the shared hero, and the hero draws HeroSearch.
    expect(src).toMatch(/<HomeHero\b/);
    expect(src).toContain('from "@/components/pages/home-hero"');
    expect(hero).toMatch(/<HeroSearch\b/);
    // No second search form of its own on the page.
    expect(src).not.toMatch(/<form\b/);
    expect(src).not.toMatch(/name="q"/);
    // HeroSearch: a plain GET form to /search with one `q` field.
    expect(heroSearch).toMatch(/action="\/search"/);
    expect(heroSearch).toMatch(/method="get"/);
    expect(heroSearch).toMatch(/name="q"/);
    expect(heroSearch.match(/<input\b/g)).toHaveLength(1);
    expect(heroSearch).not.toMatch(/name="(date|adults|children|guests)"/);
  });

  it("the hero has no floating price card", () => {
    const src = read(HOME);
    expect(src).not.toMatch(/heroExample|heroPrice/);
  });

  it("structured data has no placeholder phone number", () => {
    const src = read(HOME);
    expect(src).not.toMatch(/000-0000/);
    expect(src).toMatch(/siteConfig\.emergencyPhone/);
  });

  it("the FAQ is instant-first (owner change 1)", () => {
    const src = read(HOME);
    expect(src).toContain("For tickets you book online, the total at checkout is what you pay.");
    expect(src).toContain("By email and on your booking page as soon as your booking is confirmed.");
  });
});

describe("landing page template", () => {
  const src = read(LANDING);

  it("writes no rupee price or reply time into the hero, sticky bar or WhatsApp card", () => {
    expect(src).not.toMatch(/₹/);
    expect(src).not.toMatch(/reply in/i);
    expect(src).not.toMatch(/about 30 minutes/);
    expect(src).not.toMatch(/Request availability &amp; price/);
  });

  it("takes the ticket page's action from the lead option's mode", () => {
    expect(src).toMatch(/cardCue\(optionLead\)/);
    expect(src).toContain('"Book now"');
    expect(src).toContain('"Check availability"');
    expect(src).not.toContain('"See tickets"');
  });

  it("the sticky bar uses the in-page action's label and the lead option's own price", () => {
    expect(src).toMatch(/actionLabel=\{optionCta\}/);
    expect(src).toMatch(/summary=\{<RowPrice display=\{optionDisplay\} \/>\}/);
    expect(src).not.toMatch(/lowestAdultPrice/);
    // Only on a ticket page, the one landing page with one clear action (P07).
    expect(src).toMatch(/layout\.kind === "ticket" && optionLead && optionDisplay && \(\s*<StickyLandingCTA/);
    const bar = read("src/components/commerce/sticky-cta.tsx");
    expect(bar).not.toMatch(/Request availability/);
    expect(bar).toMatch(/<StickyActionBar\b/);
    expect(bar).not.toMatch(/WhatsAppButton/);
  });

  it("uses plain headings for the list and the questions", () => {
    expect(src).toContain('title="Experiences on this page"');
    expect(src).toContain('title="Common questions"');
    expect(src).not.toMatch(/Recommended experiences|Objections, answered/);
  });

  it("has no benefits grid, trust strip, sister-company cards or WhatsApp card", () => {
    expect(src).not.toMatch(/BenefitCard|Four things we do differently|showBenefits/);
    expect(src).not.toMatch(/SocialProofStrip|WhyOutlyy|SisterBrandReviews/);
    expect(src).not.toMatch(/WhatsAppCard|FloatingWhatsApp/);
    expect(src).not.toMatch(/heroKicker/);
  });

  it("takes its section order from the landing layout", () => {
    expect(src).toContain('from "@/lib/catalog/landing-layout"');
    expect(src).toMatch(/landingLayoutFor\(page\.slug\)/);
    expect(src).toMatch(/layout\.sections\.map\(/);
  });

  it("the last-minute list shows only what books online, with an empty state", () => {
    expect(src).toMatch(/catalogue\.filter\(bookableOnline\)/);
    expect(src).toContain("Nothing to book online for the next two days right now");
    expect(src).not.toMatch(/real availability|next forty-eight hours/i);
  });

  it("builds the ItemList only from the listings the page renders, and leaves it out when empty (review L, B-2)", () => {
    // Ticket pages render `options`; the last-minute page renders `onlineNow` (as `listings`);
    // intent pages render `listings` only when their layout has a listings section.
    expect(src).toMatch(/const rendered = layout\.kind === "ticket" \? options : has\("listings"\) \? listings : \[\];/);
    expect(src).toMatch(/const listings = layout\.kind === "last_minute" \? onlineNow :/);
    expect(src).toMatch(/itemListElement: rendered\.map\(/);
    expect(src).toMatch(/\.\.\.\(rendered\.length > 0/);
    expect(src).not.toMatch(/itemListElement: activities\.map\(/);
  });

  it("emits FAQPage only with the questions the page renders, and no JSON-LD script when the graph is empty (S-6)", () => {
    expect(src).toMatch(/const faqs = has\("faq"\) \? page\.faqs : \[\];/);
    expect(src).toMatch(/\.\.\.\(faqs\.length > 0/);
    expect(src).toMatch(/mainEntity: faqs\.map\(/);
    expect(src).not.toMatch(/mainEntity: page\.faqs\.map\(/);
    expect(src).toMatch(/\{jsonLdGraph\.length > 0 && \(/);
  });

  it("renders the comparison only with two or more listings", () => {
    expect(src).toMatch(/comparison\.length >= 2/);
  });
});

describe("attraction hub structured data", () => {
  it("emits FAQPage only when the hub has questions (review L, S-6)", () => {
    const src = read(ATTRACTION);
    expect(src).toMatch(/\{attraction\.faqs\.length > 0 && \(\s*<script/);
  });
});

describe("collections and the full catalogue", () => {
  it("the collection page drops the closing all-in promise", () => {
    expect(read(COLLECTION)).not.toMatch(/price it all-in/);
  });

  it("the /activities intro is one sentence with the rendered count", () => {
    const src = read(ACTIVITIES);
    expect(src).toMatch(/renderedCount/);
    expect(src).not.toMatch(/score them monthly/);
    expect(src).not.toMatch(/All-in pricing/);
  });
});
