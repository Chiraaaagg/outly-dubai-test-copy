import type { Metadata } from "next";
import { PageView } from "@/components/analytics/page-view";
import { WhatsAppLine } from "@/components/commerce/whatsapp";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { LinkList } from "@/components/ui/link-list";
import { Breadcrumbs } from "@/components/ui/primitives";
import { siteConfig } from "@/lib/site-config";
import { SUPPORT_PROBLEMS } from "./support-links";

export const metadata: Metadata = {
  title: "Help & Support",
  description:
    "Find support for an OUTLYY booking, ticket, date change, cancellation or payment.",
  alternates: { canonical: "/support" },
};

/**
 * HELP (frontend review 140, Batch 7, package B7-4; preview P24; owner
 * pick 34).
 *
 * Three blocks, in this order: "Find your booking" (the shared Field and one
 * button; a plain GET form to `/manage-booking`, so it works without
 * JavaScript), a plain list of five problem links (`LinkList`, adapted from
 * sean0205's Item Action List), and one "Talk to us" block: the foundation
 * `WhatsAppLine` with the hours, plus the support email when one is
 * configured. One WhatsApp control on the page; no reply time (D-1).
 */
export default function SupportPage() {
  const email = siteConfig.supportEmail;
  return (
    <div className="container-page py-6 pb-20">
      <PageView pageType="support" />
      <div className="mx-auto max-w-2xl">
        <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Help" }]} className="mb-3" />
        <h1 className="text-[1.75rem] sm:text-3xl">Help</h1>

        <section className="mt-6" aria-labelledby="find-booking">
          <h2 id="find-booking" className="text-xl sm:text-2xl">
            Find your booking
          </h2>
          <form data-clarity-mask="true" action="/manage-booking" method="get" className="mt-4 space-y-4">
            <Field
              id="support-reference"
              name="reference"
              label="Booking reference"
              hint="It starts with OUT- and is in your confirmation email and WhatsApp message."
              required
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              controlClassName="uppercase"
            />
            <Button type="submit">Find booking</Button>
          </form>
        </section>

        <section className="mt-10" aria-labelledby="common-problems">
          <h2 id="common-problems" className="mb-4 text-xl sm:text-2xl">
            Common problems
          </h2>
          <LinkList items={SUPPORT_PROBLEMS} labelledBy="common-problems" />
        </section>

        <section className="mt-10" aria-labelledby="talk-to-us">
          <h2 id="talk-to-us" className="text-xl sm:text-2xl">
            Talk to us
          </h2>
          <WhatsAppLine
            className="mt-3 text-[0.95rem]"
            context={{ intent: "booking_support", placement: "support" }}
            lead="Have your booking reference ready."
            linkLabel="Message us on WhatsApp"
          />
          {email && (
            <p className="mt-2 text-[0.95rem] leading-relaxed text-ink-600">
              Or email{" "}
              <a href={`mailto:${email}`} className="-mx-1 px-1 -my-1.5 py-1.5 font-bold text-ink-900 underline underline-offset-2 hover:text-ink-700">
                {email}
              </a>
              .
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
