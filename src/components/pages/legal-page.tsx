import { Fragment } from "react";
import Link from "next/link";
import { PageView } from "@/components/analytics/page-view";
import { Breadcrumbs, Prose } from "@/components/ui/primitives";
import { Table } from "@/components/ui/table";
import { TableOfContents } from "@/components/ui/table-of-contents";
import { splitLegalText, type LegalLink, type LegalPage, type LegalSection } from "@/lib/data/legal";
import { siteConfig } from "@/lib/site-config";
import { WHATSAPP_NUMBER_IS_PLACEHOLDER, whatsAppUrl } from "@/lib/whatsapp";

/**
 * Shared legal layout (frontend review 140, P27; plan 11, B7-1).
 *
 * Deliberately plain: H1, the intro, "Last updated" at 14px, a contents list
 * (pick 32, folded into "Contents" on phones, beside the text from `lg`),
 * prose at 68 characters a line, email addresses and references to other
 * policies as links, cookie lists as a three-column table that stacks on
 * phones (pick 33), and one closing line instead of the WhatsApp band. The
 * words are `lib/data/legal.ts`'s, unchanged.
 */

const COOKIE_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "purpose", label: "Purpose" },
  { key: "lifetime", label: "Lifetime" },
] as const;

/** Pages where the data-protection contact answers before the general support address. */
const DATA_PAGES = new Set(["privacy", "cookies", "data-rights"]);

function LegalText({ text, links }: { text: string; links?: readonly LegalLink[] }) {
  return (
    <>
      {splitLegalText(text, links).map((seg, i) => {
        if (!seg.href) return <Fragment key={i}>{seg.text}</Fragment>;
        if (seg.href.startsWith("mailto:")) {
          return (
            <a key={i} href={seg.href}>
              {seg.text}
            </a>
          );
        }
        return (
          <Link key={i} href={seg.href}>
            {seg.text}
          </Link>
        );
      })}
    </>
  );
}

function SectionBody({ section }: { section: LegalSection }) {
  return (
    <Prose className="mt-3">
      {section.paragraphs.map((p, j) => (
        <p key={j}>
          <LegalText text={p} links={section.links} />
        </p>
      ))}
      {section.bullets && (
        <ul className="list-disc space-y-1.5 pl-5">
          {section.bullets.map((b) => (
            <li key={b}>
              <LegalText text={b} links={section.links} />
            </li>
          ))}
        </ul>
      )}
      {section.table && (
        <Table
          caption={section.heading}
          columns={COOKIE_COLUMNS}
          rowKey={(_, i) => `${section.heading}-${i}`}
          rows={section.table.map((r) => ({
            name: <code className="break-words text-[0.85rem] text-ink-900">{r.name}</code>,
            purpose: r.note ? (
              <>
                {r.purpose}
                <span className="mt-1 block">{r.note}</span>
              </>
            ) : (
              r.purpose
            ),
            lifetime: r.lifetime,
          }))}
        />
      )}
    </Prose>
  );
}

function ClosingLine({ slug }: { slug: string }) {
  const email = (DATA_PAGES.has(slug) && siteConfig.grievanceEmail) || siteConfig.supportEmail;
  const whatsapp = WHATSAPP_NUMBER_IS_PLACEHOLDER
    ? undefined
    : whatsAppUrl({ intent: "general", placement: `legal_${slug}` });
  const waLink = (label: string) => (
    <a href={whatsapp} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
  return (
    <Prose className="mt-10 border-t border-ink-200 pt-6">
      <p>
        Questions about this policy?{" "}
        {email && whatsapp ? (
          <>
            Email <a href={`mailto:${email}`}>{email}</a> or {waLink("message us on WhatsApp")}.
          </>
        ) : email ? (
          <>
            Email <a href={`mailto:${email}`}>{email}</a>.
          </>
        ) : whatsapp ? (
          <>{waLink("Message us on WhatsApp")}.</>
        ) : (
          <>
            See <Link href="/support">Help</Link>.
          </>
        )}
      </p>
    </Prose>
  );
}

export function LegalPageView({ page }: { page: LegalPage }) {
  const toc = page.sections.map((s, i) => ({ id: `s-${i}`, title: s.heading }));
  return (
    <div className="container-page py-6 pb-20">
      <PageView pageType="legal" props={{ landing_page: page.slug }} />
      <Breadcrumbs items={[{ label: "Dubai", href: "/" }, { label: page.title }]} className="mb-3" />

      <div className="lg:grid lg:grid-cols-[14rem_minmax(0,68ch)] lg:gap-x-12">
        <header className="max-w-[68ch] lg:col-start-2 lg:row-start-1">
          <h1 className="text-[1.75rem] sm:text-4xl">{page.title}</h1>
          <p className="mt-3 text-[1.02rem] leading-relaxed text-ink-700">{page.intro}</p>
          <p className="mt-2 text-sm text-ink-700">Last updated {page.updated}</p>
        </header>

        <div className="mt-6 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mt-0">
          {/* Never taller than the screen while stuck (review K, S-5): on a short laptop screen the list
              scrolls inside itself, so its last links stay reachable; p-1 keeps focus outlines unclipped. */}
          <TableOfContents
            items={toc}
            className="lg:sticky lg:top-(--header-offset) lg:-m-1 lg:max-h-[calc(100dvh-var(--header-offset)-1rem)] lg:overflow-y-auto lg:overscroll-contain lg:p-1"
          />
        </div>

        <div className="max-w-[68ch] lg:col-start-2 lg:row-start-2">
          {page.sections.map((s, i) => (
            <section key={s.heading} id={`s-${i}`} aria-labelledby={`s-${i}-h`} className="mt-8 scroll-mt-32">
              <h2 id={`s-${i}-h`} className="text-xl sm:text-2xl">
                {s.heading}
              </h2>
              <SectionBody section={s} />
            </section>
          ))}

          <ClosingLine slug={page.slug} />

          <p className="mt-6 text-sm text-ink-700">
            See also:{" "}
            <Link href="/cancellation-policy" className="-mx-1 px-1 -my-1.5 py-1.5 font-bold text-sun-700 underline underline-offset-2">
              Cancellation policy
            </Link>
            {" · "}
            <Link href="/price-guarantee" className="-mx-1 px-1 -my-1.5 py-1.5 font-bold text-sun-700 underline underline-offset-2">
              Price promise
            </Link>
            {" · "}
            <Link href="/faq" className="-mx-1 px-1 -my-1.5 py-1.5 font-bold text-sun-700 underline underline-offset-2">
              FAQ
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
