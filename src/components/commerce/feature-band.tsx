import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Amount } from "./price";
import { cardMeta } from "@/lib/catalog/card-model";
import { priceDisplayFor, type PriceDisplay } from "@/lib/catalog/price-display";
import type { Activity } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Feature band and listing rows (owner pick 24, "keep as built": the preview
 * design; build plan 11, B5-0; preview spec P01 section 4).
 *
 * A band is a different composition from a rail (FR-22): one large photo and
 * a short list of listings, each row one link. `ListingRowList` is exported
 * on its own for other lists of listings (the attraction hub's ticket
 * comparison, B5-3).
 *
 * Server component: no state, no motion at first paint. Hover colour on the
 * row title only on hover-capable pointers.
 */

export interface ListingRow {
  href: string;
  title: string;
  /** One line: duration, pickup… Empty or absent prints nothing. */
  meta?: string;
  /** The price as the card shows it. Ignored when `priceSlot` is given. */
  price?: PriceDisplay;
  /** A caller-drawn price for rows that are not listings (a ticket option). */
  priceSlot?: ReactNode;
}

/** A listing as a row: title, the card's meta line, the card's price. Display only. */
export function activityRow(
  a: Pick<Activity, "slug" | "title" | "durationMinutes" | "pickupIncluded" | "price" | "quoteOnly" | "fulfilmentMode" | "variants">,
): ListingRow {
  return {
    href: `/activities/${a.slug}`,
    title: a.title,
    meta: cardMeta(a),
    price: priceDisplayFor(a, { surface: "card" }),
  };
}

export function ListingRowList({
  rows,
  className,
  label,
}: {
  rows: readonly ListingRow[];
  className?: string;
  /** Names the list when no heading sits right above it. */
  label?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <ul aria-label={label} className={cn("border-t border-ink-200", className)}>
      {rows.map((row) => (
        <li key={row.href + row.title} className="border-b border-ink-200">
          <Link
            href={row.href}
            className="group/row grid min-h-16 grid-cols-[minmax(0,1fr)_1.25rem] items-center gap-x-4 gap-y-0.5 rounded-[var(--radius-control)] py-3.5 text-ink-900 sm:grid-cols-[minmax(0,1fr)_auto_1.25rem]"
          >
            <span className="min-w-0">
              <span className="block text-[0.96875rem] font-bold leading-snug transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:group-hover/row:text-sun-700">
                {row.title}
              </span>
              {row.meta ? <span className="mt-0.5 block text-[0.8125rem] text-ink-600">{row.meta}</span> : null}
            </span>
            <span className="col-start-1 row-start-2 text-left text-[0.8125rem] sm:col-start-auto sm:row-start-auto sm:text-right">
              {row.priceSlot ?? (row.price ? <RowPrice display={row.price} /> : null)}
            </span>
            <ChevronRight
              className="col-start-2 row-span-2 row-start-1 h-5 w-5 text-ink-500 sm:col-start-auto sm:row-span-1 sm:row-start-auto"
              aria-hidden="true"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The card price on one line: "from AED 105 per adult", or "Price on request". */
export function RowPrice({ display }: { display: PriceDisplay }) {
  if (display.kind === "on_request") {
    return <span className="font-semibold text-ink-900">Price on request</span>;
  }
  return (
    <span className="whitespace-nowrap text-ink-600">
      {display.prefix ? `${display.prefix} ` : null}
      <Amount money={display.amount} className="font-display text-lg font-bold text-ink-900" /> {display.unit}
    </span>
  );
}

export function FeatureBand({
  id,
  title,
  media,
  rows,
  link,
  className,
}: {
  /** Heading id; the section is labelled by it. */
  id: string;
  title: string;
  /** A `<Scene/>` with `surface="editorial"`; the band sets the ratio and radius. */
  media: ReactNode;
  rows: readonly ListingRow[];
  /** "See all 39 desert safaris": the count must be the length of a real list. */
  link?: { href: string; label: string };
  className?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={id} className={className}>
      <div className="grid grid-safe items-center gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-12">
        <div className="aspect-[16/9] overflow-hidden rounded-[var(--radius-tile)] bg-shell lg:aspect-[4/3]">{media}</div>
        <div>
          <h2 id={id} className="text-2xl leading-tight sm:text-[1.875rem]">
            {title}
          </h2>
          <ListingRowList rows={rows} className="mb-4 mt-4" />
          {link && (
            <Link
              href={link.href}
              className="inline-flex min-h-11 items-center rounded text-[0.95rem] font-semibold text-ink-900 underline decoration-ink-300 underline-offset-4 transition-[text-decoration-color] duration-150 hover:decoration-ink-900"
            >
              {link.label}
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
