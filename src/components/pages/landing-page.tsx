import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { ComboCard } from "@/components/commerce/cards";
import { CategoryHeader, hasCopy } from "@/components/commerce/category-header";
import { ComparisonTable } from "@/components/commerce/compare";
import { ListingRowList, RowPrice, activityRow, type ListingRow } from "@/components/commerce/feature-band";
import { StickyLandingCTA } from "@/components/commerce/sticky-cta";
import { WhatsAppButton, WhatsAppLine } from "@/components/commerce/whatsapp";
import { Accordion } from "@/components/ui/accordion";
import { ButtonLink } from "@/components/ui/button";
import { ChipLink } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/empty-state";
import { Prose, SectionHeading } from "@/components/ui/primitives";
import { photoKeyFor } from "@/components/ui/scene";
import { toCard } from "@/lib/catalog/card";
import { comboPhoto } from "@/lib/catalog/combo-photo";
import { comboSavings } from "@/lib/catalog/combo-savings";
import { resolvedPartTitles } from "@/lib/catalog/combo-parts";
import { byCategory, bySuitability, resolveCurated, titleIncludes, type CuratedRule } from "@/lib/catalog/curated";
import { isTicketOption, landingLayoutFor, type LandingSection } from "@/lib/catalog/landing-layout";
import { bookableOnline, cardCue, priceDisplayFor } from "@/lib/catalog/price-display";
import { toPublicActivity } from "@/lib/catalog/public-activity";
import { getActivities, getActivitiesBySlugs, getCategories } from "@/lib/catalog/server";
import { PRICE_NOTE } from "@/lib/claims";
import { attractionBySlug } from "@/lib/data/collections";
import { combos } from "@/lib/data/combos";
import type { LandingPage } from "@/lib/data/landing-pages";
import { serializeJsonLd } from "@/lib/json-ld";
import type { Activity } from "@/lib/types";

/**
 * The rule a landing page's list falls back to when its curated slugs no
 * longer resolve: a tag, category or keyword that means the same thing as the
 * page (frontend review 140, FR-3). Pages not listed fall back to listings
 * whose title contains the page's intent label (for example "Burj Khalifa");
 * pages with no rule that fits (UPI, Indian travellers) have none.
 */
const FALLBACK: Record<string, CuratedRule | null> = {
  "dubai-activities-for-indians": null,
  "dubai-activities-with-upi": null,
  "last-minute-dubai-activities": (list) => list.filter((a) => a.fulfilmentMode === "instant" && !a.quoteOnly),
  "dubai-activities-with-hotel-pickup": (list) => list.filter((a) => a.pickupIncluded),
  "dubai-attraction-combos": byCategory("dubai-attractions"),
  "abu-dhabi-day-tours-from-dubai": titleIncludes("abu dhabi"),
  "desert-safari-dubai": byCategory("desert-safari"),
  "marina-cruise-dubai": byCategory("cruises-yachts"),
  "dubai-activities-for-families": bySuitability("kids"),
  "dubai-activities-for-couples": bySuitability("couples"),
  "luxury-experiences-in-dubai": byCategory("luxury-experiences"),
};

function fallbackFor(page: LandingPage): CuratedRule | undefined {
  if (page.slug in FALLBACK) return FALLBACK[page.slug] ?? undefined;
  return titleIncludes(page.intentLabel);
}

/** Id of a ticket page's in-page action; the sticky bar shows once it scrolls away. */
const ACTION_ID = "landing-action";

/** A ticket option as a comparison row: title, one meta line, its own price as the page shows it. */
function optionRow(a: Activity): ListingRow {
  return { ...activityRow(a), price: priceDisplayFor(a) };
}

