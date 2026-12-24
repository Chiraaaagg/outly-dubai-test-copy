import type { Metadata } from "next";
import Link from "next/link";
import { PageView } from "@/components/analytics/page-view";
import { ButtonLink } from "@/components/ui/button";
import { toDateKey } from "@/lib/utils";
import { customerService } from "@/server/services/customer.service";
import { loadCustomerOrderStatusFromCookies } from "@/server/services/order-status.service";
import { OrderRow, orderFirstDate, type OrderRowStatus } from "../_components/order-row";
import { requireCustomer } from "../_lib/session";

export const metadata: Metadata = {
  title: "Trips",
  robots: { index: false, follow: false },
};

/**
 * TRIPS (customer-auth contract §4; preview spec P22)
 *
 * Paid orders linked to the signed-in customer, upcoming first, then past and
 * cancelled. Each order is one row (owner pick 30): title, date and guests,
 * status in words, reference, "View booking". A heading is printed only over
 * a list that has rows ("Past trips" only when there are any); with no trips
 * at all the page shows one empty block. The loading state is the account's
 * `loading.tsx` (three row skeletons, announced once).
 *
 * B5: for each order the customer may open (`orders.customer_id` is theirs;
 * never a phone match, TKT-4) the row shows the server status projection's
 * state and headline and links to `/booking/<reference>`. Orders listed by
 * phone match only, or whose projection fails to load, keep the stored
 * status label and the WhatsApp follow-up.
 */
export default async function BookingsPage() {
  const session = await requireCustomer("/account/bookings");
  const orders = await customerService.listOrders(session);
  const today = toDateKey(new Date());
  const statuses = await projections(orders.map((o) => o.reference));

  const isPast = (o: (typeof orders)[number]) => {
    if (o.status === "cancelled" || o.status === "completed") return true;
    const d = orderFirstDate(o);
    return Boolean(d && d < today);
  };
  const upcoming = orders
    .filter((o) => !isPast(o))
    .sort((a, b) => (orderFirstDate(a) ?? "9999").localeCompare(orderFirstDate(b) ?? "9999"));
  const past = orders
    .filter(isPast)
    .sort((a, b) => (orderFirstDate(b) ?? "").localeCompare(orderFirstDate(a) ?? ""));

  return (
    <>
      <PageView pageType="account_bookings" />

      {orders.length === 0 && (
        <div className="mx-auto flex max-w-[520px] flex-col items-center gap-4 px-4 py-8 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/empty/outlyy-empty-bookings.svg"
            alt=""
            width={320}
            height={200}
            loading="lazy"
            decoding="async"
            className="mx-auto h-auto w-full max-w-[200px]"
          />
          <h2 className="text-lg">No trips yet.</h2>
          <ButtonLink href="/search">Browse experiences</ButtonLink>
        </div>
      )}

      {upcoming.length > 0 && (
        <section aria-labelledby="upcoming">
          <h2 id="upcoming" className="mb-4 text-2xl">
            Upcoming
          </h2>
          <ul className="space-y-4">
            {upcoming.map((o) => (
              <li key={o.reference}>
                <OrderRow order={o} placement="account_bookings" status={statuses.get(o.reference)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {past.length > 0 && (
        <section className={upcoming.length > 0 ? "mt-10" : undefined} aria-labelledby="past">
          <h2 id="past" className="mb-4 text-2xl">
            Past trips
          </h2>
          <ul className="space-y-4">
            {past.map((o) => (
              <li key={o.reference}>
                <OrderRow order={o} placement="account_bookings" status={statuses.get(o.reference)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="mt-8 text-sm text-ink-700">
        Trips are linked to the email or number you sign in with. Booked with different details?{" "}
        <Link href="/manage-booking" className="relative font-bold text-sun-700 underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']">
          Find a booking
        </Link>
        .
      </p>
    </>
  );
}

/** At most this many projections per page view; older rows fall back to the stored status. */
const MAX_PROJECTIONS = 20;

async function projections(references: string[]): Promise<Map<string, OrderRowStatus>> {
  const out = new Map<string, OrderRowStatus>();
  const wanted = references.slice(0, MAX_PROJECTIONS);
  const loaded = await Promise.all(wanted.map((ref) => loadCustomerOrderStatusFromCookies(ref).catch(() => null)));
  for (const [i, ref] of wanted.entries()) {
    const s = loaded[i];
    if (s) out.set(ref, { state: s.state, tone: s.tone, headline: s.headline });
  }
  return out;
}
