import Link from "next/link";
import { bookingsHref } from "@/server/staffdesk/booking-list-query";

/** What waits for a person. The queues are linked only for someone who may open them. */
export function BookingCounts({ counts, queues }: { counts: { refundsWaiting: number; changeRequests: number; tomorrowWithoutPickupTime: number }; queues: boolean }) {
  const items = [
    { text: "Refunds waiting", n: counts.refundsWaiting, href: queues ? "/admin/bookings?queue=refunds" : null },
    { text: "Change requests", n: counts.changeRequests, href: queues ? "/admin/bookings?queue=changes" : null },
    { text: "Tomorrow without pickup time", n: counts.tomorrowWithoutPickupTime, href: bookingsHref({ day: "tomorrow", noPickup: true }) },
  ];
  return (
    <ul aria-label="Waiting for a person" className="mb-3 flex flex-wrap gap-x-5 text-sm print:hidden">
      {items.map((i) => (
        <li key={i.text}>
          {i.n > 0 && i.href ? (
            <Link href={i.href} className="inline-flex min-h-11 items-center font-semibold tnum text-ink-900 underline decoration-ink-400 underline-offset-4 hover:decoration-ink-900">
              {i.text}: {i.n}
            </Link>
          ) : (
            <span className={`inline-flex min-h-11 items-center tnum ${i.n > 0 ? "font-semibold text-ink-900" : "text-ink-600"}`}>
              {i.text}: {i.n}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
