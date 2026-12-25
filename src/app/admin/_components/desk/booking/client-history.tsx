import Link from "next/link";
import { Alert } from "@/components/ui/primitives";
import type { ClientHistoryView, SameActivityView } from "@/server/staffdesk/after-sale-contracts";
import { dateKey, fmtKey } from "../format";

/** "12 Dec" from a travel date, with the year when it is not this one. */
function shortDate(key: string): string {
  const day = fmtKey(key).split(" ").slice(1).join(" ");
  const year = key.slice(0, 4);
  return year === dateKey().slice(0, 4) ? day : `${day} ${year}`;
}

/** One line under the client: how often this phone number booked before, and what last (doc 34 §3.2). */
export function ClientHistory({ history }: { history: ClientHistoryView | null }) {
  if (!history) return null;
  const { count, last } = history;
  const times = count === 1 ? "once" : count > 99 ? "99 or more times" : `${count} times`;
  return (
    <span className="mt-0.5 block text-sm font-normal text-ink-700">
      Booked {times} before. Last:{" "}
      {last.href ? (
        <Link
          href={last.href}
          className="relative font-semibold text-ink-900 underline decoration-ink-400 underline-offset-4 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] hover:decoration-ink-900"
        >
          {last.title}
        </Link>
      ) : (
        last.title
      )}
      , {shortDate(last.date)}.
    </span>
  );
}

/** Above the total, before payment. It warns and stops nothing. */
export function SameActivity({ same }: { same: SameActivityView | null }) {
  if (!same) return null;
  return (
    <Alert tone="warning" title="This client already has this activity on this date">
      {same.reference ? `Booking ${same.reference}. Check with the client before you take payment.` : "Ask a manager to check."}
    </Alert>
  );
}