/**
 * SEO LANDING PAGE TEMPLATE
 *
 * Content comes from `src/lib/data/landing-pages.ts`; which sections a page
 * shows, and in what order, comes from `src/lib/catalog/landing-layout.ts`
 * (frontend review 140, FR-28; preview spec P07; build plan 11, B5-3). Pages
 * no longer share one skeleton:
 *
 *  - ticket pages lead with the ticket options as a comparison list, one
 *    action that follows the lead option's mode ("Book now" only when it books
 *    online), "Before you go" from the attraction's practical facts, then the
 *    questions;
 *  - intent pages lead with their listings or with their own body;
 *  - the last-minute page lists only what books online, with an empty state
 *    and a WhatsApp action when nothing does, and promises no availability.
 *
 * Removed for every page: the photo hero and its kicker (rupee prices on an
 * AED site), the benefits grid, the trust strip and sister-company cards, the
 * WhatsApp card and the floating button. One WhatsApp line with hours stays.
 *
 * Honesty (frontend review 140, B1-4): every list is resolved before it
 * renders and is skipped when nothing resolves; combos show only when their
 * parts resolve, with a saving only when computed, on the photo of a part
 * (`comboPhoto`); no price or reply time is written into the page copy, the
 * sticky bar or the WhatsApp line.
 *
 * URL, title and canonical are unchanged. JSON-LD follows what the page shows
 * (review L, B-2 and S-6): the ItemList names only the listings rendered
 * (`options` on ticket pages, `onlineNow` on the last-minute page, `listings`
 * on intent pages that show them) and is left out when that list is empty; the
 * FAQPage is left out when the page has no questions.
 */
