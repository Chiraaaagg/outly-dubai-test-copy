/*
 * Adapted from "Item Action List" by sean0205 on 21st.dev
 * (https://21st.dev/@sean0205/components/item-action-list, demo id 28284,
 * component id 14671), retrieved 2 Dec 2026 through the connected 21st.dev MCP.
 * Licence: 21st.dev, owner's Pro licence; no separate licence line on the listing.
 * Verbatim copy: docs/21st-dev/vendor/item-action-list-sean0205.tsx.txt.
 * Frontend review 140, Batch 3, package B3-0, owner pick 12 (preview C5).
 *
 * Adaptations: the author's Item parts kept (shadcn `item.tsx`, added as
 * src/components/ui/shadcn/item.tsx with the radix-ui import map); demo rows
 * and their Configure / Enable buttons replaced by the listing's facts from
 * `listingFacts` (at most four, each from a field); the icon disc
 * (`ItemMedia variant="icon"`) dropped for an inline 16px icon; the outline
 * box and padding dropped; the vertical stack became one wrapping list;
 * `role="listitem"` on each row inside `ItemGroup`'s `role="list"`; no
 * description line, so no two-line clamp can cut a fact; 14px text; no pills
 * or badges; the action slot kept for the pickup fact only ("Check my hotel",
 * passed in by the page), with a 44px minimum height on the slot. No
 * `"use client"`: the row renders on the server.
 */
import type { ReactNode } from "react";
import { Clock, CreditCard, MapPin, ShieldCheck, type LucideIcon } from "lucide-react";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/shadcn/item";
import type { ListingFact, ListingFactKey } from "@/lib/catalog/listing-facts";
import { cn } from "@/lib/utils";

const ICONS: Record<ListingFactKey, LucideIcon> = {
  confirmation: CreditCard,
  cancellation: ShieldCheck,
  pickup: MapPin,
  duration: Clock,
};

export function FactsRow({
  facts,
  pickupAction,
  label = "Key facts",
  className,
}: {
  /** From `listingFacts(activity)`; more than four are cut to four. */
  facts: readonly ListingFact[];
  /** Shown beside the pickup fact only (the page's "Check my hotel" disclosure). Must be at least 44px high. */
  pickupAction?: ReactNode;
  /** Accessible name of the list. */
  label?: string;
  className?: string;
}) {
  const shown = facts.slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <ItemGroup aria-label={label} className={cn("mt-4 flex-row flex-wrap gap-x-6 gap-y-2", className)}>
      {shown.map((fact) => {
        const Icon = ICONS[fact.key];
        const action = fact.key === "pickup" ? pickupAction : null;
        return (
          <Item key={fact.key} role="listitem" data-fact={fact.key} className="flex-nowrap gap-2 rounded-none p-0 text-sm text-ink-700">
            <ItemMedia className="self-center">
              <Icon className="h-4 w-4 shrink-0 text-ink-500" aria-hidden="true" />
            </ItemMedia>
            <ItemContent className="flex-none gap-0">
              <ItemTitle className="text-sm font-normal leading-snug text-ink-800">{fact.text}</ItemTitle>
            </ItemContent>
            {action ? <ItemActions className="min-h-11">{action}</ItemActions> : null}
          </Item>
        );
      })}
    </ItemGroup>
  );
}
