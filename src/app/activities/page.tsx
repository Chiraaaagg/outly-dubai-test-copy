import type { Metadata } from "next";
import Link from "next/link";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { CategoryHeader } from "@/components/commerce/category-header";
import { toCard } from "@/lib/catalog/card";
import { FloatingWhatsApp, WhatsAppCard } from "@/components/commerce/whatsapp";
import { ChipLink } from "@/components/ui/chip";
import { getActivities, getCategories } from "@/lib/catalog/server";
import { searchActivities } from "@/lib/search";

export const metadata: Metadata = {
  title: "All Dubai Experiences. The Full OUTLYY Catalogue",
  description:
    "Every Dubai experience we sell, in one list, grouped by type.",
  alternates: { canonical: "/activities" },
};

/** Cards per category on this page; the rest are one "See all" away (FR-29). */
const CARDS_PER_CATEGORY = 6;
/** Of those, the cards shown on a phone before "See all" (preview P08). */
const CARDS_ON_PHONE = 2;

/**
 * FULL CATALOGUE (preview P08, plan 11 B5-2)
 *
 * The intro is one factual sentence with the number of experiences in the
 * categories below (frontend review 140, FR-15). No claim about how the
 * catalogue was chosen or how suppliers are checked: nothing on the page
 * backs one. Each category shows its first six cards (two on a phone) and a
 * "See all {n}" link to its own page, so the page stays short and the tab
 * order stays under 150 stops at 375px (FR-29).
 */
export const revalidate = 60;

export default async function ActivitiesIndexPage() {
  const [activities, categories] = await Promise.all([getActivities(), getCategories()]);
  const grouped = categories
    .map((c) => ({
      category: c,
      items: activities.filter((a) => a.categorySlug === c.slug),
      // "See all N" counts what the category page shows: primary and secondary
      // members, by the same rule (review L, S-4). The cards here stay primary only.
      seeAll: searchActivities({ category: c.slug }, activities).total,
    }))
    .filter((g) => g.items.length > 0);
  // The count is what this page lists: every listing whose category has a section below,
  // shown here or behind that section's "See all".
  const renderedCount = grouped.reduce((n, g) => n + g.items.length, 0);

  return (
    <>
      <PageView pageType="activities_index" props={{ result_count: activities.length }} />

      <CategoryHeader
        crumbs={[{ label: "Home", href: "/" }, { label: "All experiences" }]}
        title="All Dubai experiences"
        count={`${renderedCount} ${renderedCount === 1 ? "experience" : "experiences"}, grouped by type.`}
      >
        {grouped.length > 1 ? (
          <nav aria-label="Jump to a type" className="mt-4">
            <ul className="flex flex-wrap gap-2">
              {grouped.map(({ category: c }) => (
                <li key={c.slug}>
                  <ChipLink href={`#${c.slug}`}>{c.shortName}</ChipLink>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
      </CategoryHeader>

      <div className="container-page pb-16 pt-8">
        {grouped.map(({ category, items, seeAll }, groupIndex) => (
          <section key={category.slug} aria-labelledby={category.slug} className="mb-12">
            <div className="mb-5 flex items-baseline justify-between gap-4">
              {/* The jump chips land on the heading; -1 lets the browser move focus there too. */}
              <h2 id={category.slug} tabIndex={-1} className="max-w-2xl scroll-mt-32 text-2xl leading-tight sm:text-[1.75rem]">
                {category.name}
              </h2>
              <Link
                href={`/categories/${category.slug}`}
                // The ::after grows the hit area to 44px without moving the text off the heading's baseline.
                className="relative shrink-0 rounded text-sm font-semibold text-ink-900 underline decoration-ink-300 underline-offset-4 transition-[text-decoration-color] duration-150 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:decoration-ink-900"
              >
                See all {seeAll}
                <span className="sr-only"> {category.name}</span>
              </Link>
            </div>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {items.slice(0, CARDS_PER_CATEGORY).map((a, i) => (
                <ActivityCard
                  key={a.slug}
                  activity={toCard(a)}
                  position={i + 1}
                  source="activities_index"
                  // Past the first two on a phone: hidden there (and out of the tab order), shown from sm.
                  className={i >= CARDS_ON_PHONE ? "hidden sm:flex" : undefined}
                  // The first row of the first group is the only thing on
                  // screen at first paint; everything below it stays lazy.
                  priority={groupIndex === 0 && i < 3}
                />
              ))}
            </div>
          </section>
        ))}

        <WhatsAppCard
          context={{ intent: "general", placement: "activities_index" }}
          title="Not seeing what you had in mind?"
          body="Private charters, group arrangements and unusual requests aren't all published. Tell us what you're after and we'll tell you honestly whether we can do it."
        />

        <p className="mt-8 text-sm text-ink-600">
          Prefer to filter?{" "}
          <Link href="/search" className="-mx-1 px-1 -my-1.5 py-1.5 font-bold text-sun-700 underline underline-offset-2">
            Use search
          </Link>{" "}
          for dietary needs, pickup and price.
        </p>
      </div>

      <FloatingWhatsApp context={{ intent: "general", placement: "activities_index" }} raised />
    </>
  );
}
