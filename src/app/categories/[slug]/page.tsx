import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { CategoryHeader, hasCopy, hasMoreThanSummary, summarySentence } from "@/components/commerce/category-header";
import { toCard } from "@/lib/catalog/card";
import { ActiveFilterPills, FilterSidebar, FilterToolbar } from "@/components/commerce/filters";
import { FloatingWhatsApp, WhatsAppCard } from "@/components/commerce/whatsapp";
import { Accordion } from "@/components/ui/accordion";
import { ButtonLink } from "@/components/ui/button";
import { ChipLink } from "@/components/ui/chip";
import { Alert, EmptyState, Prose, SectionHeading } from "@/components/ui/primitives";
import { getActivities, getCategories, getCategoryBySlug } from "@/lib/catalog/server";
import { parsePriceCcy, searchActivities } from "@/lib/search";
import { serializeJsonLd } from "@/lib/json-ld";
import type { Dietary, SearchFilters, SortKey, Suitability } from "@/lib/types";
import { Suspense } from "react";

export const revalidate = 60;

export async function generateStaticParams() {
  return (await getCategories()).map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const category = await getCategoryBySlug(slug);
  if (!category) return { title: "Category not found" };
  return {
    // The root layout adds "| OUTLYY"; no price promise in the title (FR-14).
    title: category.name,
    // A stored "." is not a description: leave it to the site default (FR-30).
    description: hasCopy(category.intro) ? category.intro.slice(0, 155) : undefined,
    alternates: { canonical: `/categories/${category.slug}` },
  };
}

/**
 * CATEGORY PAGE (functional type — PRD §5.4A; preview P03, plan 11 B5-2)
 *
 * A filtered search with the category's own copy around it. The listings
 * lead: a compact header on sand (breadcrumb, H1, a one-sentence summary
 * with "Read more", the count), the filter toolbar, then the grid in the
 * first screen at 375px. Below the grid, "About" is one 68ch column and
 * renders only when the intro says more than the summary; the FAQ renders
 * only when the category has questions. A category with no copy (Super
 * Saver) shows the header and the grid and no empty heading (FR-30, FR-33).
 *
 * Rendered server-side and crawlable without JavaScript (AC-CAT-02) — the
 * filter components are the only client code and they merely write to the URL.
 */
