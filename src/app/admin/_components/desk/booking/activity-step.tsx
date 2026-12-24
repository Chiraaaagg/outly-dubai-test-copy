"use client";

import { useState } from "react";
import { getOffer, searchOffers } from "@/app/admin/_actions/desk";
import { PriceText } from "@/components/commerce/dirham-sign";
import { Alert } from "@/components/ui/primitives";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import type { DeskOffer, DeskOfferDetail } from "@/server/staffdesk/contracts";
import { fmtAed } from "../format";
import { reach, refusalText } from "../home/reach";
import { AsyncSearch } from "./async-search";

/** One activity with its options: the search answers one row per option. */
export interface ActivityGroup {
  productId: string;
  title: string;
  offers: DeskOffer[];
}

export function groupOffers(offers: readonly DeskOffer[]): ActivityGroup[] {
  const groups = new Map<string, ActivityGroup>();
  for (const o of offers) {
    const group = groups.get(o.productId);
    if (group) group.offers.push(o);
    else groups.set(o.productId, { productId: o.productId, title: o.title, offers: [o] });
  }
  // What can be booked now comes first; the server's order stays otherwise.
  return [...groups.values()].sort((a, b) => Number(canBook(b)) - Number(canBook(a)));
}

const canBook = (g: ActivityGroup) => g.offers.some((o) => o.bookable);

function lowest(g: ActivityGroup): number | null {
  const prices = g.offers.filter((o) => o.bookable && o.fromMinor !== null).map((o) => o.fromMinor as number);
  return prices.length ? Math.min(...prices) : null;
}

/** Search an activity, then choose the option when there is more than one. */
export function ActivityStep({ title, productId, variantId, onChoose }: { title: string; productId: string | null; variantId: string | null; onChoose: (offer: DeskOfferDetail) => void }) {
  const [groups, setGroups] = useState<ActivityGroup[]>([]);
  const [picked, setPicked] = useState<ActivityGroup | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Reopened with Change: the first answer is for the present title, so its other options show at once.
  const group = picked ?? groups.find((g) => g.productId === productId) ?? null;

  const choose = async (offer: DeskOffer) => {
    setOpening(offer.variantId);
    setError(null);
    const result = await reach(() => getOffer({ productId: offer.productId, variantId: offer.variantId }));
    setOpening(null);
    if (result.ok) onChoose(result.data);
    else setError(refusalText(result));
  };

  return (
    <>
      <AsyncSearch
        label="Search activities"
        placeholder="Search activities"
        initial={title}
        load={async (query) => {
          const result = await searchOffers(query);
          return result.ok ? { ok: true, data: groupOffers(result.data) } : result;
        }}
        onFound={setGroups}
        textOf={(g) => g.title}
        keyOf={(g) => g.productId}
        blocked={(g) => !canBook(g)}
        found={(all) => `${all.filter(canBook).length} can be booked now`}
        onPick={(g) => {
          setPicked(g);
          setError(null);
          const [only] = g.offers;
          if (only && g.offers.length === 1) void choose(only);
        }}
      >
        {(g) => {
          const from = lowest(g);
          return (
            <>
              <span className="min-w-0">
                <span className="block font-semibold">{g.title}</span>
                <span className="block text-sm text-ink-600">{canBook(g) ? (g.offers.length === 1 ? g.offers[0]?.option : `${g.offers.length} options`) : (g.offers[0]?.reason ?? "Cannot be booked here.")}</span>
              </span>
              {from !== null ? (
                <span className="shrink-0 text-sm text-ink-700 tnum">
                  from <PriceText text={fmtAed(from)} />
                </span>
              ) : null}
            </>
          );
        }}
      </AsyncSearch>
      {group && group.offers.length > 1 ? (
        <RadioCardGroup
          label="Option"
          className="mt-4"
          value={opening ?? variantId ?? ""}
          onValueChange={(id) => {
            const offer = group.offers.find((o) => o.variantId === id);
            if (offer) void choose(offer);
          }}
        >
          {group.offers.map((o) => (
            <RadioCard
              key={o.variantId}
              value={o.variantId}
              label={o.option}
              description={o.bookable ? undefined : (o.reason ?? "Cannot be booked here.")}
              disabled={!o.bookable || opening !== null}
              price={o.fromMinor !== null ? <PriceText text={fmtAed(o.fromMinor)} /> : undefined}
              unit={o.fromMinor !== null ? "lowest price" : undefined}
            />
          ))}
        </RadioCardGroup>
      ) : null}
      {opening ? (
        <p role="status" className="mt-3 text-sm text-ink-600">
          Opening the activity
        </p>
      ) : null}
      {error ? (
        <Alert tone="warning" role="alert" title={error} className="mt-3" />
      ) : null}
    </>
  );
}
