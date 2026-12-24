"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpDown, ChevronDown, SlidersHorizontal } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { Button } from "@/components/ui/button";
import { RemovableChip } from "@/components/ui/chip";
import { ChipGroup, type ChipOption } from "@/components/ui/chip-group";
import { Sheet } from "@/components/ui/sheet";
import { PriceText } from "./dirham-sign";
import { track } from "@/lib/analytics";
import { useSlimCatalog } from "@/lib/catalog/client";
import { formatIn } from "@/lib/currency";
import { focusMain } from "@/lib/focus-main";
import { PRICE_STEPS, parsePriceCcy } from "@/lib/search";
import type { SortKey } from "@/lib/types";

/**
 * Filters and sort.
 *
 *  1. Filter state lives in the URL (AC-SRCH-02), so results are shareable and
 *     the back button behaves. Nothing here holds filter state in React.
 *  2. The panel is the one designed in frontend review 140 (preview filter
 *     sheet; build plan 10, B2-3, pick 11): every group is a Chip Group
 *     (`ui/chip-group`, imported from 21st.dev). On wide screens each group is
 *     a `fieldset` with its `legend`; in the phone sheet each group is a
 *     `details` with the first two open, and the footer holds "Clear all" and
 *     "Show {n} results". Group order as the preview: Type, Price, Pickup,
 *     Booking, Meals, Cancellation; then the groups the preview does not show
 *     (Who's coming, Duration, Halal, Private option), which all filter
 *     correctly today and stay until the owner decides (plan 10, Q-2).
 *  3. Price steps are per display currency (FR-24): the visitor picks a step
 *     in the currency they see and the URL gets `maxPrice` and `priceCcy`.
 *     Each step label ships all three amounts and CSS shows one, like every
 *     other price. A URL with `maxPrice` and no `priceCcy` is rupees.
 *  4. No counts on the Type chips: the slim catalogue the panel reads has no
 *     secondary categories, so a count from it would not match the results.
 */

/**
 * "Most booked" and "Highest rated" are not offered: the slim catalogue the
 * filters read carries no booking counts or ratings, and the live listings
 * have none to sort by (frontend review 140, FR-4).
 */
export const SORTS: { id: SortKey; label: string; hint: string }[] = [
  { id: "recommended", label: "Recommended", hint: "Recommended puts the closest match to your search and filters first." },
  { id: "price_asc", label: "Price: low to high", hint: "" },
  { id: "price_desc", label: "Price: high to low", hint: "" },
  { id: "duration", label: "Shortest first", hint: "" },
];

/** Meals (preview words) and Halal share the `dietary` key; Halal is its own group after the six. */
const MEALS: ChipOption[] = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
];
const HALAL: ChipOption[] = [{ value: "halal", label: "Halal" }];
const DIETARY = [...MEALS, ...HALAL];

const SUITABILITY: ChipOption[] = [
  { value: "kids", label: "Good with kids" },
  { value: "seniors", label: "Senior-friendly" },
  { value: "wheelchair", label: "Wheelchair accessible" },
  { value: "infant", label: "Infant-friendly" },
  { value: "couples", label: "Good for couples" },
];

const DURATIONS: ChipOption[] = [
  { value: "short", label: "Up to 2 hours" },
  { value: "half", label: "Half day (2–5h)" },
  { value: "full", label: "Full day (5h+)" },
];

/**
 * One-chip groups: each sets its key to "1". "Book online now" (`instant`)
 * is rendered only when the catalogue holds a listing that books online
 * (`hasInstant`): while every listing is inquiry-mode the chip would return
 * everything or nothing (PRD-6), never from fixtures.
 */
type FlagKey = "pickup" | "instant" | "freeCancellation" | "privateOnly";
const FLAG_LABELS: Record<FlagKey, string> = {
  pickup: "Hotel pickup",
  instant: "Book online now",
  freeCancellation: "Free cancellation",
  privateOnly: "Private option available",
};
const FLAG_KEYS = Object.keys(FLAG_LABELS) as FlagKey[];

const listParam = (params: Pick<URLSearchParams, "get">, key: string): string[] =>
  (params.get(key) ?? "").split(",").filter(Boolean);

