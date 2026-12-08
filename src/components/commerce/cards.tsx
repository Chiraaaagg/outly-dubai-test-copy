import { Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Scene } from "@/components/ui/scene";
import type { Activity, Category, Collection, Combo } from "@/lib/types";
import type { ComboResolution } from "@/lib/catalog/combo-savings";
import { comboPhoto } from "@/lib/catalog/combo-photo";
import { cn } from "@/lib/utils";
import { Amount } from "@/components/commerce/price";
import { CategoryTile } from "./category-tile";
import { ListingCard } from "./listing-card";

/* ---------------------------------------------------------------------------
 * Category card — grid entry point. Delegates to `CategoryTile`
 * (`./category-tile.tsx`, the ziegfiroyt Shop by Category Grid imported from
 * 21st.dev). No emoji; the count line shows only when a count is passed.
 * ------------------------------------------------------------------------ */

export function CategoryCard({
  category,
  count,
  className,
}: {
  category: Category;
  count?: number;
  className?: string;
}) {
  return (
    <CategoryTile
      href={`/categories/${category.slug}`}
      title={category.shortName}
      image={category.heroImage}
      count={count}
      className={className}
    />
  );
}

/* ---------------------------------------------------------------------------
 * Combo card — Tier C package, a variant of `ListingCard` (owner pick 2).
 * A saving shows only when `comboSavings()` computed it from today's part
 * prices (owner change 3, FR-2): then the badge and the struck "booked
 * separately" sum both come from `resolution`, never from a typed figure on
 * the combo record. With no saving there is no badge and no strike; with a
 * part missing or unpriced the meta line reads "Package".
 *
 * Photo (FR-25, `lib/catalog/combo-photo.ts`): a combo record has no operator
 * photo of its own, so the card shows the photo of its first resolved part.
 * A page that keeps one photo from showing twice works it out with its own
 * used set and passes `photo`; otherwise the card resolves it from `parts`;
 * with neither, `Scene` draws the combo's branded tile.
 * ------------------------------------------------------------------------ */

/** The combo card's one meta line (plan 10, B2-1 pick 2). */
export function comboMeta(opts: {
  resolution: ComboResolution;
  includedCount: number;
  includedTitles?: string[];
  durationLabel?: string;
}): string {
  const titles = (opts.includedTitles ?? []).map((t) => t.trim()).filter(Boolean);
  const head =
    opts.resolution.state === "incomplete"
      ? "Package"
      : titles.length > 0
        ? `Includes: ${titles.join(", ")}`
        : opts.includedCount === 1
          ? "1 experience"
          : `${opts.includedCount} experiences`;
  const duration = opts.durationLabel?.trim();
  return duration ? `${head} · ${duration}` : head;
}

export function ComboCard({
  combo,
  resolution,
  includedCount,
  includedTitles,
  className,
  layout = "grid",
  photo,
  parts,
}: {
  combo: Combo;
  /** `comboSavings(combo, includedActivities)` from `lib/catalog/combo-savings`. */
  resolution: ComboResolution;
  /** The image to show, already chosen by the page with `comboPhoto` (wins over `parts`). */
  photo?: string;
  /** Resolved listings that may include the combo's parts; the card takes the first part's photo from them. */
  parts?: readonly Pick<Activity, "slug" | "images">[];
  /** Number of the combo's experiences that resolved to live listings. */
  includedCount: number;
  /** Titles of the resolved parts, in order, for the "Includes: …" line. */
  includedTitles?: string[];
  className?: string;
  layout?: "grid" | "rail";
}) {
  const saving = resolution.state === "saving" ? resolution : null;
  const priced = combo.bundlePrice.inr > 0 && combo.bundlePrice.aed > 0;
  const src = photo ?? (parts ? comboPhoto(combo, parts) : combo.heroImage);
  return (
    <ListingCard
      href={`/combos/${combo.slug}`}
      title={combo.name}
      media={<Scene src={src} alt="" />}
      mediaRatio="16/9"
      layout={layout}
      className={cn(layout === "rail" && "w-[20rem] sm:w-[22rem]", className)}
      badge={
        saving ? (
          <Badge tone="deal">
            Save <Amount money={saving.saving} /> per adult
          </Badge>
        ) : undefined
      }
      meta={comboMeta({ resolution, includedCount, includedTitles, durationLabel: combo.durationLabel })}
      price={
        priced ? (
          <div>
            <p className="flex flex-wrap items-baseline gap-x-2">
              <Amount money={combo.bundlePrice} className="font-display text-xl font-bold text-ink-900" />
              {saving && (
                <span className="text-sm text-ink-500">
                  <span className="sr-only">Booked separately: </span>
                  <Amount money={saving.separate} className="line-through" />
                </span>
              )}
            </p>
            <p className="text-xs font-medium text-ink-500">per adult</p>
          </div>
        ) : (
          <p className="font-display text-base font-bold text-ink-900">Price on request</p>
        )
      }
      cue="See details"
    />
  );
}

/* ---------------------------------------------------------------------------
 * Collection card — editorial entry point, a variant of `ListingCard`. The
 * count is the number of experiences the collection resolves to
 * (`resolveCurated().items.length`), passed in by the caller, never the
 * length of the stored slug list (FR-3). The tagline and audience stay on the
 * collection page, not on the card.
 * ------------------------------------------------------------------------ */

export function CollectionCard({ collection, count }: { collection: Collection; count: number }) {
  return (
    <ListingCard
      href={`/collections/${collection.slug}`}
      title={collection.name}
      media={<Scene src={collection.heroImage} alt="" />}
      meta={count === 1 ? "1 experience" : `${count} experiences`}
      cue="See details"
    />
  );
}

/* ---------------------------------------------------------------------------
 * Small utility card used across landing pages. Icon inline, no tinted disc.
 * ------------------------------------------------------------------------ */

export function BenefitCard({
  title,
  detail,
  icon,
}: {
  title: string;
  detail: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4">
      <h3 className="flex items-start gap-2 text-[0.95rem] leading-snug text-ink-900">
        <span aria-hidden="true" className="mt-0.5 shrink-0 text-sun-700">
          {icon ?? <Users className="h-4.5 w-4.5" />}
        </span>
        {title}
      </h3>
      <p className="mt-1 text-sm leading-relaxed text-ink-600">{detail}</p>
    </div>
  );
}
