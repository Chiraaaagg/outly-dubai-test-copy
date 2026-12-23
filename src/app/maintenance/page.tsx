import type { Metadata } from "next";
import { MessageCircle, Phone } from "lucide-react";
import { Logo } from "@/components/layout/logo";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/primitives";
import { Scene } from "@/components/ui/scene";
import { emergencyDisplay, emergencyHref, siteConfig, whatsappDisplay } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "We're doing some work on the site",
  robots: { index: false, follow: false },
};

/**
 * MAINTENANCE
 *
 * The one page that must stay useful while everything else is down: a human
 * on WhatsApp, and the 24/7 emergency number (only when one is configured)
 * for anyone standing at a meeting point right now.
 *
 * Frontend review 140, FR-16: the page cannot know when maintenance started
 * or ends, or where a customer's voucher is, so it says neither. Everything
 * is centred (owner change 7). The site header and footer still show around
 * it on rewritten URLs; removing them needs a root-layout change (plan R-7).
 */
export default function MaintenancePage() {
  const hasEmergency = Boolean(emergencyDisplay());
  return (
    <div className="sun-wash min-h-[70vh]">
      <div className="container-page flex flex-col items-center justify-center py-16 text-center">
        <Logo href={null} className="mb-6" />

        <div className="mb-6 h-40 w-full max-w-sm overflow-hidden rounded-[var(--radius-tile)]">
          <Scene src="dune-sunset" alt="" />
        </div>

        <h1 className="max-w-2xl text-[2rem] leading-tight sm:text-4xl">
          We&apos;re doing some work on the site
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-[1.02rem] leading-relaxed text-ink-700">
          Please try again shortly. Existing bookings are not changed.
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <ButtonLink href="/">Try again</ButtonLink>
          {whatsappDisplay() && (
            <a
              href={`https://wa.me/${siteConfig.whatsappNumber}`}
              className="inline-flex min-h-12 items-center gap-2 text-sm font-bold text-sun-700 underline underline-offset-2"
            >
              <MessageCircle className="h-4 w-4 text-whatsapp" aria-hidden="true" />
              Message us on WhatsApp
            </a>
          )}
        </div>

        {hasEmergency && (
          <div className="mt-8 w-full max-w-sm">
            <Card className="border-[color-mix(in_oklab,var(--color-danger)_25%,white)] p-5">
              <Phone className="mx-auto mb-2 h-5 w-5 text-[var(--color-danger)]" aria-hidden="true" />
              <h2 className="text-[1.02rem]">In Dubai right now?</h2>
              <p className="mt-1 text-sm text-ink-600">
                The 24/7 emergency line is unaffected and answered by a person.
              </p>
              <a
                href={emergencyHref()}
                className="mt-2 inline-flex min-h-11 items-center text-sm font-bold text-sun-700 underline underline-offset-2"
              >
                {emergencyDisplay()}
              </a>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
