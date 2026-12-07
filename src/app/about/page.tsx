import type { Metadata } from "next";
import { PageView } from "@/components/analytics/page-view";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { ContentGrid, exportDateLabel, type AboutFact } from "@/components/pages/content-grid";
import { Breadcrumbs } from "@/components/ui/primitives";
import { HOW_BOOKING_WORKS, WHATSAPP_HOURS_LINE } from "@/lib/claims";
import { SISTER_BRAND, SISTER_REVIEWS_CAPTURED_ON, sisterReviewStats } from "@/lib/data/sister-reviews";
import { entityLine, siteConfig } from "@/lib/site-config";

/**
 * About (frontend review 140, plan 11 B7-1, owner pick 35): its own page, no
 * longer a legal page. True statements only (Q-8): who runs OUTLYY (the
 * configured company line; nothing renders while it is unset), how booking
 * works (the owner's instant-first steps from `lib/claims`), how to reach the
 * team (configured email, WhatsApp, the hours line), and the sister-company
 * line with the stored, dated review count. No stats, ratings, logos, quotes
 * or price.
 */

export const metadata: Metadata = {
  title: "About us",
  description: "Who runs OUTLYY, how booking works and how to reach the team.",
  alternates: { canonical: "/about" },
};

export default function AboutPage() {
  const facts: AboutFact[] = [];
  if (siteConfig.registeredAddress) facts.push({ label: "Registered office", value: siteConfig.registeredAddress });
  if (siteConfig.vatTrn) facts.push({ label: "VAT registration (TRN)", value: siteConfig.vatTrn });
  facts.push({ label: "Support hours", value: siteConfig.supportHours });

  const email = siteConfig.supportEmail;
  const reviewsUrl = siteConfig.sisterReviewsUrl;

  return (
    <div className="container-page py-6 pb-20">
      <PageView pageType="legal" props={{ landing_page: "about" }} />
      <Breadcrumbs items={[{ label: "Dubai", href: "/" }, { label: "About OUTLYY" }]} className="mb-3" />
      <h1 className="mb-6 text-[1.75rem] sm:text-4xl">About OUTLYY</h1>

      <ContentGrid profile={{ name: siteConfig.name, location: "Dubai", summary: entityLine(), facts }}>
        <section aria-labelledby="about-booking">
          <h2 id="about-booking" className="text-xl sm:text-2xl">
            How booking works
          </h2>
          <ol className="mt-4 space-y-3">
            {HOW_BOOKING_WORKS.map((step, i) => (
              <li key={step.lead} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-ink-900 font-display text-sm font-extrabold text-ink-900"
                >
                  {i + 1}
                </span>
                <p className="max-w-[68ch] pt-1 text-[0.975rem] leading-relaxed text-ink-700">
                  <strong className="font-bold text-ink-900">{step.lead}</strong>
                  {step.rest ? ` ${step.rest}` : null}
                </p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="about-contact" className="border-t border-ink-200 pt-6">
          <h2 id="about-contact" className="text-xl sm:text-2xl">
            Talk to us
          </h2>
          {email && (
            <p className="mt-3 text-[0.975rem] text-ink-700">
              Email{" "}
              <a href={`mailto:${email}`} className="-mx-1 px-1 -my-1.5 py-1.5 font-semibold text-sun-700 underline underline-offset-2">
                {email}
              </a>
              .
            </p>
          )}
          <div className="mt-4 flex flex-col items-start gap-2">
            <WhatsAppButton context={{ intent: "general", placement: "about" }} />
            <p className="text-sm text-ink-700">{WHATSAPP_HOURS_LINE}</p>
          </div>
        </section>

        <p className="border-t border-ink-200 pt-6 text-[0.975rem] leading-relaxed text-ink-700">
          OUTLYY is new and has no reviews of its own yet. Our sister company {SISTER_BRAND.name} has{" "}
          {sisterReviewStats.total} Google reviews, as exported on {exportDateLabel(SISTER_REVIEWS_CAPTURED_ON)}.
          {reviewsUrl && (
            <>
              {" "}
              <a
                href={reviewsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="-mx-1 px-1 -my-1.5 py-1.5 font-semibold text-sun-700 underline underline-offset-2"
              >
                Read the reviews
              </a>
            </>
          )}
        </p>
      </ContentGrid>
    </div>
  );
}
