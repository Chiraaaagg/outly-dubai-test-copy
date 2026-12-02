import type { Metadata } from "next";
import { PageView } from "@/components/analytics/page-view";
import { WhatsAppLine } from "@/components/commerce/whatsapp";
import { Accordion } from "@/components/ui/accordion";
import { Breadcrumbs } from "@/components/ui/primitives";
import { serializeJsonLd } from "@/lib/json-ld";
import { FAQ_GROUPS, FAQ_ID_PREFIX, faqPageJsonLd } from "./faq-data";

export const metadata: Metadata = {
  title: "Frequently Asked Questions",
  description:
    "Find out how OUTLYY checks dates and prices, which listings offer pickup or meal options, and how tickets, cancellation and refunds work.",
  alternates: { canonical: "/faq" },
};

/**
 * FAQ (frontend review 140, Batch 7, package B7-4; preview P26; D-15).
 *
 * H1 "Questions", five groups with plain headings (no kickers), each answer
 * opening with the answer. Questions sit in the foundation `Accordion`
 * (owner pick 27: ibrandify Single Open, one answer open at a time per
 * group) with `linkable`, so every question has its own link and opens when
 * the URL names it. Closed answers stay in the server HTML. One closing
 * line with a WhatsApp link replaces the WhatsApp band. Content and JSON-LD
 * come from the same `FAQ_GROUPS`.
 */
export default function FaqPage() {
  return (
    <div className="container-page py-6 pb-20">
      <PageView pageType="faq" />
      <div className="mx-auto max-w-3xl">
        <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Questions" }]} className="mb-3" />
        <h1 className="text-[1.75rem] sm:text-3xl">Questions</h1>

        <nav aria-label="Question groups" className="mt-6 flex flex-wrap gap-2">
          {FAQ_GROUPS.map((g) => (
            <a
              key={g.id}
              href={`#${g.id}`}
              className="inline-flex min-h-11 items-center rounded-full border border-ink-300 bg-paper px-4 text-sm font-semibold text-ink-700 hover:border-ink-900 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800"
            >
              {g.title}
            </a>
          ))}
        </nav>

        {FAQ_GROUPS.map((g) => (
          <section key={g.id} id={g.id} aria-labelledby={`${g.id}-heading`} className="mt-10 scroll-mt-32">
            <h2 id={`${g.id}-heading`} className="mb-4 text-xl sm:text-2xl">
              {g.title}
            </h2>
            <Accordion items={g.faqs} defaultOpen={-1} linkable idPrefix={FAQ_ID_PREFIX} />
          </section>
        ))}

        <WhatsAppLine
          className="mt-10 text-[0.95rem]"
          context={{ intent: "general", placement: "faq" }}
          lead="Not answered here?"
          linkLabel="Message us on WhatsApp"
        />
      </div>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(faqPageJsonLd()) }}
      />
    </div>
  );
}
