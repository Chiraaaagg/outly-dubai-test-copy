import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { toCard } from "@/lib/catalog/card";
import { toPublicActivity } from "@/lib/catalog/public-activity";
import { ComboCard } from "@/components/commerce/cards";
import { StickyBookingBar } from "@/components/commerce/booking-widget";
import { BookingHost, BookingWidgetHost } from "@/components/commerce/booking-widget-host";
import { BookingEntry } from "@/components/commerce/booking-entry";
import { FactsRow } from "@/components/commerce/facts-row";
import { HotelCheck } from "@/components/commerce/hotel-check";
import { TicketTerms } from "@/components/commerce/ticket-terms";
import { InclusionsSection } from "@/components/commerce/inclusions-section";
import { parseRestoreReason, parseRetimeId } from "@/lib/start-time-retry";
import { Gallery } from "@/components/commerce/gallery";
import { PriceBlock } from "@/components/commerce/price";
import { listingPaxAges, listingSellsChildren, listingSellsInfants } from "@/lib/pax-ages";
import { SisterBrandLine } from "@/components/commerce/sister-reviews";
import { Accordion } from "@/components/ui/accordion";
import { Breadcrumbs, Card, SectionHeading } from "@/components/ui/primitives";
import { Rail, RailItem } from "@/components/ui/rail";
import { getActivities, getActivityBySlug, getActivitiesBySlugs, getCategoryBySlug } from "@/lib/catalog/server";
import { resolveRetiredSlug } from "@/lib/catalog/redirects";
import { openDatedTicketFor, renderedModeFor } from "@/lib/catalog/eligibility";
import { combos } from "@/lib/data/combos";
import { comboSavings, resolvedPartCount } from "@/lib/catalog/combo-savings";
import { comboPhoto } from "@/lib/catalog/combo-photo";
import { resolvedPartTitles } from "@/lib/catalog/combo-parts";
import { cancellationSummary, customerSafeFaqs, listingMetadata } from "@/lib/catalog/listing-copy";
import { listingFacts } from "@/lib/catalog/listing-facts";
import { contentLines, itineraryStops, meetingSection, productSections } from "@/lib/catalog/section-rules";
import { priceDisplayFor } from "@/lib/catalog/price-display";
import { emergencyDisplay } from "@/lib/site-config";
import type { Activity } from "@/lib/types";
import { dubaiToday, formatDuration } from "@/lib/utils";
import { productOfferJsonLd, serializeJsonLd } from "@/lib/json-ld";

export const revalidate = 60;

export async function generateStaticParams() {
  return (await getActivities()).map((a) => ({ slug: a.slug }));
}

/**
 * The listing as the page renders it: the mode read now, not the cached
 * snapshot's (N6), and the open-dated flag from the live offer (doc 29
 * Batch 5). Metadata and page read the same object.
 */
async function renderedActivity(cached: Activity): Promise<{ activity: Activity; openDatedTicket: boolean }> {
  const openDatedTicket = await openDatedTicketFor(cached.productId);
  const activity: Activity = {
    ...cached,
    fulfilmentMode: await renderedModeFor(cached),
    ...(openDatedTicket ? { openDatedTicket: true } : {}),
  };
  return { activity, openDatedTicket };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const cached = await getActivityBySlug(slug);
  if (!cached) return { title: "Activity not found" };
  const { activity } = await renderedActivity(cached);
  // Built from the page's own fields (FR-11): the supplier SEO fields carried ratings, review counts and prices.
  const { title, description } = listingMetadata(activity, { mode: activity.fulfilmentMode });
  return {
    title,
    description,
    alternates: { canonical: `/activities/${activity.slug}` },
    // Doc 30 §3.4 (D8): an imported listing stays out of search until a person has reviewed it.
    ...(activity.noindex ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      title,
      description,
      type: "website",
    },
  };
}