/** One price step in all three currencies; CSS shows the visitor's (`data-ccy` on <html>). */
function StepAmount({ index }: { index: number }) {
  // `index` comes from mapping one currency's steps, and every currency lists the same number of steps.
  return (
    <span className="ccy tnum">
      <span className="ccy-v ccy-inr">{formatIn(PRICE_STEPS.INR[index]!, "INR")}</span>
      <span className="ccy-v ccy-aed">
        <PriceText text={formatIn(PRICE_STEPS.AED[index]!, "AED")} />
      </span>
      <span className="ccy-v ccy-usd">{formatIn(PRICE_STEPS.USD[index]!, "USD")}</span>
    </span>
  );
}

export function useFilterParams() {
  const params = useSearchParams();
  const router = useRouter();

  const set = useCallback(
    (patch: Record<string, string | null>, label?: string) => {
      const next = new URLSearchParams(params.toString());
      Object.entries(patch).forEach(([k, v]) => {
        if (v === null || v === "") next.delete(k);
        else next.set(k, v);
      });
      // A price step and its currency travel together: clearing the step clears the currency.
      if ("maxPrice" in patch && !patch.maxPrice) next.delete("priceCcy");
      next.delete("page");
      if (label) track("filter_applied", { filters: label });
      router.push(`?${next.toString()}`, { scroll: false });
    },
    [params, router],
  );

  return { params, set };
}

/**
 * Every URL key the filter panel can set. Each one is read by `matches()` in
 * `lib/search` and cleared by "Clear all", so an active filter always changes
 * the results and can always be removed (FR-4). Date and rating are not
 * filters: search has no availability or rating data to filter on.
 */
export const FILTER_KEYS = [
  "category",
  "dietary",
  "suitability",
  "instant",
  "freeCancellation",
  "pickup",
  "privateOnly",
  "duration",
  "maxPrice",
] as const;

const CLEAR_ALL: Record<string, null> = Object.fromEntries(FILTER_KEYS.map((k) => [k, null]));

export function activeFilterCount(params: URLSearchParams): number {
  return FILTER_KEYS.filter((k) => params.get(k)).length;
}

/* ---------------------------------------------------------------------------
 * Filter panel body — shared by the desktop sidebar and the phone sheet
 * ------------------------------------------------------------------------ */

type PanelMode = "side" | "sheet";

