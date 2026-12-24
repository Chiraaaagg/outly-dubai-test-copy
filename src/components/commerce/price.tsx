import { Info } from "lucide-react";
import { allDisplays, type DisplayCurrency } from "@/lib/currency";
import { PriceText } from "./dirham-sign";
import type { Money, PriceBand } from "@/lib/types";
import type { PriceDisplay } from "@/lib/catalog/price-display";
import { PRICE_NOTE } from "@/lib/claims";
import { PAGE_PAX_AGES, priceLineAges, type PaxAgeBands } from "@/lib/pax-ages";
import { cn } from "@/lib/utils";

/**
 * Price presentation.
 *
 * What a price means is decided once, in `priceDisplayFor`
 * (`lib/catalog/price-display`), and this file only draws it (frontend
 * review 140, FR-1, FR-6):
 *
 *  - no adult price → "Price on request", never "from" beside a zero;
 *  - a quote-only listing → "from … per booking";
 *  - an inquiry listing → "from … per adult", with the note that we confirm
 *    the final price before you pay;
 *  - an instant listing → "… per adult", with the note that taxes and fees
 *    are included.
 *
 * The note text comes from `PRICE_NOTE` in `lib/claims`. No struck reference
 * price and no saving percentage are drawn: no listing has a recorded source
 * for one (D-4; `referencePriceFor` returns null until it does).
 *
 * ## Why every price renders three times
 *
 * These pages are statically prerendered (`revalidate = 60`), so the server
 * has no visitor to render for. Reading the currency from React state instead
 * would mean the HTML ships one currency and JavaScript swaps it after
 * hydration — a visible flash and a layout shift on the single most important
 * number on the page.
 *
 * So `Money` is rendered in all three currencies and CSS shows one, keyed off
 * `data-ccy` on `<html>` which is set before the first paint. That makes these
 * plain Server Components: no `useApp()`, no client bundle, no hydration cost,
 * and the price is correct in the very first byte. The extra markup is about
 * 30 bytes per price before compression.
 */

const CLASS_FOR: Record<DisplayCurrency, string> = {
  INR: "ccy-v ccy-inr",
  AED: "ccy-v ccy-aed",
  USD: "ccy-v ccy-usd",
};

/**
 * One amount, in every currency, with CSS deciding which is visible.
 * `tnum` keeps the digits monospaced so swapping currency cannot reflow a row.
 * The dirham rendering shows the Dirham sign, with "AED" for screen readers
 * (`PriceText`); `allDisplays` itself stays plain text.
 */
export function Amount({ money, className }: { money: Money; className?: string }) {
  const shown = allDisplays(money);
  return (
    <span className={cn("ccy tnum", className)}>
      <span className={CLASS_FOR.INR}>{shown.INR}</span>
      <span className={CLASS_FOR.AED}>
        <PriceText text={shown.AED} />
      </span>
      <span className={CLASS_FOR.USD}>{shown.USD}</span>
    </span>
  );
}

export function Price({
  money,
  className,
  size = "md",
}: {
  money: Money;
  className?: string;
  size?: "sm" | "md" | "lg" | "xl";
}) {
  const sizes = {
    sm: "text-base",
    md: "text-lg",
    lg: "text-2xl",
    xl: "text-[2rem] leading-none",
  }[size];
  return <Amount money={money} className={cn("font-display font-bold text-ink-900", sizes, className)} />;
}

/** The note under a price, by what the price means (`PriceDisplay.note`). */
function PriceNote({ display, className }: { display: PriceDisplay; className?: string }) {
  if (display.kind === "on_request") {
    return <p className={cn("mt-1 max-w-sm text-xs leading-relaxed text-ink-600", className)}>{PRICE_NOTE.onRequest}</p>;
  }
  if (!display.note) return null;
  const instant = display.note === "instant";
  return (
    <p
      className={cn(
        "mt-1 flex items-center gap-1.5 text-xs font-semibold",
        instant ? "text-[var(--color-success)]" : "text-ink-600",
        className,
      )}
    >
      <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {instant ? PRICE_NOTE.instant : PRICE_NOTE.inquiry}
    </p>
  );
}

const ON_REQUEST_SIZE = {
  sm: "text-base",
  md: "text-lg",
  lg: "text-xl",
  xl: "text-2xl leading-tight",
} as const;

export function PriceBlock({
  display,
  band,
  size = "lg",
  showNote = true,
  compact,
  ages = PAGE_PAX_AGES,
  childrenSold = true,
  infantsSold = true,
  className,
}: {
  /** What the headline price means: `priceDisplayFor(activity)` from `lib/catalog/price-display`. */
  display: PriceDisplay;
  /** The listing's price band: only the child, senior and infant lines are read from it. */
  band: PriceBand;
  /** False when no option of the listing can book children (`listingSellsChildren`, guest picker fix): no child line then. */
  childrenSold?: boolean;
  /** False when no option of the listing can book infants (`listingSellsInfants`, review 102 N4-05): no infant line then. */
  infantsSold?: boolean;
  /** Child and infant ages for the price lines (`listingPaxAges`, doc 30 N4); null when the options differ. Default: the page's own. */
  ages?: PaxAgeBands | null;
  size?: "sm" | "md" | "lg" | "xl";
  /** The note under the price (`PRICE_NOTE` for the listing's mode). */
  showNote?: boolean;
  /** Headline and note only: no child, senior or infant lines. */
  compact?: boolean;
  className?: string;
}) {
  const ageLabel = priceLineAges(ages);
  // Child, senior and infant lines only beside a per-adult amount: a per-booking
  // price or a price on request has no per-guest figures to list.
  const paxLines = !compact && display.kind === "amount" && display.unit === "per adult";

  return (
    <div className={className}>
      {display.kind === "on_request" ? (
        <p className={cn("font-display font-bold text-ink-900", ON_REQUEST_SIZE[size])}>Price on request</p>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {display.prefix && <span className="text-xs font-semibold text-ink-500">{display.prefix}</span>}
          <Price money={display.amount} size={size} />
          <span className="text-sm font-medium text-ink-500">{display.unit}</span>
        </div>
      )}

      {showNote && <PriceNote display={display} />}

      {paxLines && ((childrenSold && band.child) || band.senior || (infantsSold && band.infant)) && (
        <ul className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-ink-600">
          {childrenSold && band.child && (
            <li>
              {ageLabel.child}: <Amount money={band.child} className="font-bold" />
            </li>
          )}
          {band.senior && band.senior.inr !== band.adult.inr && (
            <li>
              Senior (60+): <Amount money={band.senior} className="font-bold" />
            </li>
          )}
          {infantsSold && band.infant && band.infant.inr === 0 && (
            <li>
              {ageLabel.infant}: <strong className="font-bold">Free</strong>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Card-sized price: no note, no pax lines. Used inside activity cards. */
export function CardPrice({ display }: { display: PriceDisplay }) {
  if (display.kind === "on_request") {
    return <p className="font-display text-base font-bold text-ink-900">Price on request</p>;
  }
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      {display.prefix && <span className="text-xs font-semibold uppercase tracking-wide text-ink-500">{display.prefix}</span>}
      <Amount money={display.amount} className="font-display text-xl font-bold text-ink-900" />
      <span className="w-full text-xs font-medium text-ink-500">{display.unit}</span>
    </div>
  );
}

export { CurrencyToggle } from "./currency-toggle";