/**
 * ACTIVITY DETAIL PAGE (ADP)
 *
 * Frontend review 140, preview P09 to P12, build plan 11 package B3-4. One
 * order for every listing: gallery, title, facts row, price, the mobile
 * booking entry, what's included, how the day runs, pickup or meeting point,
 * cancellation, good to know, FAQ, then the cross-sell, similar experiences
 * and the sister-company line. A section with nothing to say is not printed
 * (`section-rules`). From 1024px the booking widget sits in the right column
 * and stays in view (sticky); below it, the widget lives in the booking sheet
 * that the mobile entry and the sticky bar open. One WhatsApp control per
 * page, inside the widget.
 *
 * `BookingHost` wraps the page body, so the entry, the widget and the bar
 * share one selection. Title, canonical URL and JSON-LD are unchanged.
 */
export default async function ActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ date?: string; retime?: string; change?: string }>;
}) {
  const { slug } = await params;
  const { date, retime, change } = await searchParams;
  const cached = await getActivityBySlug(slug);
  if (!cached) {
    // Doc 30 §3.9 (D12): a retired listing's slug goes to its replacement (permanent) or its category page.
    const retired = await resolveRetiredSlug(slug);
    if (retired?.permanent) permanentRedirect(retired.to);
    if (retired) redirect(retired.to);
    notFound();
  }
  // The facts and the booking widget follow the mode read now, not the cached snapshot's (N6).
  // Doc 29 Batch 5: an open-dated ticket states its validity and that it is non-refundable once issued, on the page,
  // in the widget and (carried on the cart line) in the trip and checkout (review 86 B5-03).
  const { activity, openDatedTicket } = await renderedActivity(cached);

  const category = await getCategoryBySlug(activity.categorySlug);
  const relatedAll = await getActivitiesBySlugs(activity.relatedSlugs);
  const related = relatedAll.slice(0, 4);
  const goesWell = relatedAll.slice(0, 2);
  // A package is offered only when every part resolves to a live, priced listing (FR-2, owner change 3).
  const comboCandidates = combos.filter((c) => activity.comboSlugs.includes(c.slug));
  const comboParts = comboCandidates.length
    ? await getActivitiesBySlugs([...new Set(comboCandidates.flatMap((c) => c.includedSlugs))])
    : [];
  const linkedCombos = comboCandidates
    .map((combo) => ({ combo, resolution: comboSavings(combo, comboParts) }))
    .filter((c) => c.resolution.state !== "incomplete");

  const priceDisplay = priceDisplayFor(activity, { surface: "page" });
  const cancellation = cancellationSummary(activity, activity.fulfilmentMode);
  // Supplier FAQs that send customers to another site are dropped; the accordion and the JSON-LD read the same list (FR-13).
  const faqs = customerSafeFaqs(activity.faqs);
  const emergency = emergencyDisplay();

  // Owner change 1: "Instant confirmation" only where isInstantConfirmation says so (inside listingFacts). No pills (C5).
  const facts = listingFacts(activity);
  const sections = productSections({ ...activity, faqs });
  const stops = itineraryStops(activity.itinerary);
  const meeting = meetingSection(activity);
  const goodToKnow = contentLines(activity.importantInfo);
  // "Check my hotel" reads the operator's pickup list for the chosen option, so it needs the product and an option.
  const hotelCheck = activity.pickupIncluded && !!activity.productId && activity.variants.length > 0;

  // M3b: the booking widgets are Client Components, so the object handed to them is serialised into the
  // RSC payload. Strip the server-only supplier block first (the list endpoint was fixed in Batch 2). The
  // server-side code above and the JSON-LD below keep using the full `activity`.
  const publicActivity = toPublicActivity(activity);

  return (
    <>
      <PageView
        pageType="adp"
        viewEvent="activity_viewed"
        props={{
          activity_slug: activity.slug,
          activity_category: activity.categorySlug,
          tier: activity.tier,
          price: activity.price.adult.inr,
          currency: "INR",
        }}
      />

      <BookingHost activity={publicActivity} initialDate={date} today={dubaiToday()}>
        <div className="container-page pt-4">
          <Breadcrumbs
            items={[
              { label: "Home", href: "/" },
              { label: category?.shortName ?? "Activities", href: `/categories/${activity.categorySlug}` },
              { label: activity.title },
            ]}
            className="mb-3"
          />
        </div>

        <div className="container-page grid grid-safe gap-8 pb-8 lg:grid-cols-[1.55fr_1fr] lg:items-start">
          {/* ------------------------------------------------------------- MAIN */}
          <div className="min-w-0">
            <Gallery images={activity.images} alt={activity.imageAlt} video={activity.video} name={activity.title} />

            <h1 className="mt-6 text-[1.75rem] leading-tight sm:text-[2.1rem]">{activity.title}</h1>
            {activity.currentlyUnavailable && (
              // Doc 30 N3 (D19): the supplier tour is gone; the listing sells as an inquiry only. First thing after the title (P12).
              // The booking area keeps the inquiry button and adds "Ask us about dates" (WhatsApp) beside it.
              <div role="status" className="mt-3 rounded-[var(--radius-card)] border border-ink-200 bg-paper px-3 py-2 text-sm text-ink-700">
                <p>
                  <strong className="font-semibold text-ink-900">Currently unavailable.</strong> Send us an inquiry and our team will suggest dates or a similar experience.
                </p>
                {related.length > 0 && (
                  <a href="#related" className="mt-1 inline-flex min-h-11 items-center font-bold text-sun-700 underline underline-offset-4">
                    See similar experiences
                  </a>
                )}
              </div>
            )}
            <p className="mt-2 text-[1.02rem] leading-relaxed text-ink-600">{activity.subtitle}</p>

            <FactsRow
              facts={facts}
              pickupAction={
                hotelCheck ? (
                  // The disclosure's id (HOTEL_CHECK_ID in hotel-check.tsx); following the link opens it.
                  <a href="#check-hotel" className="inline-flex min-h-11 items-center text-sm font-bold text-sun-700 underline underline-offset-4">
                    Check my hotel
                  </a>
                ) : null
              }
            />

            <PriceBlock display={priceDisplay} band={activity.price} ages={listingPaxAges(activity)} childrenSold={listingSellsChildren(activity)} infantsSold={listingSellsInfants(activity)} size="xl" className="mt-5" />

            {/* Phones: date, guests and one action right after the price; they open the booking sheet. Hidden from 1024px. */}
            <BookingEntry activity={publicActivity} className="mt-4" />

            {/* What's included and what isn't. Not printed when both lists are empty. */}
            <InclusionsSection inclusions={activity.inclusions} exclusions={activity.exclusions} />

            {/* How the day runs: only with two or more timed stops. */}
            {sections.itinerary && (
              <section className="mt-8" aria-labelledby="itinerary">
                <h2 id="itinerary" className="text-2xl">
                  How the day runs
                </h2>
                <ol className="mt-4 space-y-0">
                  {stops.map((stop, i) => (
                    <li key={`${i}-${stop.title}`} className="flex gap-4">
                      <div className="flex flex-col items-center">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sun-100 font-display text-sm font-bold text-sun-700">
                          {i + 1}
                        </span>
                        {i < stops.length - 1 && <span aria-hidden="true" className="my-1 w-0.5 flex-1 bg-ink-200" />}
                      </div>
                      <div className="pb-6">
                        <p className="text-xs font-extrabold uppercase tracking-[0.1em] text-ink-500">
                          {stop.time}
                          {stop.durationMin ? ` · ${formatDuration(stop.durationMin)}` : ""}
                        </p>
                        <h3 className="mt-0.5 text-[1.02rem] leading-snug">{stop.title}</h3>
                        {stop.detail && <p className="mt-1 text-sm leading-relaxed text-ink-600">{stop.detail}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {/* Pickup or meeting point: the covered areas only when listed; "Check my hotel" when the list can be read. */}
            {meeting && (
              <section className="mt-8" aria-labelledby="meeting">
                <h2 id="meeting" className="text-2xl">
                  {meeting.kind === "pickup" ? "Pickup & transfers" : "Where to meet"}
                </h2>
                <Card className="mt-4 p-5">
                  {meeting.meetingPoint && (
                    <p className="text-sm leading-relaxed text-ink-700">
                      <strong className="font-bold text-ink-900">Meeting point:</strong> {meeting.meetingPoint}
                    </p>
                  )}
                  {meeting.kind === "pickup" && (
                    <>
                      {meeting.zones.length > 0 && (
                        <>
                          <p className={meeting.meetingPoint ? "mt-3 text-sm font-bold text-ink-900" : "text-sm font-bold text-ink-900"}>Pickup areas covered</p>
                          <ul className="mt-1.5 flex flex-wrap gap-1.5">
                            {meeting.zones.map((z) => (
                              <li key={z} className="rounded-full border border-ink-200 bg-shell px-2.5 py-1 text-xs font-semibold text-ink-700">
                                {z}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                      {/* The "chosen at checkout" sentence is printed by HotelCheck once the pickup list has loaded (review S4). */}
                      {hotelCheck && activity.productId && (
                        <HotelCheck productId={activity.productId} variants={activity.variants} instant={activity.fulfilmentMode === "instant"} />
                      )}
                      {/* Only the emergency line, and only when one is configured (D-2: no refund or dispatch promise). */}
                      {emergency && (
                        <p className="mt-3 rounded-[var(--radius-control)] bg-lagoon-50 p-3 text-sm leading-relaxed text-lagoon-700">
                          <strong className="font-bold">If the driver is late:</strong> call{" "}
                          <a href={`tel:${emergency.replace(/[^\d+]/g, "")}`} className="-mx-1 px-1 -my-1.5 py-1.5 font-bold underline underline-offset-2">
                            {emergency}
                          </a>
                          .
                        </p>
                      )}
                    </>
                  )}
                </Card>
              </section>
            )}

            {/* Cancellation, in plain language. */}
            <section className="mt-8" aria-labelledby="cancellation">
              <h2 id="cancellation" className="text-2xl">
                Cancellation
              </h2>
              {/* An open-dated ticket's terms replace the policy sentence, which may promise a free cancellation (review 86 B5-04). */}
              {openDatedTicket ? (
                <TicketTerms inquiry={activity.fulfilmentMode !== "instant"} />
              ) : (
                <>
                  {/* One sentence per policy type, from the fields (FR-12); the supplier's free text is not shown. */}
                  <p className="mt-3 max-w-[68ch] text-sm leading-relaxed text-ink-700">{cancellation.sentence}</p>
                  {cancellation.selfService && (
                    <p className="mt-3 text-xs text-ink-500">
                      You can cancel yourself from{" "}
                      <Link href="/manage-booking" className="relative after:absolute after:-inset-x-1 after:-inset-y-4 after:content-[''] font-bold text-sun-700 underline">
                        Manage booking
                      </Link>
                      . The exact refund amount and credit date are shown before you confirm.
                    </p>
                  )}
                </>
              )}
            </section>

            {/* Good to know: the food note and the listing's own notes, only when there are some. */}
            {(sections.goodToKnow || sections.food) && (
              <section className="mt-8" aria-labelledby="good-to-know">
                <h2 id="good-to-know" className="text-2xl">
                  Good to know
                </h2>
                {sections.food && (
                  <div className="mt-3 max-w-[68ch] text-sm leading-relaxed text-ink-700">
                    <p>
                      <strong className="font-bold text-ink-900">Food:</strong> {activity.mealNote}
                    </p>
                    {activity.dietary.length > 0 && (
                      <p className="mt-1">
                        {activity.dietary
                          .map((d) => (d === "non-veg" ? "Non-veg" : d === "jain" ? "Jain (no onion/garlic)" : d === "veg" ? "Pure vegetarian" : "Halal"))
                          .join(" · ")}
                      </p>
                    )}
                  </div>
                )}
                {goodToKnow.length > 0 && (
                  <ul className="mt-3 space-y-2">
                    {goodToKnow.map((line, i) => (
                      <li key={`${i}-${line}`} className="flex max-w-[68ch] gap-2.5 text-sm leading-relaxed text-ink-700">
                        <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sun-500" />
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* FAQ: the accordion and the FAQPage JSON-LD read the same list, so the counts match. */}
            {faqs.length > 0 && (
              <section className="mt-10" aria-labelledby="faq">
                <SectionHeading id="faq" title="Questions about this experience" />
                <Accordion items={faqs} />
              </section>
            )}

            {/* Cross-sell, placed after the decision content. No behavioural claim (owner change 3). */}
            {goesWell.length > 0 && (
              <section className="mt-10" aria-labelledby="together">
                <SectionHeading id="together" title="Goes well with this" />
                <div className="grid gap-4 sm:grid-cols-2">
                  {goesWell.map((a, i) => (
                    <ActivityCard key={a.slug} activity={toCard(a)} layout="compact" position={i + 1} source="adp_cross_sell" />
                  ))}
                </div>
              </section>
            )}

            {/* Combo upsell: only packages whose parts all resolve; a saving shows only when computed (owner change 3). */}
            {linkedCombos.length > 0 && (
              <section className="mt-8" aria-labelledby="combo-upsell">
                <SectionHeading id="combo-upsell" title="Also sold as a package" />
                <div className="grid gap-4 sm:grid-cols-2">
                  {linkedCombos.map(({ combo, resolution }) => (
                    <ComboCard
                      key={combo.slug}
                      combo={combo}
                      resolution={resolution}
                      // A part's photo, never one this listing's gallery already shows (FR-25).
                      photo={comboPhoto(combo, comboParts, (src) => activity.images.includes(src))}
                      includedCount={resolvedPartCount(combo, comboParts)}
                      includedTitles={resolvedPartTitles(combo, comboParts)}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* ---------------------------------------------------------- SIDEBAR */}
          {/* No id here: the widget's slot carries id="book" in the column and in the sheet. */}
          <aside className="min-w-0 lg:sticky lg:top-(--header-offset)">
            <BookingWidgetHost
              activity={publicActivity}
              initialDate={date}
              retimeItemId={parseRetimeId(retime) ?? undefined}
              restoreReason={parseRestoreReason(change)}
              similarHref={related.length > 0 ? "#related" : undefined}
            />
          </aside>
        </div>

        {/* Similar experiences */}
        {related.length > 0 && (
          <section className="container-page pb-8" aria-labelledby="related">
            <SectionHeading id="related" title="Similar experiences" href={`/categories/${activity.categorySlug}`} />
            <Rail ariaLabel="Similar experiences">
              {related.map((a, i) => (
                <RailItem key={a.slug}>
                  <ActivityCard activity={toCard(a)} layout="rail" position={i + 1} source="adp_related" />
                </RailItem>
              ))}
            </Rail>
          </section>
        )}

        {/* OUTLYY has no reviews of its own yet: one line about the sister company's, with a link (D-8). */}
        <div className="container-page pb-16">
          <SisterBrandLine />
        </div>

        <StickyBookingBar activity={publicActivity} />
      </BookingHost>

      {/* Structured data: Product + FAQ + Breadcrumbs (AC-ADP-07). The FAQ is the same filtered list as the accordion. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd({
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "Product",
                name: activity.title,
                description: activity.subtitle,
                brand: { "@type": "Brand", name: "OUTLYY" },
                // PRD-20: no stock claim, and no offer at all for quote-only products.
                ...(productOfferJsonLd(activity) ? { offers: productOfferJsonLd(activity) } : {}),
              },
              ...(faqs.length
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
                  {
                    "@type": "ListItem",
                    position: 2,
                    name: category?.name ?? "Activities",
                    item: `https://outlyy.com/categories/${activity.categorySlug}`,
                  },
                  { "@type": "ListItem", position: 3, name: activity.title },
                ],
              },
            ],
          }),
        }}
      />
    </>
  );
}
