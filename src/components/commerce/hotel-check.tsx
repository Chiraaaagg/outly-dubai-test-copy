"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { fetchPickupHotels, type PickupHotelList } from "@/lib/api/pickup-hotels";
import type { Activity } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useBookingSelection } from "./booking-state";

/**
 * "Check my hotel" on the product page (frontend review 140, preview P11,
 * build plan 11 package B3-4). A disclosure in the pickup section: the
 * existing hotel `Combobox` over the existing read-only list
 * (`GET /api/catalog/pickup-hotels`, through `fetchPickupHotels`, which
 * caches per page load) for the option chosen in the booking panel.
 *
 * Read-only: the hotel picked here is not stored, not sent and not put in
 * the cart. The hotel is chosen at checkout, where the quote checks it
 * again. The list is asked for only once the disclosure opens. The facts
 * row links here (`#check-hotel`); following or clicking that link opens it.
 *
 * Batch 3 review S4: nothing is said about cover until the list has loaded
 * and the visitor picked a real entry from it. A search that matches nothing
 * reads "can't find that hotel", never "not covered" (a typo is not an
 * answer). On an instant listing the "chosen at checkout" sentence comes
 * with the result, not before the list is read.
 *
 * Must sit inside `BookingHost` (it reads the chosen option).
 */

export const HOTEL_CHECK_ID = "check-hotel";

/** The option whose pickup list is checked: the one chosen in the booking panel, else the only one. Null when neither applies. */
export function hotelCheckVariantId(variants: readonly Pick<Activity["variants"][number], "id">[], selected?: string): string | null {
  if (selected && variants.some((v) => v.id === selected)) return selected;
  return variants.length === 1 ? (variants[0]?.id ?? null) : null;
}

/** The result line for a hotel picked from the list. */
export function coveredText(hotelName: string): string {
  return `Covered. The operator collects from ${hotelName}.`;
}

/** A search with no match on the loaded list: not an answer about cover. */
export const NOT_FOUND_TEXT = "We can't find that hotel on the operator's list. Message us and we'll check with the operator.";
/** On an instant listing, after a hotel from the list was picked. */
export const CHECKOUT_HOTEL_TEXT = "You choose your hotel at checkout. We show whether it is covered before you pay.";
export const LIST_UNAVAILABLE_TEXT = "We can't load the pickup hotels right now.";
export const NOT_OFFERED_TEXT = "Pickup for this option can't be booked online. We confirm the pickup with you before you pay.";

export function HotelCheck({
  productId,
  variants,
  instant = false,
  className,
}: {
  productId: string;
  variants: Activity["variants"];
  /** An instant listing: the hotel is chosen again at checkout, where the quote checks it. */
  instant?: boolean;
  className?: string;
}) {
  const [selection] = useBookingSelection();
  const variantId = hotelCheckVariantId(variants, selection.variantId);
  const variantName = variants.length > 1 ? variants.find((v) => v.id === variantId)?.name : undefined;
  const key = variantId ? `${productId}:${variantId}` : null;

  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; list: PickupHotelList } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [hotelId, setHotelId] = useState<string | null>(null);
  const uid = useId();
  const panelId = `${uid}-panel`;

  // Following the facts row's link (#check-hotel) opens the disclosure: on load, on hashchange, and on a click on the
  // link itself (a second click after closing does not change the hash).
  useEffect(() => {
    const fromHash = () => {
      if (window.location.hash === `#${HOTEL_CHECK_ID}`) setOpen(true);
    };
    const fromLink = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(`a[href="#${HOTEL_CHECK_ID}"]`)) setOpen(true);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    document.addEventListener("click", fromLink);
    return () => {
      window.removeEventListener("hashchange", fromHash);
      document.removeEventListener("click", fromLink);
    };
  }, []);

  // The list is read only once the visitor opens the check, and again when the option changes or on "Try again".
  useEffect(() => {
    if (!open || !key || !variantId) return;
    let live = true;
    void fetchPickupHotels(productId, variantId).then((list) => {
      if (live) setLoaded({ key, list });
    });
    return () => {
      live = false;
    };
  }, [open, key, productId, variantId, attempt]);

  const list = loaded && loaded.key === key ? loaded.list : null;
  const hotels = list?.status === "ready" ? list.hotels : [];
  const options: ComboboxOption[] = hotels.map((h) => ({ value: h.id, label: h.name, detail: h.area }));
  const chosen = hotelId ? hotels.find((h) => h.id === hotelId) : undefined;

  return (
    <div id={HOTEL_CHECK_ID} className={cn("mt-4", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] text-sm font-bold text-sun-700 underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800"
      >
        Check my hotel
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 motion-safe:transition-transform", open && "rotate-180")} />
      </button>

      <div id={panelId} hidden={!open} className="mt-3 space-y-3">
        {open && !variantId ? (
          <p className="text-sm text-ink-700">{NOT_OFFERED_TEXT}</p>
        ) : open && list?.status === "not_offered" ? (
          <p className="text-sm text-ink-700">{NOT_OFFERED_TEXT}</p>
        ) : open && list?.status === "unavailable" ? (
          <div className="space-y-2">
            <p className="text-sm text-ink-700">{LIST_UNAVAILABLE_TEXT}</p>
            <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCw aria-hidden="true" className="h-4 w-4" /> Try again
            </Button>
          </div>
        ) : open && list?.status === "ready" && hotels.length === 0 ? (
          <p className="text-sm text-ink-700">{LIST_UNAVAILABLE_TEXT}</p>
        ) : open ? (
          <Combobox
            id={`${uid}-hotel`}
            label="Your hotel"
            hint={variantName ? `Pickup list for ${variantName}. Search by hotel name or area.` : "Search by hotel name or area."}
            options={options}
            value={chosen?.id ?? null}
            onChange={setHotelId}
            placeholder={list ? "Choose your hotel" : "Loading pickup hotels…"}
            disabled={!options.length}
            searchLabel="Search hotels"
            searchPlaceholder="Hotel name or area"
            noun={{ one: "hotel", many: "hotels" }}
            emptyAction={() => <p className="text-sm text-ink-700">{NOT_FOUND_TEXT}</p>}
          />
        ) : null}
        {/* Always mounted while open, so the result is announced when a hotel is picked. Only a real entry from the loaded list. */}
        <div role="status" className="space-y-1 text-sm">
          {open && chosen ? (
            <>
              <p className="font-semibold text-ink-900">{coveredText(chosen.name)}</p>
              {instant ? <p className="leading-relaxed text-ink-700">{CHECKOUT_HOTEL_TEXT}</p> : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