function FilterBody({ mode }: { mode: PanelMode }) {
  const { categories, activities } = useSlimCatalog();
  const { currency } = useApp();
  const { params, set } = useFilterParams();
  const hasInstant = activities.some((a) => a.fulfilmentMode === "instant");
  const inFieldset = mode === "side";

  /** A group that holds at most one value of `key`. */
  const single = (key: string) => {
    const current = params.get(key);
    return {
      type: "single" as const,
      value: current ? [current] : [],
      onChange: (next: string[]) => set({ [key]: next[0] ?? null }, `${key}:${next[0] ?? current}`),
    };
  };

  /** A group that sets its share of the comma list in `key`, keeping values another group owns. */
  const list = (key: string, own: ChipOption[]) => {
    const current = listParam(params, key);
    const mine = own.map((o) => o.value);
    return {
      value: current.filter((v) => mine.includes(v)),
      onChange: (next: string[]) => {
        const merged = [...current.filter((v) => !mine.includes(v)), ...next];
        const changed = next.find((v) => !current.includes(v)) ?? current.find((v) => mine.includes(v) && !next.includes(v));
        set({ [key]: merged.join(",") || null }, changed ? `${key}:${changed}` : undefined);
      },
    };
  };

  /** A one-chip group that sets `key` to "1". */
  const flag = (key: FlagKey) => ({
    options: [{ value: "1", label: FLAG_LABELS[key] }],
    value: params.get(key) === "1" ? ["1"] : [],
    onChange: (next: string[]) => set({ [key]: next.length ? "1" : null }, key),
  });

  // Price: the chip for step i is pressed when the URL holds step i of the currency shown. A step
  // chosen in another currency presses none (the active-filter row shows its true amount; review N-3).
  const priceCcy = parsePriceCcy(params.get("priceCcy")) ?? "INR";
  const step = priceCcy === currency ? PRICE_STEPS[priceCcy].indexOf(Number(params.get("maxPrice"))) : -1;
  const priceOptions: ChipOption[] = PRICE_STEPS[currency].map((amount, i) => ({
    value: String(i),
    label: `Under ${formatIn(amount, currency)}`,
    display: (
      <>
        Under <StepAmount index={i} />
      </>
    ),
  }));
  const onPrice = (next: string[]) => {
    if (next[0] === undefined) return set({ maxPrice: null }, "maxPrice:none");
    const amount = PRICE_STEPS[currency][Number(next[0])];
    set({ maxPrice: String(amount), priceCcy: currency }, `maxPrice:${amount}:${currency}`);
  };

  const typeOptions: ChipOption[] = categories.map((c) => ({ value: c.slug, label: c.shortName }));

  return (
    <div className={inFieldset ? "space-y-5" : undefined}>
      <Group mode={mode} open title="Type">
        <ChipGroup label="Type" options={typeOptions} {...single("category")} withinFieldset={inFieldset} />
      </Group>

      <Group mode={mode} open title="Price (per adult)">
        <ChipGroup
          label="Price (per adult)"
          type="single"
          options={priceOptions}
          value={step >= 0 ? [String(step)] : []}
          onChange={onPrice}
          withinFieldset={inFieldset}
        />
      </Group>

      <Group mode={mode} title="Pickup">
        <ChipGroup label="Pickup" {...flag("pickup")} withinFieldset={inFieldset} />
      </Group>

      {hasInstant && (
        <Group mode={mode} title="Booking">
          <ChipGroup label="Booking" {...flag("instant")} withinFieldset={inFieldset} />
        </Group>
      )}

      <Group mode={mode} title="Meals" hint="Ask us to check meal options with the operator before you book.">
        <ChipGroup label="Meals" options={MEALS} {...list("dietary", MEALS)} withinFieldset={inFieldset} />
      </Group>

      <Group mode={mode} title="Cancellation">
        <ChipGroup label="Cancellation" {...flag("freeCancellation")} withinFieldset={inFieldset} />
      </Group>

      <Group mode={mode} title="Who's coming">
        <ChipGroup
          label="Who's coming"
          options={SUITABILITY}
          {...list("suitability", SUITABILITY)}
          withinFieldset={inFieldset}
        />
      </Group>

      <Group mode={mode} title="Duration">
        <ChipGroup label="Duration" options={DURATIONS} {...single("duration")} withinFieldset={inFieldset} />
      </Group>

      <Group mode={mode} title="Halal">
        <ChipGroup label="Halal" options={HALAL} {...list("dietary", HALAL)} withinFieldset={inFieldset} />
      </Group>

      <Group mode={mode} title="Private option">
        <ChipGroup label="Private option" {...flag("privateOnly")} withinFieldset={inFieldset} />
      </Group>
    </div>
  );
}

/**
 * One filter group. Sidebar: a `fieldset` named by its `legend`, the hint
 * under the chips. Phone sheet: a `details` (52px summary, chevron), the hint
 * above the chips; `open` marks the two that start open.
 */
function Group({
  mode,
  title,
  hint,
  open,
  children,
}: {
  mode: PanelMode;
  title: string;
  hint?: string;
  open?: boolean;
  children: ReactNode;
}) {
  if (mode === "side") {
    return (
      <fieldset className="min-w-0">
        <legend className="mb-2.5 text-[0.95rem] font-bold text-ink-900">{title}</legend>
        {children}
        {hint && <p className="mt-2 max-w-[34ch] text-[0.8125rem] leading-snug text-ink-600">{hint}</p>}
      </fieldset>
    );
  }
  return (
    <details open={open} className="group/acc border-t border-ink-200">
      <summary className="flex min-h-13 cursor-pointer list-none items-center justify-between gap-3 font-bold text-ink-900 [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown
          className="h-5 w-5 shrink-0 text-ink-600 group-open/acc:rotate-180 motion-safe:transition-transform"
          aria-hidden="true"
        />
      </summary>
      {hint && <p className="-mt-1 mb-3 text-[0.8125rem] leading-snug text-ink-600">{hint}</p>}
      <div className="pb-4">{children}</div>
    </details>
  );
}

/* ---------------------------------------------------------------------------
 * Desktop sidebar
 * ------------------------------------------------------------------------ */

