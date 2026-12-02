"use client";

import { HeroSearch } from "@/components/commerce/search-box";
import { ChipLink } from "@/components/ui/chip";
import { Scene } from "@/components/ui/scene";
import { track } from "@/lib/analytics";
import { cn } from "@/lib/utils";

/**
 * Home hero (owner pick 22, "keep as built": the preview design; build plan
 * 11, B5-0; preview spec P01 section 1; owner decisions 2026-12-02).
 *
 * Flat shell ground. One headline, one sentence (instant-first, owner change
 * 1), one working search, text chips that wrap, one editorial photo. No
 * floating cards, no trust bar, no badge, no emoji, and nothing animates at
 * first paint.
 *
 * Layout: at 1280 the headline spans the top and the photo sits right of the
 * text; at 375 the photo comes first (16:9), then headline, sentence, search.
 */

export interface HeroChip {
  label: string;
  href: string;
}

/** Preview P01 chips, in order. Each one sets a filter the results page reads. */
export const HERO_CHIPS: readonly HeroChip[] = [
  { label: "Desert safaris", href: "/categories/desert-safari" },
  { label: "Attractions", href: "/categories/dubai-attractions" },
  { label: "Cruises", href: "/categories/cruises-yachts" },
  { label: "With hotel pickup", href: "/search?pickup=1" },
  { label: "Vegetarian and Jain meals", href: "/search?dietary=jain" },
];

export const HERO_TITLE = "Things to do in Dubai, priced before you pay.";
export const HERO_LEAD =
  "Tickets, tours and desert safaris. Most book instantly online; for the rest, we confirm the price with the operator before you pay.";

export function HomeHero({
  photo,
  chips = HERO_CHIPS,
  className,
}: {
  /** One editorial photo. The page must not use the same photo again (`photoKeyFor`). */
  photo: { src: string; alt: string };
  chips?: readonly HeroChip[];
  className?: string;
}) {
  return (
    <section aria-labelledby="home-hero-title" className={cn("bg-shell pb-10 pt-4 sm:pt-8 lg:pb-14 lg:pt-12", className)}>
      <div className="container-page grid grid-safe gap-4 [grid-template-areas:'photo'_'title'_'text'] lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-x-12 lg:gap-y-6 lg:[grid-template-areas:'title_title'_'text_photo']">
        <h1
          id="home-hero-title"
          className="text-[1.875rem] leading-[1.08] tracking-[-0.025em] [grid-area:title] sm:text-[2.5rem] lg:text-[2.875rem] lg:leading-[1.05]"
        >
          {HERO_TITLE}
        </h1>

        <div className="[grid-area:text]">
          <p className="mb-4 max-w-[50ch] text-[0.96875rem] leading-relaxed text-ink-700 sm:mb-5 sm:text-[1.0625rem]">
            {HERO_LEAD}
          </p>
          <HeroSearch />
          {chips.length > 0 && (
            <ul aria-label="Popular searches" className="mt-4 flex flex-wrap gap-2">
              {chips.map((chip) => (
                <li key={chip.href}>
                  <ChipLink
                    href={chip.href}
                    onClick={() => track("filter_applied", { filters: chip.label, page_type: "homepage_hero" })}
                  >
                    {chip.label}
                  </ChipLink>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="aspect-[16/9] overflow-hidden rounded-[var(--radius-tile)] bg-ink-100 [grid-area:photo]">
          <Scene src={photo.src} alt={photo.alt} surface="editorial" priority />
        </div>
      </div>
    </section>
  );
}