export async function LandingPageView({ page }: { page: LandingPage }) {
  const layout = landingLayoutFor(page.slug);
  const has = (s: LandingSection) => layout.sections.includes(s);

  const catalogue = await getActivities();
  const { items: activities, source } = resolveCurated({
    slugs: page.activitySlugs,
    catalogue,
    min: 1,
    limit: 6,
    fallback: fallbackFor(page),
  });
  const hasActivities = source !== "none";

  // Last minute: only listings that book online now. No availability claim.
  const onlineNow =
    layout.kind === "last_minute"
      ? resolveCurated({
          slugs: page.activitySlugs,
          catalogue: catalogue.filter(bookableOnline),
          min: 1,
          limit: 6,
          fallback: (list) => [...list],
        }).items
      : [];
  const listings = layout.kind === "last_minute" ? onlineNow : hasActivities ? activities : [];

  // Ticket pages: the curated listings whose title names the ticket; the title rule only when none resolve.
  const options =
    layout.kind === "ticket"
      ? resolveCurated({
          slugs: page.activitySlugs,
          catalogue: catalogue.filter((a) => isTicketOption(a.title, layout.optionMatch)),
          min: 1,
          limit: 6,
          fallback: (list) => [...list],
        }).items
      : [];
  const optionLead = options[0];
  const optionCta = optionLead && cardCue(optionLead) === "Book now" ? "Book now" : "Check availability";
  const optionDisplay = optionLead ? priceDisplayFor(optionLead) : null;
  const optionNote =
    optionLead && bookableOnline(optionLead)
      ? PRICE_NOTE.instant
      : optionDisplay?.kind === "amount" && optionDisplay.note === "inquiry"
        ? PRICE_NOTE.inquiry
        : null;

  const attraction = layout.attractionSlug ? attractionBySlug(layout.attractionSlug) : undefined;
  const beforeYouGo = (attraction?.practical ?? []).filter((p) => hasCopy(p.label) && hasCopy(p.value)).slice(0, 5);

  const comparison = has("comparison") && page.comparison ? await getActivitiesBySlugs(page.comparison.slugs) : [];

  // A combo card borrows the photo of its first part not already on the page.
  const usedPhotos = new Set<string>();
  if (has("listings")) {
    for (const a of listings) {
      const key = a.images[0] ? photoKeyFor(a.images[0]) : null;
      if (key) usedPhotos.add(key);
    }
  }
  const pageCombos = combos
    .filter((c) => page.comboSlugs?.includes(c.slug))
    .map((combo) => {
      const included = catalogue.filter((a) => combo.includedSlugs.includes(a.slug));
      return { combo, included, resolution: comboSavings(combo, included) };
    })
    .filter((c) => c.resolution.state !== "incomplete")
    .map((c) => {
      const photo = comboPhoto(c.combo, c.included, (src) => usedPhotos.has(photoKeyFor(src) ?? src));
      const key = photoKeyFor(photo);
      if (key) usedPhotos.add(key);
      return { ...c, photo };
    });

  const allCategories = await getCategories();
  const related = page.relatedCategories
    .map((s) => allCategories.find((c) => c.slug === s))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const whatsapp = { intent: "general" as const, placement: `landing_${page.slug}` };
  // The empty states carry their own WhatsApp action; the closing line is then left out.
  const emptyWithWhatsApp =
    (layout.kind === "ticket" && options.length === 0) || (layout.kind === "last_minute" && onlineNow.length === 0);
  // The last-minute lead sentence says "These can be booked online now", so it shows only over a list.
  const summary = layout.kind === "last_minute" && onlineNow.length === 0 ? undefined : page.heroSub;

  // JSON-LD names only what the page renders (review L, B-2).
  const rendered = layout.kind === "ticket" ? options : has("listings") ? listings : [];
  const faqs = has("faq") ? page.faqs : [];
  const jsonLdGraph = [
    ...(faqs.length > 0
      ? [
          {
            "@type": "FAQPage",
            mainEntity: faqs.map((f) => ({
              "@type": "Question",
              name: f.q,
              acceptedAnswer: { "@type": "Answer", text: f.a },
            })),
          },
        ]
      : []),
    ...(rendered.length > 0
      ? [
          {
            "@type": "ItemList",
            itemListElement: rendered.map((a, i) => ({
              "@type": "ListItem",
              position: i + 1,
              url: `https://outlyy.com/activities/${a.slug}`,
              name: a.title,
            })),
          },
        ]
      : []),
  ];

  const sections: Record<LandingSection, () => ReactNode> = {
    options: () =>
      layout.kind === "ticket" ? (
        <section className="container-page pt-6 sm:pt-8" aria-labelledby="options-h">
          <h2 id="options-h" className="sr-only">
            Ticket options
          </h2>
          {optionLead ? (
            <>
              <ListingRowList rows={options.map(optionRow)} />
              <div id={ACTION_ID} className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
                <ButtonLink href={`/activities/${optionLead.slug}`} size="lg">
                  {optionCta}
                </ButtonLink>
                {optionNote ? <p className="text-sm text-ink-600">{optionNote}</p> : null}
              </div>
            </>
          ) : (
            <div className="max-w-2xl">
              <p className="text-[1.05rem] text-ink-800">We don&apos;t have {page.intentLabel} tickets listed right now.</p>
              <ButtonLink href="/categories/dubai-attractions" variant="outline" className="mt-4">
                See all attractions
              </ButtonLink>
              <WhatsAppLine
                className="mt-3"
                context={{ ...whatsapp, intent: "availability" }}
                lead="Tell us the date and we'll check with the operator."
              />
            </div>
          )}
        </section>
      ) : null,

    before_you_go: () =>
      beforeYouGo.length >= 3 ? (
        <section className="container-page pt-10 sm:pt-12" aria-labelledby="before-h">
          <div className="max-w-3xl">
            <h2 id="before-h" className="text-2xl sm:text-[1.875rem]">
              Before you go
            </h2>
            <dl className="mt-4 divide-y divide-ink-200 border-y border-ink-200">
              {beforeYouGo.map((p) => (
                <div key={p.label} className="grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                  <dt className="font-bold text-ink-900">{p.label}</dt>
                  <dd className="text-ink-700">{p.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      ) : null,

    listings: () => {
      if (layout.kind === "last_minute" && listings.length === 0) {
        return (
          <section className="container-page pt-6 sm:pt-8" id="experiences" aria-label="Experiences on this page">
            <EmptyState
              illustration="search"
              headingAs="h2"
              title="Nothing to book online for the next two days right now"
              body="Message us with your date and what you'd like to do, and we check with the operators."
              action={<WhatsAppButton context={{ ...whatsapp, intent: "availability" }} label="WhatsApp us" />}
              secondary={
                <ButtonLink href="/activities" variant="outline">
                  Browse all experiences
                </ButtonLink>
              }
            />
          </section>
        );
      }
      // Resolved before rendering (FR-3): nothing resolves, no section.
      if (listings.length === 0) return null;
      return (
        <section className="container-page pt-8 sm:pt-10" id="experiences" aria-labelledby="experiences-h">
          <SectionHeading id="experiences-h" title="Experiences on this page" />
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {listings.map((a, i) => (
              <ActivityCard key={a.slug} activity={toCard(a)} position={i + 1} source={`landing_${page.slug}`} />
            ))}
          </div>
        </section>
      );
    },

    // The decision aid; only with two or more to compare.
    comparison: () =>
      comparison.length >= 2 && page.comparison ? (
        <section className="container-page pt-10 sm:pt-12">
          {/* ComparisonTable is a Client Component: strip the server-only supplier block before the listings cross into the RSC payload (security audit M3c). */}
          <ComparisonTable
            activities={comparison.map(toPublicActivity)}
            columns={page.comparison.columns}
            heading={page.comparison.heading}
            subhead={page.comparison.subhead}
          />
        </section>
      ) : null,

    combos: () =>
      pageCombos.length > 0 ? (
        <section className="container-page pt-10 sm:pt-12" aria-labelledby="lp-combos">
          <SectionHeading id="lp-combos" title="Packages worth considering" />
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {pageCombos.map(({ combo, photo, included, resolution }) => (
              <ComboCard
                key={combo.slug}
                combo={combo}
                photo={photo}
                resolution={resolution}
                includedCount={included.length}
                includedTitles={resolvedPartTitles(combo, included)}
              />
            ))}
          </div>
        </section>
      ) : null,

    // The page's own copy (PRD §7 quality gate: unique, useful, per page).
    body: () =>
      page.body.some(hasCopy) ? (
        <section className="mt-10 bg-shell py-10 sm:mt-12 sm:py-12" aria-labelledby="detail">
          <div className="container-page">
            <div className="mx-auto max-w-3xl">
              <h2 id="detail" className="text-2xl sm:text-3xl">
                {page.h1}: what you need to know
              </h2>
              <Prose className="mt-4">
                {page.body.filter(hasCopy).map((para, i) => (
                  <p key={i}>{para}</p>
                ))}
              </Prose>
            </div>
          </div>
        </section>
      ) : null,

    faq: () =>
      page.faqs.length > 0 ? (
        <section className="container-page pt-10 sm:pt-12" id="faq" aria-labelledby="faq-h">
          <div className="max-w-3xl">
            <SectionHeading id="faq-h" title="Common questions" />
            <Accordion items={page.faqs} />
          </div>
        </section>
      ) : null,

    links: () => (
      <section className="container-page pt-10 sm:pt-12" aria-labelledby="explore">
        <h2 id="explore" className="mb-4 text-xl">
          Keep exploring
        </h2>
        <div className="grid gap-6 sm:grid-cols-2">
          <nav aria-label="Related pages">
            <h3 className="mb-2 text-sm font-bold text-ink-900">Related pages</h3>
            <ul className="space-y-1">
              {page.internalLinks.map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900"
                  >
                    {l.label}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {related.length > 0 && (
            <nav aria-label="Related categories">
              <h3 className="mb-2 text-sm font-bold text-ink-900">Related categories</h3>
              <ul className="flex flex-wrap gap-2">
                {related.map((c) => (
                  <li key={c.slug}>
                    <ChipLink href={`/categories/${c.slug}`}>{c.name}</ChipLink>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>
      </section>
    ),
  };

  return (
    <>
      <PageView pageType="landing" landing props={{ landing_page: page.slug }} />

      <CategoryHeader
        crumbs={[{ label: "Home", href: "/" }, { label: page.intentLabel }]}
        title={page.h1}
        summary={summary}
      />

      <div className="pb-16">
        {layout.sections.map((s) => (
          <Fragment key={s}>{sections[s]()}</Fragment>
        ))}

        {!emptyWithWhatsApp && (
          <div className="container-page pt-10">
            <WhatsAppLine context={whatsapp} />
          </div>
        )}
      </div>

      {layout.kind === "ticket" && optionLead && optionDisplay && (
        <StickyLandingCTA
          label={`${page.intentLabel} tickets`}
          summary={<RowPrice display={optionDisplay} />}
          actionLabel={optionCta}
          href={`/activities/${optionLead.slug}`}
          watchId={ACTION_ID}
        />
      )}

      {jsonLdGraph.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd({ "@context": "https://schema.org", "@graph": jsonLdGraph }),
          }}
        />
      )}
    </>
  );
}
