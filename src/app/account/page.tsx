import type { Metadata } from "next";
import Link from "next/link";
import { PageView } from "@/components/analytics/page-view";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/primitives";
import { isClosedStatus } from "@/lib/inquiry-stages";
import { toDateKey } from "@/lib/utils";
import { customerService } from "@/server/services/customer.service";
import { loadCustomerOrderStatusFromCookies } from "@/server/services/order-status.service";
import { InquiryRow } from "./_components/inquiry-row";
import { OrderRow, orderFirstDate, orderRowStatus } from "./_components/order-row";
import { requireCustomer } from "./_lib/session";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false },
};

/** Text link style of the account pages. */
const LINK = "relative font-bold text-sun-700 underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']";

/**
 * ACCOUNT OVERVIEW (customer-auth contract §4; preview spec P21)
 *
 * Real data only, and nothing that sells or repeats the tabs: the next trip
 * and the open inquiry as rows (owner pick 30), then one Help link. A new
 * account, with no trip and no inquiry at all, sees one welcome block: the
 * illustration capped at 200px, "Nothing booked yet." and one action. No
 * quick-link cards, no popularity rail, no WhatsApp band.
 */
export default async function AccountPage() {
  const session = await requireCustomer("/account");
  const [inquiries, orders] = await Promise.all([
    customerService.listInquiries(session),
    customerService.listOrders(session),
  ]);

  const open = inquiries.filter((i) => !isClosedStatus(i.status));
  const today = toDateKey(new Date());
  const upcoming = orders
    .filter((o) => o.status !== "cancelled" && o.status !== "completed")
    .filter((o) => {
      const d = orderFirstDate(o);
      return !d || d >= today;
    })
    .sort((a, b) => (orderFirstDate(a) ?? "9999").localeCompare(orderFirstDate(b) ?? "9999"));

  const nextInquiry = open[0];
  const nextTrip = upcoming[0];
  // Server projection for the row, as in Trips; null for orders linked only by phone (TKT-4).
  const nextTripStatus = nextTrip ? await loadCustomerOrderStatusFromCookies(nextTrip.reference).catch(() => null) : null;
  const isNew = orders.length === 0 && inquiries.length === 0;

  return (
    <>
      <PageView pageType="account_dashboard" />

      {isNew ? (
        <EmptyState
          illustration="bookings"
          headingAs="h2"
          title="Nothing booked yet."
          body="Bookings and inquiries you make while signed in appear here."
          action={<ButtonLink href="/search">Browse experiences</ButtonLink>}
          className="sm:[&_img]:max-w-[200px]"
        />
      ) : (
        <>
          {nextTrip && (
            <section aria-labelledby="dash-trip" className="mb-8">
              <h2 id="dash-trip" className="mb-3 text-xl">
                Next trip
              </h2>
              <OrderRow order={nextTrip} placement="account_dashboard" status={nextTripStatus && orderRowStatus(nextTripStatus)} />
            </section>
          )}

          {nextInquiry && (
            <section aria-labelledby="dash-inquiry" className="mb-8">
              <h2 id="dash-inquiry" className="mb-3 text-xl">
                Open inquiry
              </h2>
              <InquiryRow inquiry={nextInquiry} />
              {open.length > 1 && (
                <p className="mt-3 text-sm">
                  <Link href="/account/inquiries" className={LINK}>
                    All {open.length} open inquiries
                  </Link>
                </p>
              )}
            </section>
          )}

          {!nextTrip && !nextInquiry && (
            <p className="mb-8 text-base text-ink-700">
              No upcoming trips or open inquiries.{" "}
              <Link href="/search" className={LINK}>
                Browse experiences
              </Link>
            </p>
          )}
        </>
      )}

      <p className="mt-8 text-sm">
        <Link href="/support" className={LINK}>
          Help
        </Link>
      </p>
    </>
  );
}
