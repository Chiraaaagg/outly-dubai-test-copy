import Link from "next/link";
import { Compass, Search } from "lucide-react";
import { ActivityCard } from "@/components/commerce/activity-card";
import { toCard } from "@/lib/catalog/card";
import { WhatsAppCard } from "@/components/commerce/whatsapp";
import { ButtonLink } from "@/components/ui/button";
import { getActivities, getCategories, orWhenCatalogUnavailable } from "@/lib/catalog/server";
import { priceDisplayFor } from "@/lib/catalog/price-display";

/**
 * 404
 *
 * A dead end is a lost booking, so this page is built as a recovery surface
 * rather than an apology: search, four priced experiences, every category,
 * and a human. The four are the first listings with a price, not a
 * popularity pick: there is no booking data behind one (frontend review 140,
 * FR-10). Structure adapted from the 21st.dev "Not Found 06"
 * pattern (21st.dev/@shadcnui-blocks/components/not-found-06), which pairs the
 * message with a grid of real destinations instead of a single Home button.
 */
export default async function NotFound() {
  // A catalogue outage leaves out the suggestions; the 404 itself still renders.
  const [activities, categories] = await Promise.all([
    orWhenCatalogUnavailable(getActivities(), []),
    orWhenCatalogUnavailable(getCategories(), []),
  ]);
  const starters = activities.filter((a) => priceDisplayFor(a).kind === "amount").slice(0, 4);

  return (
    <div className="container-page py-12 pb-20">
      <div className="mx-auto max-w-3xl text-center">
        {/* Brand 404 illustration, not a stock desert photo. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/outlyy-404.svg"
          alt=""
          width={480}
          height={220}
          className="mx-auto mb-6 h-auto w-full max-w-[480px]"
        />
        <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-sun-700">
          Error 404
        </p>
        <h1 className="mt-2 text-[2rem] leading-tight sm:text-4xl">
          We couldn’t find that page
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-[1.02rem] leading-relaxed text-ink-600">
          The link may have changed. If you already have a booking, use your reference to find it.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <ButtonLink href="/search" size="lg">
            <Search className="h-[1.15rem] w-[1.15rem]" />
            Search experiences
          </ButtonLink>
          <ButtonLink href="/manage-booking" variant="outline" size="lg">
            Find my booking
          </ButtonLink>
        </div>
      </div>

      {starters.length > 0 && (
        <section className="mt-12" aria-labelledby="start-404">
          <h2 id="start-404" className="mb-4 text-center text-xl">
            Good places to start
          </h2>
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            {starters.map((a, i) => (
              <ActivityCard
                key={a.slug}
                activity={toCard(a)}
                layout="compact"
                position={i + 1}
                source="404"
              />
            ))}
          </div>
        </section>
      )}

      {categories.length > 0 && (
        <nav aria-label="All categories" className="mt-10 text-center">
          <h2 className="mb-3 flex items-center justify-center gap-2 text-lg">
            <Compass className="h-5 w-5 text-sun-500" aria-hidden="true" />
            Browse by category
          </h2>
          <ul className="flex flex-wrap justify-center gap-2">
            {categories.map((c) => (
              <li key={c.slug}>
                <Link
                  href={`/categories/${c.slug}`}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-ink-300 bg-paper px-3.5 py-2 text-sm font-semibold text-ink-700 hover:border-ink-900"
                >
                  {c.shortName}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <div className="mx-auto mt-10 max-w-3xl">
        <WhatsAppCard
          context={{ intent: "general", placement: "404" }}
          title="Looking for something specific?"
          body="Tell us what you were looking for and we’ll help you find it."
        />
      </div>
    </div>
  );
}
