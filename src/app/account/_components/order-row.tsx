import { Badge } from "@/components/ui/badge";
import { PrivateButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/primitives";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { PriceText } from "@/components/commerce/dirham-sign";
import { shownOrderState, toneForState } from "@/components/commerce/order-status/presenters";
import { StatePill } from "@/components/commerce/order-status/state-pill";
import type { CustomerOrderStatus } from "@/lib/customer-status";
import type { Currency, Money, PaxCount } from "@/lib/types";
import { formatDateKey, paxLabel, paxTotal, priceIn } from "@/lib/utils";

/**
 * Customer order projection (`customerService.listOrders`): reference,
 * status, when it was placed, the items and the total — nothing about net
 * cost or the payment instrument. Structural so the server DTO satisfies it
 * without an adapter; `total` and `totals.total` are both accepted.
 */
export interface CustomerOrderLike {
  reference: string;
  status: string;
  placedAt?: string;
  currency?: Currency;
  total?: Money;
  totals?: { total?: Money };
  items: Array<{
    id?: string;
    title: string;
    date?: string;
    time?: string;
    pax?: PaxCount;
  }>;
}

/** The parts of the B5 status projection a trips row shows. */
export type OrderRowStatus = Pick<CustomerOrderStatus, "state" | "tone" | "headline">;

/** The row's part of a projection, with the state as the booking page words it. */
export function orderRowStatus(s: CustomerOrderStatus): OrderRowStatus {
  const state = shownOrderState(s);
  return { state, tone: state === s.state ? s.tone : toneForState(state), headline: s.headline };
}

export function orderTotal(order: CustomerOrderLike): Money | undefined {
  return order.total ?? order.totals?.total;
}

/** Fallback labels for the stored order status, used only when no projection is available for the row. */
const STATUS_LABEL: Record<string, string> = {
  pending_payment: "Awaiting payment",
  payment_failed: "Payment did not go through",
  paid: "Payment received",
  supplier_pending: "Awaiting operator",
  confirmed: "Confirmed",
  partially_confirmed: "Partly confirmed",
  cancelled: "Cancelled",
  refunded: "Refunded",
  completed: "Completed",
};

function statusTone(status: string): "trust" | "warn" | "neutral" {
  if (status === "confirmed" || status === "completed") return "trust";
  if (status === "supplier_pending" || status === "pending_payment" || status === "payment_failed" || status === "partially_confirmed") return "warn";
  return "neutral";
}

/** Earliest activity date on the order, as a YYYY-MM-DD key, if any item has one. */
export function orderFirstDate(order: CustomerOrderLike): string | undefined {
  return order.items
    .map((i) => i.date)
    .filter((d): d is string => Boolean(d))
    .sort()[0];
}

/**
 * The item the row's date and guests line describes: the one with the earliest
 * date, or, when no item is dated, the first that carries a party. Date and
 * guests always come from this one item, never from two different ones.
 */
export function orderLeadItem(order: CustomerOrderLike): CustomerOrderLike["items"][number] | undefined {
  const first = orderFirstDate(order);
  return first ? order.items.find((i) => i.date === first) : order.items.find((i) => i.pax);
}

/** "3 guests" for the row's lead item (`orderLeadItem`), if it carries a party. */
export function orderGuestsLabel(order: CustomerOrderLike): string | undefined {
  const pax = orderLeadItem(order)?.pax;
  if (!pax) return undefined;
  const n = paxTotal(pax);
  if (n <= 0) return undefined;
  return `${n} guest${n === 1 ? "" : "s"}`;
}

/** The row's date and guests line, e.g. "Sat, 5 Dec 2026 · 3 guests", both from the lead item; empty when it has neither. */
export function orderMetaLine(order: CustomerOrderLike): string {
  const date = orderFirstDate(order);
  return [date ? formatDateKey(date, { year: "numeric" }) : null, orderGuestsLabel(order)].filter(Boolean).join(" · ");
}

/**
 * One order, customer view (owner pick 30: the row as built, with the planned
 * fixes of preview spec P22): the title once (the first item, "+ n more" for
 * the rest), the trip date and guests, the status in words, the reference at
 * 14px ink-700, the total, and one action.
 *
 * With `status` (the B5 projection for an order this customer may open) the
 * row shows the projection's state label and headline and its action is
 * "View booking", the order's status page `/booking/<reference>`, which
 * carries the help options. Without it (an order listed by phone match only,
 * which the status page does not open, TKT-4, or a projection that failed to
 * load) the row keeps the stored status label and the WhatsApp follow-up with
 * the reference pre-filled, the only way on for that order. Such a customer
 * has no booking page, so the row lists every item with its date, start time
 * and guests (review K, S-4): the first item's details under the heading that
 * names it, then each further item with its title.
 */

/** " · "-joined date, start time and guests of one item. */
function itemDetails(item: CustomerOrderLike["items"][number]): string {
  return [item.date ? formatDateKey(item.date, { year: "numeric" }) : null, item.time, item.pax ? paxLabel(item.pax) : null]
    .filter(Boolean)
    .join(" · ");
}
export function OrderRow({ order, placement, status }: { order: CustomerOrderLike; placement: string; status?: OrderRowStatus | null }) {
  const first = order.items[0];
  const extra = order.items.length - 1;
  const total = orderTotal(order);
  const currency = order.currency ?? "INR";
  const title = first ? first.title : "Booking";
  const meta = orderMetaLine(order);
  // No status page to open: the items are listed here instead of the one-line summary.
  const listItems = !status && order.items.length > 0;

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="text-[1.02rem] leading-snug text-ink-900">
            {title}
            {extra > 0 && <span className="font-sans text-sm font-semibold text-ink-700"> + {extra} more</span>}
          </h3>
          {listItems ? (
            <ul className="mt-1 space-y-1 text-sm tnum text-ink-800">
              {order.items.map((item, i) => {
                const details = itemDetails(item);
                const line = i === 0 ? details : [item.title, details].filter(Boolean).join(" · ");
                return line ? <li key={item.id ?? `${order.reference}-${i}`}>{line}</li> : null;
              })}
            </ul>
          ) : (
            meta && <p className="mt-1 text-sm tnum text-ink-800">{meta}</p>
          )}
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-700">
            {status ? (
              <StatePill state={status.state} tone={status.tone} size="sm" />
            ) : (
              <Badge tone={statusTone(order.status)} size="sm">
                {STATUS_LABEL[order.status] ?? order.status.replace(/_/g, " ")}
              </Badge>
            )}
            <span className="tnum">Ref {order.reference}</span>
          </p>
          {status && <p className="mt-1 text-sm text-ink-700">{status.headline}</p>}
          {total && (
            <p className="mt-2 text-sm text-ink-700">
              Total <span className="font-bold tnum text-ink-900"><PriceText text={priceIn(total, currency)} /></span>
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-2">
          {/* A full page load into the private route (PRV-4): see `PrivateButtonLink`. */}
          {status ? (
            <PrivateButtonLink
              href={`/booking/${encodeURIComponent(order.reference)}`}
              variant="outline"
              size="md"
              className="w-full sm:w-auto"
            >
              View booking<span className="sr-only">: {title}, {order.reference}</span>
            </PrivateButtonLink>
          ) : (
            <WhatsAppButton
              size="md"
              variant="whatsapp"
              label="Get help with this trip"
              className="w-full sm:w-auto"
              context={{ intent: "booking_support", bookingReference: order.reference, placement }}
            />
          )}
        </div>
      </div>
    </Card>
  );
}
