import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageView } from "@/components/analytics/page-view";
import { CategoryHeader, hasCopy } from "@/components/commerce/category-header";
import { ListingRowList, activityRow } from "@/components/commerce/feature-band";
import { WhatsAppButton, WhatsAppLine } from "@/components/commerce/whatsapp";
import { Accordion } from "@/components/ui/accordion";
import { ButtonLink } from "@/components/ui/button";
import { ChipLink } from "@/components/ui/chip";
import { SectionHeading } from "@/components/ui/primitives";
import { resolveCurated, titleIncludes } from "@/lib/catalog/curated";
import { comboSavings } from "@/lib/catalog/combo-savings";
import { resolvedPartTitles } from "@/lib/catalog/combo-parts";
import { getActivities } from "@/lib/catalog/server";
import { WHATSAPP_HOURS_LINE } from "@/lib/claims";
import { attractions, attractionBySlug } from "@/lib/data/collections";
import { combos } from "@/lib/data/combos";
import { serializeJsonLd } from "@/lib/json-ld";

export function generateStaticParams() {
  return attractions.map((a) => ({ slug: a.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const a = attractionBySlug(slug);
  if (!a) return { title: "Attraction not found" };
  return {
    title: `${a.name}. Tickets, Prices & Practical Info`,
    description: a.blurb.slice(0, 155),
    alternates: { canonical: `/attractions/${a.slug}` },
  };
}

/** "A", "A and B", "A, B and C". */
function listJoin(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * ATTRACTION HUB (PRD §5.4; frontend review 140, FR-2, FR-3, FR-15, FR-22,
 * FR-28; preview spec P05; build plan 11, B5-3)
 *
 * The page answers which ticket to buy and how to visit:
 *
 *  - compact header (no photo, no text over a scrim), H1 "{name} tickets";
 *  - the ticket types as a comparison list (`ListingRowList`, one row per
 *    listing: title, one meta line, its price, each row one link). Tickets are
 *    the curated slugs that still resolve, else listings whose title names the
 *    attraction;
 *  - "Plan your visit" as one definition list, with "Also sold as a package"
 *    only for a package whose saving `comboSavings` verifies from today's part
 *    prices (owner change 3);
 *  - the questions, then one WhatsApp line with hours.
 *
 * When no ticket resolves the page says so plainly, with "See all attractions"
 * and a WhatsApp action; no heading prints over nothing. Removed: the photo
 * hero, the combo band and combo grid, the three practical cards, the
 * sold-out WhatsApp card and the floating button.
 *
 * URL, title, canonical and the FAQPage JSON-LD are unchanged.
 */
export default async function AttractionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const attraction = attractionBySlug(slug);
  if (!attraction) notFound();

  const catalogue = await getActivities();
  // Keyword rule: the attraction's own name (before any "&" pairing) in the listing title.
  const { items: tickets, source } = resolveCurated({
    slugs: attraction.activitySlugs,
    catalogue,
    min: 1,
    fallback: titleIncludes((attraction.name.split("&")[0] ?? "").trim()),
  });
  const hasTickets = source !== "none";

  // "Also sold as a package": only a package whose saving verifies today (FR-2).
  const savingCombo = combos
    .filter((c) => c.includedSlugs.some((s) => attraction.activitySlugs.includes(s)))
    .map((combo) => {
      const included = catalogue.filter((a) => combo.includedSlugs.includes(a.slug));
      return { combo, included, resolution: comboSavings(combo, included) };
    })
    .filter((c) => c.resolution.state !== "incomplete")
    .find((c) => c.resolution.state === "saving");
  const packageWith = savingCombo
    ? resolvedPartTitles(
        savingCombo.combo,
        savingCombo.included.filter((a) => !attraction.activitySlugs.includes(a.slug)),
      )
    : [];

  const plan = [
    ...attraction.practical,
    { label: "Best time to go", value: attraction.bestTime },
    ...(attraction.practical.some((p) => /getting there/i.test(p.label))
      ? []
      : [{ label: "Getting there", value: attraction.gettingThere }]),
  ].filter((p) => hasCopy(p.label) && hasCopy(p.value));

  const whatsapp = { intent: "availability" as const, placement: `attraction_${attraction.slug}` };

  return (
    <>
      <PageView pageType="attraction" props={{ landing_page: attraction.slug }} />

      <CategoryHeader
        crumbs={[
          { label: "Home", href: "/" },
          { label: "Attractions", href: "/categories/dubai-attractions" },
          { label: attraction.name },
        ]}
        title={`${attraction.name} tickets`}
        summary={attraction.blurb}
      />

      <div className="pb-16">
        <section className="container-page pt-6 sm:pt-8" aria-labelledby="tickets">
          <h2 id="tickets" className="sr-only">
            Ticket types
          </h2>
          {hasTickets ? (
            <ListingRowList rows={tickets.map(activityRow)} />
          ) : (
            <div className="max-w-2xl">
              <p className="text-[1.05rem] leading-relaxed text-ink-800">
                We don&apos;t have {attraction.name} tickets listed right now.
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <ButtonLink href="/categories/dubai-attractions" variant="outline">
                  See all attractions
                </ButtonLink>
                <WhatsAppButton context={whatsapp} label="WhatsApp us" />
              </div>
              <p className="mt-3 text-sm leading-relaxed text-ink-600">
                Tell us the date and we&apos;ll check with the operator. {WHATSAPP_HOURS_LINE}.
              </p>
            </div>
          )}
        </section>

        {(plan.length > 0 || savingCombo) && (
          <section className="container-page pt-10 sm:pt-12" aria-labelledby="plan">
            <div className="max-w-3xl">
              <h2 id="plan" className="text-2xl sm:text-[1.875rem]">
                Plan your visit
              </h2>
              {plan.length > 0 && (
                <dl className="mt-4 divide-y divide-ink-200 border-y border-ink-200">
                  {plan.map((p) => (
                    <div key={p.label} className="grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
                      <dt className="font-bold text-ink-900">{p.label}</dt>
                      <dd className="text-ink-700">{p.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {savingCombo && savingCombo.resolution.state === "saving" && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-[var(--radius-control)] border border-ink-200 bg-shell px-4 py-3">
                  <p className="text-[0.95rem] text-ink-800">
                    <b className="font-bold text-ink-900">Also sold as a package</b>
                    {packageWith.length > 0 ? ` with ${listJoin(packageWith)}.` : "."}
                  </p>
                  <Link
                    href={`/combos/${savingCombo.combo.slug}`}
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900"
                  >
                    See the package
                  </Link>
                </div>
              )}
            </div>
          </section>
        )}

        {attraction.faqs.length > 0 && (
          <section className="container-page pt-10 sm:pt-12" aria-labelledby="attraction-faq">
            <div className="max-w-3xl">
              <SectionHeading id="attraction-faq" title="Common questions" />
              <Accordion items={attraction.faqs} />
            </div>
          </section>
        )}

        {hasTickets && (
          <div className="container-page pt-10">
            <WhatsAppLine context={whatsapp} />
          </div>
        )}

        <nav aria-label="Other attractions" className="container-page pt-10">
          <ul className="flex flex-wrap gap-2">
            {attractions
              .filter((a) => a.slug !== attraction.slug)
              .map((a) => (
                <li key={a.slug}>
                  <ChipLink href={`/attractions/${a.slug}`}>{a.name}</ChipLink>
                </li>
              ))}
          </ul>
        </nav>
      </div>

      {/* FAQPage only with the questions this page renders: an empty one is invalid (review L, S-6). */}
      {attraction.faqs.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd({
              "@context": "https://schema.org",
              "@type": "FAQPage",
              mainEntity: attraction.faqs.map((f) => ({
                "@type": "Question",
                name: f.q,
                acceptedAnswer: { "@type": "Answer", text: f.a },
              })),
            }),
          }}
        />
      )}
    </>
  );
}
