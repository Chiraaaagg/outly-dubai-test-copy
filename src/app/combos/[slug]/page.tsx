import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";
import { PageView } from "@/components/analytics/page-view";
import { ActivityCard } from "@/components/commerce/activity-card";
import { toCard } from "@/lib/catalog/card";
import { ComboCard } from "@/components/commerce/cards";
import { BookingHost, ComboBookingHost } from "@/components/commerce/booking-widget-host";
import { ComboBookingEntry } from "@/components/commerce/booking-entry";
import { ComboStickyBookingBar } from "@/components/commerce/sticky-booking-bar";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { Accordion } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Breadcrumbs, Card, SectionHeading } from "@/components/ui/primitives";
import { Scene } from "@/components/ui/scene";
import { getActivitiesBySlugs } from "@/lib/catalog/server";
import { comboSavings, resolvedPartCount, type ComboResolution } from "@/lib/catalog/combo-savings";
import { resolvedPartTitles } from "@/lib/catalog/combo-parts";
import { priceInDisplay } from "@/lib/currency";
import { combos, comboBySlug } from "@/lib/data/combos";
import type { Combo } from "@/lib/types";
import { dubaiToday } from "@/lib/utils";
import { Amount } from "@/components/commerce/price";

export function generateStaticParams() {
  return combos.map((c) => ({ slug: c.slug }));
}

/** The package's saving, computed from today's prices of its parts (owner change 3, FR-2). */
async function resolveCombo(combo: Combo): Promise<ComboResolution> {
  return comboSavings(combo, await getActivitiesBySlugs(combo.includedSlugs));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const c = comboBySlug(slug);
  if (!c) return { title: "Package not found" };
  const resolution = await resolveCombo(c);
  // No price while the package is being updated (the page shows none), and a saving only when computed.
  const price =
    resolution.state === "incomplete"
      ? ""
      : ` ${priceInDisplay(c.bundlePrice, "AED")} per adult as a package.` +
        (resolution.state === "saving"
          ? ` ${priceInDisplay(resolution.saving, "AED")} less per adult than booking the parts separately today.`
          : "");
  return {
    title: c.name,
    description: `${c.tagline}.${price}`,
    alternates: { canonical: `/combos/${c.slug}` },
  };
}

/**
 * COMBO / PACKAGE PAGE (Tier C — the take-rate lever)
 *
 * The page says only what today's prices show (FR-2, owner change 3), through
 * `comboSavings`:
 *   incomplete → a part is missing or unpriced: no price, no table, no
 *                booking panel; the visitor is asked to message us.
 *   no_saving  → bundle price and the parts at today's prices; no saving.
 *   saving     → the same table with the computed difference.
 * The stored comparison figure on the combo record is never shown.
 *
 * Booking (package B3-4): `BookingHost` wraps the priced branch, so the mobile
 * entry (after the package price), the panel (right column from 1024px, the
 * booking sheet below it) and the sticky bar share one selection, which
 * starts at today's Dubai date. The page stays static (ISR, as before): the
 * date it was built with is passed as `today`, which the server HTML and the
 * hydration render share; after hydration the panel reads the live Dubai
 * date and a selection still on a past build date moves to it
 * (`booking-state.tsx`). One WhatsApp control per page: inside the panel, or
 * the button of the "being updated" notice.
 */