export function FilterSidebar({ resultCount }: { resultCount: number }) {
  const { params, set } = useFilterParams();
  const count = activeFilterCount(new URLSearchParams(params.toString()));

  return (
    <aside className="hidden lg:block" aria-label="Filters">
      {/*
       * Sticky wrapper scrolls only when the filter card is taller than the
       * viewport, and never shows a scrollbar track (Windows paints one
       * permanently on `overflow-y: auto` boxes). The card itself is natural
       * height so short lists sit in a plain bordered box.
       */}
      <div className="no-scrollbar sticky top-32 max-h-[calc(100vh-9rem)] overflow-y-auto overscroll-contain">
        <div className="rounded-[var(--radius-tile)] border border-ink-200 bg-paper p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg">Filters</h2>
            {count > 0 && (
              <button
                type="button"
                onClick={() => set(CLEAR_ALL, "clear_all")}
                className="min-h-11 text-xs font-bold text-sun-700 underline underline-offset-2"
              >
                Clear all ({count})
              </button>
            )}
          </div>
          <p className="mb-4 text-xs text-ink-500 tnum">{resultCount} experiences match</p>
          <FilterBody mode="side" />
        </div>
      </div>
    </aside>
  );
}

/* ---------------------------------------------------------------------------
 * Mobile toolbar: filter drawer + sort drawer
 * ------------------------------------------------------------------------ */

export function FilterToolbar({ resultCount }: { resultCount: number }) {
  const { params, set } = useFilterParams();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const count = useMemo(
    () => activeFilterCount(new URLSearchParams(params.toString())),
    [params],
  );
  const sort = (params.get("sort") as SortKey) ?? "recommended";
  const sortLabel = SORTS.find((s) => s.id === sort)?.label ?? "Recommended";

  return (
    <>
      <div className="sticky top-[7.5rem] z-30 -mx-4 mb-4 flex flex-wrap gap-2 border-b border-ink-200 bg-sand/95 px-4 py-2.5 backdrop-blur lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0 lg:py-0">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setFiltersOpen(true)}
          className="lg:hidden"
        >
          <SlidersHorizontal className="h-4 w-4" />
          Filters
          {count > 0 && (
            <span className="rounded-full bg-sun-500 px-1.5 text-xs font-bold tnum text-ink-900">
              {count}
            </span>
          )}
        </Button>
        <Button variant="outline" size="sm" onClick={() => setSortOpen(true)}>
          <ArrowUpDown className="h-4 w-4" />
          {sortLabel}
        </Button>
        <p className="ml-auto flex items-center text-xs text-ink-500 tnum lg:hidden">
          {resultCount} results
        </p>
      </div>

      <Sheet
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        description={`${resultCount} experiences match`}
        footer={
          <div className="flex items-center justify-between gap-3">
            <Button variant="ghost" onClick={() => set(CLEAR_ALL, "clear_all")}>
              Clear all
            </Button>
            <Button onClick={() => setFiltersOpen(false)}>Show {resultCount} results</Button>
          </div>
        }
      >
        <FilterBody mode="sheet" />
      </Sheet>

      <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title="Sort by">
        <div className="space-y-1">
          {SORTS.map((s) => (
            <label
              key={s.id}
              className="flex min-h-13 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] p-3 hover:bg-shell"
            >
              <input
                type="radio"
                name="sort"
                checked={sort === s.id}
                onChange={() => {
                  set({ sort: s.id === "recommended" ? null : s.id });
                  track("sort_applied", { sort: s.id });
                  setSortOpen(false);
                }}
                className="mt-1 h-4 w-4 accent-ink-900"
              />
              <span>
                <span className="block text-sm font-bold text-ink-900">{s.label}</span>
                {s.hint && <span className="block text-xs text-ink-500">{s.hint}</span>}
              </span>
            </label>
          ))}
        </div>
      </Sheet>
    </>
  );
}

/** Where focus goes after an applied filter is removed: a chip (by its id), "Clear all", or the results heading. */
export type FilterFocusTarget = { chip: string } | "clear" | "heading";

/** The id of an applied filter's chip (key and value, made safe for an id). */
export function activeFilterChipId(key: string, value: string): string {
  return `active-filter-${key}-${value}`.replace(/[^\w-]/g, "_");
}

