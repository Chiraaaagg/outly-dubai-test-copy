import type { Metadata } from "next";
import Link from "next/link";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { CategoryCard, ComboCard } from "@/components/commerce/cards";
import { FeatureBand, activityRow } from "@/components/commerce/feature-band";
import { SisterBrandLine } from "@/components/commerce/sister-reviews";
import { WhatsAppLine } from "@/components/commerce/whatsapp";
import { HomeHero } from "@/components/pages/home-hero";
import { Accordion } from "@/components/ui/accordion";
import { SectionHeading } from "@/components/ui/primitives";
import { Rail, RailItem } from "@/components/ui/rail";
import { BrandedTile, Scene, photoKeyFor } from "@/components/ui/scene";
import { toCard } from "@/lib/catalog/card";
import { COLLECTION_FALLBACK, resolveCurated } from "@/lib/catalog/curated";
import { comboPhoto } from "@/lib/catalog/combo-photo";
import { comboSavings } from "@/lib/catalog/combo-savings";
import { resolvedPartTitles } from "@/lib/catalog/combo-parts";
import { HOME_RAIL_MAX, goodPlacesToStart, homeRailOrder } from "@/lib/catalog/home-order";
import { getActivities, getCategories } from "@/lib/catalog/server";
import { HOW_BOOKING_WORKS } from "@/lib/claims";
import { collections } from "@/lib/data/collections";
import { combos } from "@/lib/data/combos";
import { serializeJsonLd } from "@/lib/json-ld";
import { siteConfig } from "@/lib/site-config";
import type { Activity, Faq } from "@/lib/types";

export const metadata: Metadata = {
  title: "Dubai Experiences, Tours & Tickets | OUTLYY",
  description:
    "Find Dubai experiences worth going out for, from desert safaris to dinner cruises. Browse tours, attractions and tickets, then check options for your dates.",
  alternates: { canonical: "/" },
};

/**
 * HOMEPAGE (frontend review 140, FR-23; build plan 11, B5-1; preview spec
 * P01; owner decisions 2026-12-02).
 *
 * Sections, each with one job and one heading: hero (one working search),
 * "What kind of day?" (category tiles), "Good places to start" (one rail of
 * eight), the desert band (a different photo from the hero), "Better
 * together" (combos, owner change 3), "Travelling with…" (four text tiles),
 * "How booking works" (instant-first, owner change 1, with the
 * sister-company line), and the FAQ with one WhatsApp line. No trust bar
 * (owner change 4), marquee, stat strip, icon cards or floating button.
 *
 * Honesty rules (FR-2, FR-3, FR-25): every curated list goes through
 * `resolveCurated` and is not rendered, heading included, when it resolves
 * to fewer items than it needs; every count on screen is the length of a
 * list the page computed; a combo shows a saving only when `comboSavings`
 * computes one from today's part prices; no photo appears twice on the page.
 */

/** Instant-first order (owner change 1); the five questions of the preview home. */
const HOME_FAQS: Faq[] = [
  {
    q: "Is the price I see the price I pay?",
    a: "For tickets you book online, the total at checkout is what you pay. For experiences we check first, we send you the final total before you pay anything.",
  },
  {
    q: "Why do some experiences ask me to check availability?",
    a: "Some operators confirm each booking by hand. We ask them for your date and send you the price and your place before you pay.",
  },
  {
    q: "How do I get my tickets?",
    a: "By email and on your booking page as soon as your booking is confirmed. For most tickets that is straight away.",
  },
  {
    q: "Can I get vegetarian or Jain meals?",
    a: "Some operators tag their menus. Tell us what you need when you book and we confirm it with the operator.",
  },
  {
    q: "Can older travellers go on a desert safari?",
    a: "Yes, on most safaris. Ask for a plan without dune driving and tell us about mobility needs, and we check with the operator.",
  },
];

/** "Travelling with…" tiles (preview P01): label and the collection it opens. */
const TRAVELLER_TILES = [
  { label: "Family with kids", slug: "dubai-with-kids" },
  { label: "Couples", slug: "dubai-honeymoon" },
  { label: "Parents and seniors", slug: "senior-friendly" },
  { label: "Vegetarian and Jain", slug: "jain-veg-friendly" },
] as const;

/** Editorial photos in order of preference; the first one not already on the page is used. */
interface PagePhoto {
  src: string;
  alt: string;
}
const HERO_PHOTOS: readonly [PagePhoto, ...PagePhoto[]] = [
  { src: "img:scene:skyline-gold:0", alt: "Dubai skyline at sunset" },
  { src: "img:scene:skyline-gold:1", alt: "Dubai skyline at sunset" },
  { src: "img:scene:skyline-night:0", alt: "Dubai skyline at night" },
];
const DESERT_PHOTOS: readonly PagePhoto[] = [
  { src: "img:scene:dune-sunset:0", alt: "Desert dunes outside Dubai at sunset" },
  { src: "img:scene:dune-calm:0", alt: "Desert dunes outside Dubai" },
  { src: "img:scene:camel-caravan:0", alt: "Camels in the desert outside Dubai" },
];

