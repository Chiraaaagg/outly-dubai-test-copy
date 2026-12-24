"use client";

import Link from "next/link";
import { Check, Minus, X } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { ButtonLink } from "@/components/ui/button";
import { Scene } from "@/components/ui/scene";
import { PriceText } from "./dirham-sign";
import { cardCue, isInstantConfirmation, priceDisplayFor } from "@/lib/catalog/price-display";
import type { PublicActivity } from "@/lib/catalog/public-activity";
import { cn, formatDuration, priceIn } from "@/lib/utils";
import type { DisplayCurrency } from "@/lib/currency";

/**
 * Comparison table.
 *
 * PRD §3.2 stage 3: "This is where we win or lose. Our ADP must make the
 * comparison itself easy." Persona A opens three tabs and builds this table in
 * his head; we build it for him. It attacks the travel agent's opacity and the
 * OTA's flat listings at the same time.
 *
 * Every cell states a field of the listing or says "Not stated" (frontend
 * review 140, FR-5): no rating row, no confirmation time, and the price is
 * drawn by `priceDisplayFor` ("Price on request" when there is none).
 * Cards no longer carry a Compare control (owner decision, 2 December 2026)
 * and the /compare page is retired (O-6, it redirects to /activities). The
 * table stays for the editorial comparisons on landing pages.
 */

export type CompareColumn =
  | "price"
  | "duration"
  | "pickup"
  | "confirmation"
  | "cancellation"
  | "dietary"
  | "private";

const ROWS: { id: CompareColumn; label: string; render: (a: PublicActivity, currency: DisplayCurrency) => React.ReactNode }[] =
  [
    {
      id: "price",
      label: "Price",
      render: (a, c) => {
        const d = priceDisplayFor(a, { surface: "card" });
        if (d.kind === "on_request") return <span className="font-semibold">Price on request</span>;
        return (
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            {d.prefix && <span className="text-xs font-semibold text-ink-500">{d.prefix}</span>}
            <span className="font-display text-lg font-bold tnum"><PriceText text={priceIn(d.amount, c)} /></span>
            <span className="text-xs text-ink-500">{d.unit}</span>
          </span>
        );
      },
    },
    {
      id: "duration",
      label: "Duration",
      render: (a) => formatDuration(a.durationMinutes),
    },
    {
      id: "pickup",
      label: "Hotel pickup",
      render: (a) =>
        a.pickupIncluded ? (
          <Yes>
            Included · {a.pickupZones.length ? `${a.pickupZones.length} ${a.pickupZones.length === 1 ? "area" : "areas"}` : "areas not stated"}
          </Yes>
        ) : (
          <No>Meet at the venue</No>
        ),
    },
    {
      id: "confirmation",
      label: "Confirmation",
      render: (a) =>
        isInstantConfirmation(a) ? <Yes>Instant</Yes> : <No>Operator confirms</No>,
    },
    {
      id: "cancellation",
      label: "Free cancellation",
      render: (a) =>
        a.freeCancellationHours > 0 ? (
          <Yes>Up to {a.freeCancellationHours}h before</Yes>
        ) : (
          <No>Non-refundable</No>
        ),
    },
    {
      id: "dietary",
      label: "Food options",
      render: (a) =>
        a.dietary.length ? (
          <span className="text-sm">
            {a.dietary.includes("jain") ? (
              <Yes>Jain &amp; pure veg</Yes>
            ) : a.dietary.includes("veg") ? (
              <Yes>Pure veg available</Yes>
            ) : (
              a.dietary.join(", ")
            )}
          </span>
        ) : (
          <No>Not stated</No>
        ),
    },
    {
      id: "private",
      label: "Private option",
      render: (a) =>
        a.isPrivate || a.variants.some((v) => v.isPrivate) ? (
          <Yes>Available</Yes>
        ) : (
          <No>Shared only</No>
        ),
    },
  ];

function Yes({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-sm font-semibold text-[var(--color-success)]">
      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
      {children}
    </span>
  );
}

function No({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-sm text-ink-500">
      <Minus className="h-4 w-4 shrink-0" aria-hidden="true" />
      {children}
    </span>
  );
}

export function ComparisonTable({
  activities,
  columns,
  heading,
  subhead,
  onRemove,
  className,
}: {
  activities: PublicActivity[];
  columns?: CompareColumn[];
  heading?: string;
  subhead?: string;
  onRemove?: (slug: string) => void;
  className?: string;
}) {
  const { currency } = useApp();
  const rows = columns ? ROWS.filter((r) => columns.includes(r.id)) : ROWS;

  if (!activities.length) return null;

  return (
    <section className={className} aria-labelledby="compare-heading">
      {heading && (
        <div className="mb-4">
          <h2 id="compare-heading" className="text-2xl">
            {heading}
          </h2>
          {subhead && <p className="mt-1 text-[0.95rem] text-ink-600">{subhead}</p>}
        </div>
      )}

      <div className="overflow-x-auto rounded-[var(--radius-card)] border border-ink-200 bg-paper">
        <table className="w-full min-w-[42rem] border-collapse text-left">
          <caption className="sr-only">
            Side-by-side comparison of {activities.map((a) => a.title).join(", ")}
          </caption>
          <thead>
            <tr>
              <th scope="col" className="w-40 border-b border-ink-200 p-4 align-bottom">
                <span className="text-xs font-bold uppercase tracking-wide text-ink-500">
                  Compare
                </span>
              </th>
              {activities.map((a) => (
                <th key={a.slug} scope="col" className="border-b border-ink-200 p-4 align-bottom">
                  <div className="relative">
                    {onRemove && (
                      <button
                        type="button"
                        onClick={() => onRemove(a.slug)}
                        className="absolute -right-1 -top-1 flex h-7 w-7 items-center justify-center rounded-full bg-ink-100 text-ink-600 after:absolute after:-inset-2 after:content-[''] hover:bg-ink-200"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span className="sr-only">Remove {a.title} from comparison</span>
                      </button>
                    )}
                    <div className="mb-2 aspect-[16/10] w-full overflow-hidden rounded-[var(--radius-control)]">
                      {/* DECISION (batch D): a listing with no images passes undefined here, as today; see toCartItem in lib/pricing.ts. */}
                      <Scene src={a.images[0] as string} alt="" />
                    </div>
                    <Link
                      href={`/activities/${a.slug}`}
                      className="relative block text-sm font-bold leading-snug text-ink-900 after:absolute after:inset-x-0 after:-inset-y-3 after:content-[''] hover:underline"
                    >
                      {a.title}
                    </Link>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={row.id} className={cn(i % 2 === 1 && "bg-shell/60")}>
                <th
                  scope="row"
                  className="p-4 align-top text-sm font-bold text-ink-700"
                >
                  {row.label}
                </th>
                {activities.map((a) => (
                  <td key={a.slug} className="p-4 align-top text-sm text-ink-700">
                    {row.render(a, currency)}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th scope="row" className="p-4" />
              {activities.map((a) => (
                <td key={a.slug} className="p-4">
                  <ButtonLink href={`/activities/${a.slug}`} size="sm" block>
                    {cardCue(a)}
                  </ButtonLink>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
