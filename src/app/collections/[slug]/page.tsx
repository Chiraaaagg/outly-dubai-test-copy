import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { CategoryHeader } from "@/components/commerce/category-header";
import { toCard } from "@/lib/catalog/card";
import { CollectionCard } from "@/components/commerce/cards";
import { FloatingWhatsApp, WhatsAppCard } from "@/components/commerce/whatsapp";
import { Accordion } from "@/components/ui/accordion";
import { ButtonLink } from "@/components/ui/button";
import { ChipLink } from "@/components/ui/chip";
import { EmptyState, SectionHeading } from "@/components/ui/primitives";
import { COLLECTION_FALLBACK, resolveCurated } from "@/lib/catalog/curated";
import { getActivities } from "@/lib/catalog/server";
import { collections, collectionBySlug } from "@/lib/data/collections";
import type { Activity, Collection } from "@/lib/types";

export function generateStaticParams() {
  return collections.map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const c = collectionBySlug(slug);
  if (!c) return { title: "Collection not found" };
  return {
    title: `${c.name}. Dubai Experiences`,
    description: c.narrative.slice(0, 155),
    alternates: { canonical: `/collections/${c.slug}` },
  };
}

/** Fewer than this many experiences and a collection is not a list: the page shows the empty state (preview P04). */
const MIN_ITEMS = 3;

/**
 * The heading over a list built from a collection's rule, saying what the
 * rule is (preview P04, FR-3). Keyed like `COLLECTION_FALLBACK`; a rule
 * without its own line gets the plain one.
 */
const RULE_HEADING: Readonly<Record<string, string>> = {
  "dubai-with-kids": "Experiences tagged family-friendly by operators",
  "dubai-honeymoon": "Experiences tagged for couples by operators",
  "senior-friendly": "Experiences tagged senior-friendly by operators",
  "jain-veg-friendly": "Experiences tagged with vegetarian or Jain meals by operators",
  "luxury-dubai": "Experiences in our Luxury category",
};
const RULE_HEADING_DEFAULT = "Experiences that match this collection";

/**
 * The curated slugs that still resolve, else the collection's rule from
 * `COLLECTION_FALLBACK` (FR-3). Collections without a rule show the empty
 * state instead of a stand-in list.
 */
function resolveCollection(collection: Collection, catalogue: readonly Activity[], min: number) {
  return resolveCurated({ slugs: collection.activitySlugs, catalogue, min, fallback: COLLECTION_FALLBACK[collection.slug] });
}

const experiences = (n: number) => `${n} ${n === 1 ? "experience" : "experiences"}`;

/**
 * EDITORIAL COLLECTION (PRD §5.4B; preview P04, plan 11 B5-2)
 *
 * A compact header (breadcrumb, H1, the collection's short text, the count)
 * and the grid. The list is the curated slugs that still resolve when at
 * least three do; otherwise the collection's rule, under a heading that says
 * what the rule is; with fewer than three either way, the standard empty
 * state. Every count on screen is the number of cards rendered. No
 * "hand-picked", no claim about the order (frontend review 140, FR-3, FR-22).
 */
export default async function CollectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const collection = collectionBySlug(slug);
  if (!collection) notFound();

  const catalogue = await getActivities();
  const { items, source } = resolveCollection(collection, catalogue, MIN_ITEMS);
  // Other collections: a tile shows only with at least 3 resolved experiences.
  const others = collections
    .filter((c) => c.slug !== collection.slug)
    .map((c) => ({ collection: c, count: resolveCollection(c, catalogue, MIN_ITEMS).items.length }))
    .filter((c) => c.count >= MIN_ITEMS)
    .slice(0, 3);
  const dark = collection.tone === "premium";

  return (
    <>
      <PageView pageType="collection" props={{ landing_page: collection.slug }} />

      <CategoryHeader
        crumbs={[{ label: "Home", href: "/" }, { label: collection.name }]}
        title={collection.name}
        summary={collection.narrative}
        // The curated list is counted here; a rule-built list is counted under its own heading.
        count={source === "curated" ? experiences(items.length) : undefined}
      />

      <section className="container-page pb-12 pt-6" aria-labelledby={source === "none" ? undefined : "picks"}>
        {source === "none" ? (
          <EmptyState
            illustration="search"
            headingAs="h2"
            title="Nothing in this collection right now"
            body="Browse everything we sell, or message us with what you’d like to do."
            action={<ButtonLink href="/activities">Browse all experiences</ButtonLink>}
          />
        ) : (
          <>
            {source === "rule" ? (
              <SectionHeading
                id="picks"
                kicker={experiences(items.length)}
                title={RULE_HEADING[collection.slug] ?? RULE_HEADING_DEFAULT}
              />
            ) : (
              // H1 then H2 before the card titles (H3); the curated count is in the header (review L, S-3).
              <h2 id="picks" className="sr-only">
                Experiences
              </h2>
            )}
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {items.map((a, i) => (
                <ActivityCard
                  key={a.slug}
                  activity={toCard(a)}
                  position={i + 1}
                  source={`collection_${collection.slug}`}
                  priority={i === 0}
                />
              ))}
            </div>
          </>
        )}
      </section>

      {collection.faqs.length > 0 && (
        <section className="container-page pb-12">
          <div className="max-w-3xl">
            <SectionHeading title="Questions about this collection" />
            <Accordion items={collection.faqs} />
          </div>
        </section>
      )}

      <section className="container-page pb-16">
        <WhatsAppCard
          tone={dark ? "dark" : "light"}
          context={{ intent: dark ? "concierge" : "general", placement: `collection_${collection.slug}` }}
          title={dark ? "Want this planned end to end?" : "Want help picking?"}
          body={
            dark
              ? "A trip designer will build the itinerary around your dates."
              : "Tell us who's travelling, their ages, dietary needs and how much walking is realistic, and we'll build the plan and price it."
          }
        />

        {others.length > 0 && (
          <div className="mt-10">
            <SectionHeading title="Other collections" />
            <div className="grid gap-4 sm:grid-cols-3">
              {others.map(({ collection: c, count }) => (
                <CollectionCard key={c.slug} collection={c} count={count} />
              ))}
            </div>
          </div>
        )}

        <nav aria-label="Related links" className="mt-8">
          <ul className="flex flex-wrap gap-2">
            {[
              { label: "All experiences", href: "/activities" },
              { label: "Combos & packages", href: "/dubai-attraction-combos" },
              { label: "For Indian travellers", href: "/dubai-activities-for-indians" },
              { label: "Last-minute Dubai activities", href: "/last-minute-dubai-activities" },
            ].map((l) => (
              <li key={l.href}>
                <ChipLink href={l.href}>{l.label}</ChipLink>
              </li>
            ))}
          </ul>
        </nav>
      </section>

      <FloatingWhatsApp context={{ intent: "general", placement: "collection" }} raised />
    </>
  );
}
