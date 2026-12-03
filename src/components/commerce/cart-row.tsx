import Link from "next/link";
import { Trash2 } from "lucide-react";
import { PriceText } from "@/components/commerce/dirham-sign";
import { Scene } from "@/components/ui/scene";
import { removeButtonId } from "@/lib/cart-focus";
import type { CartItem } from "@/lib/types";
import type { DisplayCurrency } from "@/lib/currency";
import { cancellationPolicyBeforeQuote, cn, paxLabel, priceIn } from "@/lib/utils";

/**
 * One line of the trip (frontend review 140, package B4-2, preview P14, owner
 * pick 21 kept as built: restyled, not replaced).
 *
 * Photo, title, "2 adults, 1 child · 17:00", one policy sentence, price and a
 * 44px Remove button. No badges: the trip's mode is said once, in the summary
 * (`cartModeSentence`). A line the modes endpoint no longer sells is muted,
 * says "No longer available" in place of the policy and the price, and its
 * Remove button carries a visible label.
 *
 * The caller owns removal (Undo and where focus goes next); this row only
 * renders the button with the id `focusAfterRemoval` targets.
 */
export function CartRow({
  item,
  currency,
  unavailable = false,
  onRemove,
}: {
  item: CartItem;
  currency: DisplayCurrency;
  /** The modes endpoint no longer lists this listing. */
  unavailable?: boolean;
  onRemove: () => void;
}) {
  const href = `/${item.kind === "combo" ? "combos" : "activities"}/${item.slug}`;
  const meta = [item.variantName, paxLabel(item.pax), item.time].filter(Boolean).join(" · ");

  return (
    <div
      data-unavailable={unavailable ? "true" : undefined}
      className={cn(
        "flex gap-3 rounded-[var(--radius-card)] border border-ink-200 p-3 sm:gap-4 sm:p-4",
        unavailable ? "bg-ink-100" : "bg-paper",
      )}
    >
      {/* The title link is the one way in; the photo repeats it for the pointer only. */}
      <Link
        href={href}
        tabIndex={-1}
        aria-hidden="true"
        className={cn(
          "h-20 w-20 shrink-0 overflow-hidden rounded-[var(--radius-control)] sm:w-24",
          unavailable && "opacity-50 grayscale",
        )}
      >
        <Scene src={item.image} alt="" />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <Link
              href={href}
              className={cn(
                "text-[0.975rem] font-bold leading-snug hover:underline",
                unavailable ? "text-ink-600" : "text-ink-900",
              )}
            >
              {item.title}
            </Link>
            <p className="mt-0.5 text-sm text-ink-600">{meta}</p>
          </div>
          <button
            id={removeButtonId(item.id)}
            type="button"
            onClick={onRemove}
            className={cn(
              "flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-semibold",
              unavailable
                ? "border border-ink-300 bg-paper px-3 text-ink-900 hover:bg-ink-100"
                : "text-ink-500 hover:bg-ink-100 hover:text-[var(--color-danger)]",
            )}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {unavailable ? (
              <span>
                Remove<span className="sr-only"> {item.title}</span>
              </span>
            ) : (
              <span className="sr-only">Remove {item.title}</span>
            )}
          </button>
        </div>
        {unavailable ? (
          <p className="mt-2 text-sm font-semibold text-ink-900" data-testid="cart-unavailable">
            No longer available
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
            {/* Before a quote: the operator's policy, in the same words as the activity page (CO-01). */}
            <p className="min-w-0 flex-1 basis-48 text-xs leading-relaxed text-ink-600" data-testid="cart-cancellation-policy">
              {cancellationPolicyBeforeQuote(item.freeCancellationHours, { openDatedTicket: item.openDatedTicket })}
            </p>
            <p className="font-display text-lg font-bold tnum text-ink-900">
              <PriceText text={priceIn(item.total, currency)} />
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The trip's mode, said once in the summary. It follows the route the cart
 * already takes (`cartGoesToInquiry`, passed in as `inquiry`); it never
 * decides it.
 */
export function cartModeSentence(items: readonly Pick<CartItem, "fulfilmentMode">[], inquiry: boolean): string {
  if (!inquiry) return "You book and pay for the whole trip online in one go.";
  const needCheck = items.filter((i) => i.fulfilmentMode !== "instant").length;
  // Every line is bookable online, but more lines than one order takes.
  if (needCheck === 0) return "A trip this size goes to our team to confirm first. You pay after we confirm.";
  if (items.length === 1) return "This one needs our team to confirm it first. You pay after we confirm.";
  if (needCheck === 1) {
    return "One of these needs our team to confirm it, so the whole trip goes to us first. You pay after we confirm.";
  }
  if (needCheck === items.length) return "Our team confirms these with the operators first. You pay after we confirm.";
  return "Some of these need our team to confirm them, so the whole trip goes to us first. You pay after we confirm.";
}
