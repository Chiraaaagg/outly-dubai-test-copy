import { SiteLink as Link } from "@/components/ui/site-link";
import { Mail, MessageCircle, Phone } from "lucide-react";
import { Logo } from "./logo";
import { StorefrontOnly } from "./storefront-only";
import { NotOnCheckout, OnlyOnCheckout } from "./not-on-checkout";
import { CheckoutFooter } from "./checkout-header";
import { getCategories, orWhenCatalogUnavailable } from "@/lib/catalog/server";
import type { Category } from "@/lib/types";
import { CookieSettingsLink } from "./cookie-settings-link";
import { FOOTER_STATEMENT, PAYMENT_STATEMENT, SUPPORT_HOURS_SHORT } from "@/lib/claims";
import {
  emergencyDisplay,
  emergencyHref,
  entityLine,
  legalLine,
  siteConfig,
  whatsappDisplay,
} from "@/lib/site-config";

/**
 * Site footer (audit S01).
 *
 * Three bands on the dark ink ground, reimplemented from the layout of
 * 21st.dev `@shadcnspace/footer-01` (brand summary · sitemap · legal · contact)
 * on OUTLYY tokens:
 *
 *   A. Brand — wordmark, the one-line statement and the payment statement
 *      (both from `lib/claims.ts`, FR-15), the contact channels that are
 *      actually configured, and the support hours.
 *   B. Sitemap — four link columns plus the category row (internal links the
 *      category pages rely on, AC-CAT-01). "Your booking" carries the links
 *      that used to sit in the header's top bar (owner change 4).
 *   C. Legal — `legalLine()` from site-config and the policy links.
 *
 * Every phone, email and legal identifier comes from `siteConfig`; an unset
 * value renders nothing (audit X03). The old PCI box and "We accept" badge row
 * are gone — payment-method chips live on the ADP "When you pay" block, and the
 * footer says the one honest thing about payment instead.
 */

const COLUMNS: { title: string; links: { label: string; href: string }[] }[] = [
  {
    title: "Popular searches",
    links: [
      { label: "Burj Khalifa tickets", href: "/lp/burj-khalifa-tickets" },
      { label: "Desert safari Dubai", href: "/lp/desert-safari-dubai" },
      { label: "Dubai Frame tickets", href: "/lp/dubai-frame-tickets" },
      { label: "Atlantis Aquaventure", href: "/lp/atlantis-aquaventure-tickets" },
      { label: "Marina cruise", href: "/lp/marina-cruise-dubai" },
      { label: "Abu Dhabi day tours", href: "/abu-dhabi-day-tours-from-dubai" },
    ],
  },
  {
    title: "For Indian travellers",
    links: [
      { label: "Dubai activities for Indians", href: "/dubai-activities-for-indians" },
      { label: "UPI and payment", href: "/dubai-activities-with-upi" },
      { label: "Jain & pure veg friendly", href: "/collections/jain-veg-friendly" },
      { label: "Travelling with parents", href: "/collections/senior-friendly" },
      { label: "With hotel pickup", href: "/dubai-activities-with-hotel-pickup" },
      { label: "Last-minute activities", href: "/last-minute-dubai-activities" },
    ],
  },
  {
    title: "Your booking",
    links: [
      { label: "Booking status", href: "/manage-booking" },
      { label: "Track an inquiry", href: "/inquiry/track" },
      { label: "Help", href: "/support" },
      { label: "Questions", href: "/faq" },
    ],
  },
  {
    title: "Your inquiries",
    links: [
      { label: "My inquiries", href: "/account/inquiries" },
      { label: "My trips", href: "/account/bookings" },
      { label: "Saved activities", href: "/saved" },
      { label: "Contact us", href: "/contact" },
    ],
  },
];

const LEGAL_LINKS = [
  { label: "Terms", href: "/terms" },
  { label: "Privacy", href: "/privacy" },
  { label: "Cookies", href: "/cookies" },
  { label: "Your data rights", href: "/data-rights" },
  { label: "Cancellation policy", href: "/cancellation-policy" },
  { label: "How prices work", href: "/price-guarantee" },
  { label: "Disclaimer", href: "/disclaimer" },
];