export default async function ComboPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const combo = comboBySlug(slug);
  if (!combo) notFound();

  const included = await getActivitiesBySlugs(combo.includedSlugs);
  const resolution = comboSavings(combo, included);
  // Other packages are offered only when their parts all resolve, like the product page's package block.
  const otherCandidates = combos.filter((c) => c.slug !== combo.slug);
  const otherParts = await getActivitiesBySlugs([...new Set(otherCandidates.flatMap((c) => c.includedSlugs))]);
  const others = otherCandidates
    .map((c) => ({ combo: c, resolution: comboSavings(c, otherParts) }))
    .filter((c) => c.resolution.state !== "incomplete")
    .slice(0, 3);
  const today = dubaiToday();
  const whatsappContext = {
    intent: "combo" as const,
    comboName: combo.name,
    activityUrl: `https://outlyy.com/combos/${combo.slug}`,
    placement: "combo_body",
  };

  return (
    <>
      <PageView
        pageType="combo"
        props={{ combo_slug: combo.slug, tier: combo.tier, price: combo.bundlePrice.inr }}
      />

      <section className="relative overflow-hidden border-b border-ink-200">
        <div className="absolute inset-0">
          <Scene src={combo.heroImage} alt="" scrim />
          <div aria-hidden="true" className="absolute inset-0 hero-scrim" />
        </div>
        <div className="container-page relative py-12 text-white sm:py-16">
          <Breadcrumbs
            items={[
              { label: "Home", href: "/" },
              { label: "Packages", href: "/dubai-attraction-combos" },
              { label: combo.name },
            ]}
            className="mb-4 [&_a]:text-white/70 [&_span]:text-white"
          />
          {resolution.state === "saving" && (
            <Badge tone="deal" className="mb-3">
              Save <Amount money={resolution.saving} /> per adult
            </Badge>
          )}
          <h1 className="max-w-3xl text-[2rem] leading-tight text-white sm:text-4xl">
            {combo.name}
          </h1>
          <p className="mt-3 max-w-2xl text-[1.02rem] text-white/85">{combo.tagline}</p>
        </div>
      </section>

      {resolution.state === "incomplete" ? (
        // A part is missing or has no price today: no price, no table, no booking panel (FR-2).
        <div className="container-page py-10">
          <p
            role="status"
            className="max-w-[68ch] rounded-[var(--radius-card)] border border-ink-200 bg-paper px-4 py-3 text-[0.95rem] leading-relaxed text-ink-700"
          >
            This package is being updated. Message us and we&apos;ll price these together for your date.
          </p>
          <WhatsAppButton className="mt-4" size="lg" context={whatsappContext} />
          {included.length > 0 && (
            <section className="mt-10" aria-labelledby="one-by-one">
              <h2 id="one-by-one" className="text-2xl">
                Book them one by one
              </h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {included.map((a, i) => (
                  <ActivityCard
                    key={a.slug}
                    activity={toCard(a)}
                    layout="compact"
                    position={i + 1}
                    source={`combo_${combo.slug}`}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      ) : (
        <BookingHost initialDate={today} today={today}>
          <div className="container-page grid grid-safe gap-8 py-10 lg:grid-cols-[1.5fr_1fr] lg:items-start">
            <div className="min-w-0">
              {/* The parts at today's prices, summed on the page (FR-2). */}
              <Card className="p-5">
                <h2 className="text-xl">The maths</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-ink-600">
                  Per adult, using today&apos;s price for each listing on OUTLYY.
                </p>
                <ul className="mt-4 divide-y divide-ink-200">
                  {included.map((a) => (
                    <li key={a.slug} className="flex items-center justify-between gap-4 py-3">
                      <Link
                        href={`/activities/${a.slug}`}
                        className="flex min-w-0 items-center gap-3 hover:underline"
                      >
                        <span className="h-11 w-11 shrink-0 overflow-hidden rounded-[var(--radius-control)]">
                          {/* DECISION (batch D): a listing with no images passes undefined here, as today; see toCartItem in lib/pricing.ts. */}
                          <Scene src={a.images[0] as string} alt="" />
                        </span>
                        <span className="min-w-0 text-sm font-semibold text-ink-900">{a.title}</span>
                      </Link>
                      <span className="shrink-0 text-sm font-bold tnum text-ink-700">
                        <Amount money={a.price.adult} />
                      </span>
                    </li>
                  ))}
                  <li className="flex items-center justify-between gap-4 py-3 text-sm">
                    <span className="font-bold text-ink-700">Booked separately today</span>
                    <span className="font-bold tnum text-ink-700">
                      <Amount money={resolution.separate} />
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-4 py-3">
                    <span className="font-display text-lg font-bold text-ink-900">
                      As a package
                    </span>
                    <span className="font-display text-xl font-bold tnum text-ink-900">
                      <Amount money={combo.bundlePrice} />
                    </span>
                  </li>
                </ul>
                {resolution.state === "saving" && (
                  <p className="mt-2 rounded-[var(--radius-control)] bg-sunset-50 p-3 text-sm font-bold text-sunset-600">
                    You save <Amount money={resolution.saving} /> per adult
                  </p>
                )}
              </Card>

              {/* Phones: date, guests and one action right after the package price; they open the booking sheet. */}
              <ComboBookingEntry combo={combo} className="mt-4" />

              <section className="mt-8" aria-labelledby="whats-in">
                <h2 id="whats-in" className="text-2xl">
                  What&apos;s in the package
                </h2>
                <ul className="mt-3 space-y-2">
                  {combo.highlights.map((h) => (
                    <li key={h} className="flex gap-2.5 text-[0.95rem] leading-relaxed text-ink-700">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                      {h}
                    </li>
                  ))}
                </ul>
              </section>

              <section className="mt-8" aria-labelledby="included">
                <SectionHeading
                  id="included"
                  kicker={`${included.length} ${included.length === 1 ? "experience" : "experiences"}`}
                  title="Everything included"
                  sub="Each keeps its own timed slot. Use them on different days if you prefer. Your tickets arrive by email and on your booking page."
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  {included.map((a, i) => (
                    <ActivityCard
                      key={a.slug}
                      activity={toCard(a)}
                      layout="compact"
                      position={i + 1}
                      source={`combo_${combo.slug}`}
                    />
                  ))}
                </div>
              </section>

              <section className="mt-8 grid gap-4 sm:grid-cols-2">
                <Card className="p-5">
                  <h2 className="text-lg">Who this suits</h2>
                  <p className="mt-2 text-sm leading-relaxed text-ink-600">
                    {combo.audience === "family"
                      ? "Families booking several days at once, including groups with children and grandparents. Child and senior rates are applied automatically where the supplier offers them."
                      : combo.audience === "couple"
                        ? "Couples who want the three experiences that photograph best."
                        : combo.audience === "luxury"
                          ? "Travellers who want the arrangements handled properly."
                          : "First-time visitors who want the icons covered without booking four separate things and hoping the slots don't clash."}
                  </p>
                  <p className="mt-3 text-sm text-ink-600">
                    <strong className="font-bold text-ink-900">Validity:</strong> {combo.validity}
                  </p>
                </Card>
                <Card className="p-5">
                  <h2 className="text-lg">Cancellation</h2>
                  <p className="mt-2 text-sm leading-relaxed text-ink-600">{combo.cancellationPolicy}</p>
                  <p className="mt-3 text-xs text-ink-500">
                    Individual activities can&apos;t be cancelled separately once the package is
                    confirmed, because the price depends on the combination.
                  </p>
                </Card>
              </section>

              {combo.faqs.length > 0 && (
                <section className="mt-8">
                  <SectionHeading title="Package questions" />
                  <Accordion items={combo.faqs} />
                </section>
              )}
            </div>

            {/* No id here: the panel's slot carries id="book" in the column and in the sheet. */}
            <aside className="min-w-0 lg:sticky lg:top-(--header-offset)">
              <ComboBookingHost combo={combo} resolution={resolution} />
            </aside>
          </div>

          <ComboStickyBookingBar combo={combo} />
        </BookingHost>
      )}

      {others.length > 0 && (
        <section className="container-page pb-16" aria-labelledby="other-packages">
          <SectionHeading
            id="other-packages"
            title="Other packages"
            href="/dubai-attraction-combos"
          />
          <div className="grid gap-5 sm:grid-cols-3">
            {others.map(({ combo: c, resolution: r }) => (
              <ComboCard
                key={c.slug}
                combo={c}
                resolution={r}
                parts={otherParts}
                includedCount={resolvedPartCount(c, otherParts)}
                includedTitles={resolvedPartTitles(c, otherParts)}
              />
            ))}
          </div>
          <Link
            href="/dubai-attraction-combos"
            className="mt-6 inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-sun-700 underline underline-offset-2"
          >
            See all Dubai attraction combos
            <ArrowRight className="h-4 w-4" />
          </Link>
        </section>
      )}
    </>
  );
}