const DESERT_CATEGORY = "desert-safari";
const DESERT_ROWS = 3;

/** First candidate whose photo is not already on the page; records it as used. */
function unusedPhoto(candidates: readonly PagePhoto[], used: Set<string>): PagePhoto | null {
  for (const c of candidates) {
    const key = photoKeyFor(c.src, "editorial");
    if (key && !used.has(key)) {
      used.add(key);
      return c;
    }
  }
  return null;
}

export const revalidate = 60;

export default async function HomePage() {
  const [activities, categories] = await Promise.all([getActivities(), getCategories()]);

  const inCategory = (slug: string) => (a: Activity) =>
    a.categorySlug === slug || a.secondaryCategorySlugs.includes(slug);

  // Photos already on the page, so none is shown twice (FR-25). Category
  // tiles first: their photos are fixed by the category records.
  const usedPhotos = new Set<string>();

  // "What kind of day?": a tile for every category that has listings today.
  const categoryTiles = categories
    .map((category) => ({ category, count: activities.filter(inCategory(category.slug)).length }))
    .filter((t) => t.count > 0);
  for (const { category } of categoryTiles) {
    const key = photoKeyFor(category.heroImage);
    if (key) usedPhotos.add(key);
  }

  const heroPhoto = unusedPhoto(HERO_PHOTOS, usedPhotos) ?? HERO_PHOTOS[0];
  const desertPhoto = unusedPhoto(DESERT_PHOTOS, usedPhotos);

  // "Good places to start": Tier B and C only (AC-HP-05), no other-language
  // guide tours, bookable online first, then price; one card per attraction;
  // at most eight. No booking-count order (B-9).
  const startHere = resolveCurated({
    slugs: [],
    catalogue: activities,
    min: 3,
    limit: HOME_RAIL_MAX,
    fallback: (list) => goodPlacesToStart(list),
  });
  if (startHere.source !== "none") {
    for (const a of startHere.items) {
      const key = a.images[0] ? photoKeyFor(a.images[0]) : null;
      if (key) usedPhotos.add(key);
    }
  }

  // Desert band: three rows by the same stated order; the link's count is the
  // whole category, by the same rule as its tile.
  const desertCategory = categories.find((c) => c.slug === DESERT_CATEGORY);
  const desertSafaris = activities.filter(inCategory(DESERT_CATEGORY));
  const desertRows = homeRailOrder(desertSafaris, DESERT_ROWS).map(activityRow);
  const desertLink = desertCategory
    ? {
        href: `/categories/${desertCategory.slug}`,
        label:
          desertSafaris.length === 1 ? "See the desert safari" : `See all ${desertSafaris.length} desert safaris`,
      }
    : undefined;

  // Combos ("Better together", owner change 3): only packages whose parts all
  // resolve today; a saving only when computed. The card borrows the operator
  // photo of its first part not already on the page, else the branded tile.
  const liveCombos = combos
    .map((combo) => {
      const included = activities.filter((a) => combo.includedSlugs.includes(a.slug));
      return { combo, included, resolution: comboSavings(combo, included) };
    })
    .filter((c) => c.resolution.state !== "incomplete")
    .map((c) => {
      const photo = comboPhoto(c.combo, c.included, (src) => usedPhotos.has(src));
      const key = photoKeyFor(photo);
      if (key) usedPhotos.add(key);
      return { ...c, photo };
    });

  // "Travelling with…": the count is the resolved list; under 3 the tile is not shown.
  const travellerTiles = TRAVELLER_TILES.flatMap(({ label, slug }) => {
    const collection = collections.find((c) => c.slug === slug);
    if (!collection) return [];
    const resolved = resolveCurated({
      slugs: collection.activitySlugs,
      catalogue: activities,
      min: 3,
      fallback: COLLECTION_FALLBACK[slug],
    });
    return resolved.source === "none" ? [] : [{ label, href: `/collections/${slug}`, count: resolved.items.length }];
  });

  return (
    <>
      <PageView pageType="homepage" />

      <HomeHero photo={heroPhoto} />

      {categoryTiles.length > 0 && (
        <section className="container-page py-12" aria-labelledby="home-categories">
          <SectionHeading id="home-categories" title="What kind of day?" />
          <ul className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {categoryTiles.map(({ category, count }) => (
              <li key={category.slug}>
                <CategoryCard category={category} count={count} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {startHere.source !== "none" && (
        <section className="container-page pb-12" aria-labelledby="home-start">
          <SectionHeading id="home-start" title="Good places to start" href="/search" hrefLabel="See all" />
          <Rail ariaLabel="Good places to start" max={HOME_RAIL_MAX}>
            {startHere.items.map((a, i) => (
              <RailItem key={a.slug}>
                <ActivityCard activity={toCard(a)} layout="rail" position={i + 1} source="home_top" />
              </RailItem>
            ))}
          </Rail>
        </section>
      )}

      <FeatureBand
        id="home-desert"
        title="Desert safaris"
        className="container-page pb-12"
        media={
          desertPhoto ? (
            <Scene src={desertPhoto.src} alt={desertPhoto.alt} surface="editorial" />
          ) : (
            <BrandedTile label="Desert safaris" />
          )
        }
        rows={desertRows}
        link={desertLink}
      />

      {liveCombos.length >= 2 && (
        <section className="container-page pb-12" aria-labelledby="home-combos">
          <SectionHeading id="home-combos" title="Better together" href="/dubai-attraction-combos" hrefLabel="All combos" />
          <Rail ariaLabel="Dubai packages and combos">
            {liveCombos.map(({ combo, photo, included, resolution }) => (
              <RailItem key={combo.slug}>
                <ComboCard
                  combo={combo}
                  photo={photo}
                  resolution={resolution}
                  includedCount={included.length}
                  includedTitles={resolvedPartTitles(combo, included)}
                  layout="rail"
                />
              </RailItem>
            ))}
          </Rail>
        </section>
      )}

      {travellerTiles.length > 0 && (
        <section className="container-page pb-12" aria-labelledby="home-travelling">
          <SectionHeading id="home-travelling" title="Travelling with…" />
          <ul className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {travellerTiles.map(({ label, href, count }) => (
              <li key={href}>
                <Link
                  href={href}
                  className="card-hover flex min-h-[7.5rem] flex-col justify-between gap-5 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4 text-ink-900 sm:p-[1.125rem]"
                >
                  <span className="font-display text-[1.1875rem] font-bold leading-tight tracking-[-0.01em]">
                    {label}
                  </span>
                  <span className="text-[0.84375rem] text-ink-600">
                    {count === 1 ? "1 experience" : `${count} experiences`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="bg-shell py-12 sm:py-14" aria-labelledby="home-how">
        <div className="container-page">
          <div className="max-w-[44rem]">
            <h2 id="home-how" className="text-2xl leading-tight sm:text-[1.75rem]">
              How booking works
            </h2>
            <ol className="mt-5">
              {HOW_BOOKING_WORKS.map((step, i) => (
                <li
                  key={step.lead}
                  className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3 border-t border-ink-900/10 py-3.5 text-base leading-relaxed"
                >
                  <span aria-hidden="true" className="font-display text-[1.375rem] font-bold leading-tight text-ink-900">
                    {i + 1}
                  </span>
                  <p className="text-ink-700">
                    <strong className="block font-bold text-ink-900">{step.lead}</strong>
                    {step.rest ?? null}
                  </p>
                </li>
              ))}
            </ol>
            <SisterBrandLine className="mt-4" />
          </div>
        </div>
      </section>

      <section className="container-page py-12" aria-labelledby="home-faq">
        <SectionHeading id="home-faq" title="Questions" />
        <div className="max-w-3xl">
          <Accordion items={HOME_FAQS} />
          <WhatsAppLine context={{ intent: "general", placement: "homepage_faq" }} className="mt-5" />
        </div>
      </section>

      {/* Structured data: Organization + the FAQ block above, the same list (PRD §7). */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd({
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "Organization",
                name: "OUTLYY",
                url: "https://outlyy.com",
                description:
                  "OUTLYY helps travellers explore Dubai tours, attractions and activities, with operator checks for experiences booked by inquiry.",
                areaServed: ["IN", "AE"],
                contactPoint: {
                  "@type": "ContactPoint",
                  contactType: "customer support",
                  availableLanguage: ["English", "Hindi"],
                  // A phone number only when one is configured; never a placeholder.
                  ...(siteConfig.emergencyPhone ? { telephone: siteConfig.emergencyPhone } : {}),
                },
              },
              {
                "@type": "FAQPage",
                mainEntity: HOME_FAQS.map((f) => ({
                  "@type": "Question",
                  name: f.q,
                  acceptedAnswer: { "@type": "Answer", text: f.a },
                })),
              },
            ],
          }),
        }}
      />
    </>
  );
}