export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const category = await getCategoryBySlug(slug);
  if (!category) notFound();
  const [allActivities, allCategories] = await Promise.all([getActivities(), getCategories()]);

  const get = (k: string) => (Array.isArray(sp[k]) ? sp[k]?.[0] : (sp[k] as string | undefined));
  const list = (k: string) => (get(k) ?? "").split(",").filter(Boolean);

  const filters: SearchFilters = {
    category: category.slug,
    when: get("when") as SearchFilters["when"],
    maxPrice: get("maxPrice") ? Number(get("maxPrice")) : undefined,
    priceCcy: parsePriceCcy(get("priceCcy")),
    dietary: list("dietary") as Dietary[],
    suitability: list("suitability") as Suitability[],
    privateOnly: get("privateOnly") === "1",
    pickup: get("pickup") === "1",
    instant: get("instant") === "1",
    freeCancellation: get("freeCancellation") === "1",
    duration: get("duration") as SearchFilters["duration"],
    rating: get("rating") ? Number(get("rating")) : undefined,
    sort: (get("sort") as SortKey) ?? "recommended",
  };

  const result = searchActivities(filters, allActivities);
  // The header counts the whole category, by the same matching rule the grid uses; the
  // toolbar carries the filtered count.
  const categoryTotal = searchActivities({ category: category.slug }, allActivities).total;
  const related = category.relatedSlugs
    .map((s) => allCategories.find((c) => c.slug === s))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const summary = summarySentence(category.intro);
  const showAbout = hasMoreThanSummary(category.intro);
  const faqs = category.faqs.filter((f) => hasCopy(f.q) && hasCopy(f.a));

  return (
    <>
      <PageView
        pageType="category"
        props={{ activity_category: category.slug, result_count: result.total }}
      />

      <CategoryHeader
        crumbs={[{ label: "Home", href: "/" }, { label: category.shortName }]}
        title={category.name}
        summary={summary}
        count={`${categoryTotal} ${categoryTotal === 1 ? "experience" : "experiences"}`}
      />

      {/*
       * Catalogue area (audit S06): the sticky filter sidebar starts at the top
       * of this grid on desktop; on phones the toolbar sits right under the
       * header so the first card is in the first screen.
       */}
      <div className="container-page grid grid-safe gap-8 pb-10 pt-4 sm:pt-6 lg:grid-cols-[17rem_1fr]">
        <Suspense fallback={<div className="hidden lg:block" />}>
          <FilterSidebar resultCount={result.total} />
        </Suspense>

        <div className="min-w-0">
          {/* H1 then H2 before the card titles (H3) on every width; "Filters" is desktop only (review L, S-3).
              tabIndex -1: focus lands here when the last applied filter is removed (Batch 2 review). */}
          <h2 id="category-results-title" tabIndex={-1} className="sr-only">Experiences</h2>
          <Suspense fallback={null}>
            <FilterToolbar resultCount={result.total} />
            <ActiveFilterPills headingId="category-results-title" />
          </Suspense>

          {result.activities.length > 0 ? (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {result.activities.map((a, i) => (
                <ActivityCard
                  key={a.slug}
                  activity={toCard(a)}
                  position={i + 1}
                  source="category_grid"
                  // The first card is on screen at first paint on a phone.
                  priority={i === 0}
                />
              ))}
            </div>
          ) : result.relaxed ? (
            <div>
              <Alert tone="info" title="No exact matches in this category" className="mb-5">
                {result.relaxed.message}
              </Alert>
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
                {result.relaxed.activities.map((a, i) => (
                  <ActivityCard key={a.slug} activity={toCard(a)} position={i + 1} source="category_relaxed" />
                ))}
              </div>
            </div>
          ) : (
            <EmptyState
              illustration="filters"
              headingAs="h2"
              title="Nothing matches those filters here"
              body="Try removing a filter, or ask us. We can often arrange something that isn't in the public catalogue."
              action={<ButtonLink href={`/categories/${category.slug}`}>Clear filters</ButtonLink>}
            />
          )}
        </div>
      </div>

      {/* The category's own copy, one 68ch column, only when it says more than the summary (FR-22). */}
      {showAbout ? (
        <section className="container-page pb-10" aria-labelledby="about">
          <div className="max-w-[68ch]">
            <SectionHeading id="about" title={`About ${category.name}`} />
            <Prose>
              <p>{category.intro.trim()}</p>
            </Prose>
          </div>
        </section>
      ) : null}

      {faqs.length > 0 ? (
        <section className="container-page pb-10" aria-labelledby="cat-faq">
          <div className="max-w-3xl">
            <SectionHeading id="cat-faq" title="Common questions" />
            <Accordion items={faqs} />
          </div>
        </section>
      ) : null}

      {/* WhatsApp + internal links */}
      <section className="container-page pb-16">
        <WhatsAppCard
          context={{ intent: "general", placement: `category_${category.slug}` }}
          title="Not sure which one to pick?"
          body="Tell us who's coming, their ages, dietary needs and mobility. We'll tell you honestly which one suits your group, then book it for you if you'd like."
        />

        <nav aria-label="Related categories" className="mt-8">
          <h2 className="mb-3 text-lg">Related categories</h2>
          <ul className="flex flex-wrap gap-2">
            {related.map((c) => (
              <li key={c.slug}>
                <ChipLink href={`/categories/${c.slug}`}>{c.name}</ChipLink>
              </li>
            ))}
            <li>
              <ChipLink href="/dubai-attraction-combos">Combos &amp; packages</ChipLink>
            </li>
          </ul>
        </nav>
      </section>

      <FloatingWhatsApp context={{ intent: "general", placement: "category" }} raised />

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd({
            "@context": "https://schema.org",
            "@graph": [
              // FAQPage only with the questions this page renders: an empty one is invalid.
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
              {
                "@type": "BreadcrumbList",
                itemListElement: [
                  { "@type": "ListItem", position: 1, name: "Home", item: "https://outlyy.com/" },
                  { "@type": "ListItem", position: 2, name: category.name },
                ],
              },
            ],
          }),
        }}
      />
    </>
  );
}
