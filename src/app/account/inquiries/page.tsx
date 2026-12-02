import type { Metadata } from "next";
import Link from "next/link";
import { Inbox } from "lucide-react";
import { PageView } from "@/components/analytics/page-view";
import { CustomerInquiryCard } from "@/components/commerce/inquiry-ui";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/primitives";
import { isClosedStatus } from "@/lib/inquiry-stages";
import { customerService } from "@/server/services/customer.service";
import { requireCustomer } from "../_lib/session";

export const metadata: Metadata = {
  title: "Inquiries",
  robots: { index: false, follow: false },
};

/**
 * INQUIRIES (customer-auth contract §4; preview spec P21 and P22)
 *
 * Every inquiry made with the signed-in customer's details — linked by
 * verified identity, never claimed. Open ones first with the 4-stage track
 * (21st.dev @kavikatiyar/order-history, see `CustomerInquiryCard`, kept as
 * built: owner pick 30), then the closed ones. Status labels come from
 * `src/lib/inquiry-stages.ts` so they match the guest tracker exactly. The
 * "Completed" heading is printed only when there are closed inquiries; the
 * empty-state illustration is capped at 200px.
 */
export default async function InquiriesPage() {
  const session = await requireCustomer("/account/inquiries");
  const inquiries = await customerService.listInquiries(session);
  const open = inquiries.filter((i) => !isClosedStatus(i.status));
  const closed = inquiries.filter((i) => isClosedStatus(i.status));

  return (
    <>
      <PageView pageType="account_inquiries" />

      <section aria-labelledby="open">
        <h2 id="open" className="mb-4 text-2xl">
          Open inquiries
        </h2>
        {open.length ? (
          <ul className="space-y-4">
            {open.map((i) => (
              <li key={i.reference}>
                <CustomerInquiryCard inquiry={i} placement="account_inquiries" />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            illustration="inquiries"
            icon={<Inbox className="h-6 w-6" />}
            title="No open inquiries"
            body="When you ask us to check availability and price, it appears here with who's handling it and when they'll reply."
            action={<ButtonLink href="/search">Browse experiences</ButtonLink>}
            className="sm:[&_img]:max-w-[200px]"
          />
        )}
      </section>

      {closed.length > 0 && (
        <section className="mt-10" aria-labelledby="closed">
          <h2 id="closed" className="mb-4 text-2xl">
            Completed
          </h2>
          <ul className="space-y-4">
            {closed.map((i) => (
              <li key={i.reference}>
                <CustomerInquiryCard inquiry={i} placement="account_inquiries" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="mt-8 text-sm text-ink-700">
        Once an inquiry is confirmed and paid, the trip appears under{" "}
        <Link href="/account/bookings" className="relative font-bold text-sun-700 underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']">
          Trips
        </Link>
        . Made an inquiry with different details?{" "}
        <Link href="/inquiry/track" className="relative font-bold text-sun-700 underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']">
          Track it with the reference
        </Link>
        .
      </p>
    </>
  );
}