/** Hidden under /admin (the console has its own shell) and inside /checkout (enclosed checkout). Stays a Server Component; only the gate is client-side. */
export async function Footer() {
  // The footer is on every page, checkout and manage-booking included: a catalogue outage leaves out the category links, never the page.
  const categories = await orWhenCatalogUnavailable(getCategories(), []);
  return (
    <StorefrontOnly>
      {/* No footer sitemap inside the enclosed checkout (CO-23). */}
      <NotOnCheckout>
        <FooterInner categories={categories} />
      </NotOnCheckout>
      {/* Inside it, only the legal links and cookie settings. */}
      <OnlyOnCheckout>
        <CheckoutFooter />
      </OnlyOnCheckout>
    </StorefrontOnly>
  );
}

function FooterInner({ categories }: { categories: Category[] }) {
  const entity = entityLine();
  const wa = whatsappDisplay();
  const emergency = emergencyDisplay();
  const emergencyTel = emergencyHref();
  const email = siteConfig.supportEmail;
  const hasContact = Boolean(wa || (emergency && emergencyTel) || email);

  return (
    <footer className="mt-16 border-t border-ink-200 bg-ink-900 text-white">
      <div className="container-page">
        {/* Band A, brand, statements, contact, hours */}
        <div className="grid grid-safe gap-8 py-12 lg:grid-cols-[1.3fr_1fr] lg:gap-12">
          <div>
            <Logo tone="white" />
            <p className="mt-3 max-w-md text-sm leading-relaxed text-white/70">{FOOTER_STATEMENT}</p>
            {/* Both rails, each said truthfully (CO-11); wording signed in the claims register (O-1). */}
            <p className="mt-4 max-w-md text-xs leading-relaxed text-white/55">{PAYMENT_STATEMENT}</p>
          </div>

          <div className="lg:justify-self-end">
            {hasContact && (
              <address className="space-y-0.5 text-sm not-italic">
                {wa && (
                  <a
                    href={`https://wa.me/${siteConfig.whatsappNumber}`}
                    className="flex min-h-11 items-center gap-2.5 font-semibold text-white hover:underline focus-visible:outline-white"
                  >
                    <MessageCircle className="h-4 w-4 shrink-0 text-whatsapp" aria-hidden="true" />
                    WhatsApp: {wa}
                  </a>
                )}
                {emergency && emergencyTel && (
                  <a href={emergencyTel} className="flex min-h-11 items-center gap-2.5 text-white/75 hover:underline focus-visible:outline-white">
                    <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
                    24/7 in-destination: {emergency}
                  </a>
                )}
                {email && (
                  <a href={`mailto:${email}`} className="flex min-h-11 items-center gap-2.5 text-white/75 hover:underline focus-visible:outline-white">
                    <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {email}
                  </a>
                )}
                <p className="text-xs text-white/50">{SUPPORT_HOURS_SHORT}</p>
              </address>
            )}
          </div>
        </div>

        {/* Band B, sitemap */}
        <div className="border-t border-white/10 py-10">
          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {COLUMNS.map((col) => (
              <nav key={col.title} aria-label={col.title}>
                <h2 className="mb-3 font-display text-xs font-extrabold uppercase tracking-[0.12em] text-white/50">
                  {col.title}
                </h2>
                <ul className="text-sm">
                  {col.links.map((l) => (
                    <li key={l.href}>
                      <Link href={l.href} className="inline-flex min-h-11 items-center text-white/75 hover:text-white hover:underline focus-visible:outline-white">
                        {l.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>

          {categories.length > 0 && (
            <nav aria-label="All categories" className="mt-8">
              <h2 className="mb-3 font-display text-xs font-extrabold uppercase tracking-[0.12em] text-white/50">
                Browse by category
              </h2>
              <ul className="flex flex-wrap gap-x-5 text-sm">
                {categories.map((c) => (
                  <li key={c.slug}>
                    <Link href={`/categories/${c.slug}`} className="inline-flex min-h-11 items-center text-white/75 hover:text-white hover:underline focus-visible:outline-white">
                      {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>

        {/* Band C, legal */}
        <div className="flex flex-col gap-4 border-t border-white/10 py-6 text-xs text-white/55 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <p>{legalLine()}</p>
            {entity && <p className="text-white/45">{entity}</p>}
            {siteConfig.registeredAddress && <p className="text-white/45">{siteConfig.registeredAddress}</p>}
          </div>
          <ul className="flex flex-wrap gap-x-5">
            {LEGAL_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="inline-flex min-h-11 items-center hover:text-white hover:underline focus-visible:outline-white">
                  {l.label}
                </Link>
              </li>
            ))}
            <li>
              <CookieSettingsLink className="inline-flex min-h-11 items-center hover:text-white hover:underline focus-visible:outline-white" />
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
}