/** The id of the active-filter row's "Clear all". */
export const ACTIVE_FILTERS_CLEAR_ID = "active-filters-clear";

/**
 * After a chip is removed the pressed button is gone (independent review of
 * Batch 2, S-7): focus moves to the next chip, else "Clear all" (still there
 * while another chip is), else the results heading. `ids` are the chips in the
 * order shown.
 */
export function focusAfterFilterRemoval(ids: readonly string[], removed: string): FilterFocusTarget {
  const at = ids.indexOf(removed);
  const next = at === -1 ? undefined : ids[at + 1];
  if (next) return { chip: next };
  return ids.length > 1 && at !== -1 ? "clear" : "heading";
}

/**
 * Applied filters, each a `RemovableChip` named "Remove filter: <label>",
 * with "Clear all" after them. Labels are the chip labels; a price shows the
 * step in the currency it was chosen in.
 *
 * Removing a chip or pressing "Clear all" keeps focus on the page (review
 * S-7): the next chip, else "Clear all", else the results heading
 * (`headingId`, given by the page and made focusable with tabIndex -1), else
 * the main content.
 */
export function ActiveFilterPills({ headingId }: { headingId?: string } = {}) {
  const { categories } = useSlimCatalog();
  const { params, set } = useFilterParams();
  // The focus move waiting for the URL change a removal starts. The row stays mounted while the
  // results change (it renders nothing once no filter is left), so the effect still runs.
  const pendingFocus = useRef<FilterFocusTarget | null>(null);

  // Runs once the new URL has rendered.
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    const id = target === "heading" ? headingId : target === "clear" ? ACTIVE_FILTERS_CLEAR_ID : target.chip;
    const el = id ? document.getElementById(id) : null;
    if (el) el.focus();
    else focusMain();
  }, [params, headingId]);

  const entries: { key: string; value: string; label: string; display?: ReactNode }[] = [];
  const labelOf = (options: ChipOption[], v: string) => options.find((o) => o.value === v)?.label ?? v;

  const category = params.get("category");
  if (category)
    entries.push({
      key: "category",
      value: category,
      label: categories.find((c) => c.slug === category)?.shortName ?? category.replace(/-/g, " "),
    });
  const maxPrice = params.get("maxPrice");
  if (maxPrice) {
    const text = formatIn(Number(maxPrice), parsePriceCcy(params.get("priceCcy")) ?? "INR");
    entries.push({
      key: "maxPrice",
      value: maxPrice,
      label: `Under ${text}`,
      display: (
        <>
          Under <PriceText text={text} />
        </>
      ),
    });
  }
  FLAG_KEYS.forEach((k) => {
    if (params.get(k) === "1") entries.push({ key: k, value: "1", label: FLAG_LABELS[k] });
  });
  const duration = params.get("duration");
  if (duration) entries.push({ key: "duration", value: duration, label: labelOf(DURATIONS, duration) });
  listParam(params, "dietary").forEach((d) => entries.push({ key: "dietary", value: d, label: labelOf(DIETARY, d) }));
  listParam(params, "suitability").forEach((s) =>
    entries.push({ key: "suitability", value: s, label: labelOf(SUITABILITY, s) }),
  );

  if (!entries.length) return null;
  const chipIds = entries.map((e) => activeFilterChipId(e.key, e.value));

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Active filters">
      {entries.map((e) => (
        <RemovableChip
          key={`${e.key}-${e.value}`}
          id={activeFilterChipId(e.key, e.value)}
          label={e.label}
          display={e.display}
          removeLabel={`Remove filter: ${e.label}`}
          onRemove={() => {
            pendingFocus.current = focusAfterFilterRemoval(chipIds, activeFilterChipId(e.key, e.value));
            if (e.key === "dietary" || e.key === "suitability") {
              const rest = listParam(params, e.key).filter((v) => v !== e.value);
              set({ [e.key]: rest.join(",") || null });
            } else {
              set({ [e.key]: null });
            }
          }}
        />
      ))}
      <Button
        id={ACTIVE_FILTERS_CLEAR_ID}
        variant="ghost"
        onClick={() => {
          pendingFocus.current = "heading";
          set(CLEAR_ALL, "clear_all");
        }}
      >
        Clear all
      </Button>
    </div>
  );
}
