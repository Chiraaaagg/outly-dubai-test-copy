"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Send, Sparkles } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { ActivityCard } from "@/components/commerce/activity-card";
import { CartRow, cartModeSentence } from "@/components/commerce/cart-row";
import { WhatsAppButton, WhatsAppCard } from "@/components/commerce/whatsapp";
import { EmptyCartOrPaidBooking } from "@/components/commerce/paid-booking-notice";
import { PriceText } from "@/components/commerce/dirham-sign";
import { ResponsePromise } from "@/components/commerce/inquiry-ui";
import { cartGoesToInquiry } from "@/lib/pricing";
import { fetchFulfilmentModes } from "@/lib/api";
import { Alert, Card, EmptyState, SectionHeading } from "@/components/ui/primitives";
import { Button, ButtonLink } from "@/components/ui/button";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { useCatalog } from "@/lib/catalog/client";
import type { CartItem } from "@/lib/types";
import { CART_HEADING_ID, focusAfterRemoval, removeButtonId } from "@/lib/cart-focus";
import { clashSentence, findClashes, shortDay } from "@/lib/cart-clash";
import { cn, formatDateKey, paxLabel, priceIn } from "@/lib/utils";

/**
 * INQUIRY CART / TRIP BUILDER (PRD §5.5 → pivot plan §2.1 Cart row). The
 * client part of /cart; the page heading is in the server shell (page.tsx).
 *
 * Not a standard e-commerce cart. Persona A is buying an itinerary, not a
 * ticket — so this is a chronological trip timeline with time-conflict
 * detection (AC-CART-01, `lib/cart-clash.ts`) and at least one relevant
 * upsell (AC-CART-02).
 *
 * Inquiry Mode changes three things and keeps the rest:
 *  - the summary says so once (`cartModeSentence`). No price-hold timer in
 *    either mode: nothing holds a price until the checkout's server quote
 *    (10 minutes, from the review step), so a timer here would not be true
 *    (CO-18);
 *  - the CTA is "Send inquiry" → /inquiry, or "Continue to checkout" when
 *    every item is instant-mode and within the per-order item cap, the same
 *    rule /checkout applies (`cartGoesToInquiry`).
 *    Whether it can be paid is then the server's call (release switch,
 *    readiness, quote; doc 22 §32.34, CO-03);
 *  - the whole trip can be handed to WhatsApp in one tap.
 * Cart shape is unchanged, so it feeds either path.
 *
 * The mode stored with each cart item is a hint, never the decision (PRD-1):
 * on load the cart refreshes every item from the public modes endpoint and
 * tells the visitor when one changed or is no longer sold (PRD-26). A line no
 * longer sold is muted, left out of the displayed estimate, and the next step
 * waits until it is removed (frontend review 140, B4-2). The cart itself and
 * what the next step reads from it are unchanged. The server quote re-checks
 * everything again before any payment.
 */
export function CartClient() {
  const {
    cart,
    removeFromCart,
    restoreCartItem,
    offerUndo,
    updateCartItem,
    cartTotalINR,
    cartTotalAED,
    currency,
    hydrated,
    restored,
  } = useApp();
  const { activities } = useCatalog();
  // The checkout's own rule (mixed carts and over-cap carts go to inquiry); no build-type gate (CO-03, doc 22 §32.34).
  const inquiry = cartGoesToInquiry(cart);
  const nextHref = inquiry ? "/inquiry" : "/checkout";
  const nextLabel = inquiry ? "Send inquiry" : "Continue to checkout";

  // `retired` holds cart line ids whose listing the modes endpoint no longer lists.
  const [modeNotice, setModeNotice] = useState<{ changed: string[]; retired: string[] } | null>(null);
  useEffect(() => {
    if (!hydrated || cart.length === 0) return;
    let alive = true;
    fetchFulfilmentModes()
      .then((modes) => {
        if (!alive) return;
        const changed: string[] = [];
        const retired: string[] = [];
        for (const item of cart) {
          const mode = modes[item.slug];
          if (!mode) retired.push(item.id);
          else if (mode !== item.fulfilmentMode) {
            changed.push(item.title);
            updateCartItem(item.id, { fulfilmentMode: mode });
          }
        }
        setModeNotice(changed.length || retired.length ? { changed, retired } : null);
      })
      // Offline or rate-limited: keep the stored hints; the server re-checks before anything is charged.
      .catch(() => {});
    return () => {
      alive = false;
    };
    // Re-run when items are added or removed, not when a refresh above patches one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, cart.length]);

  const unavailableIds = useMemo(() => new Set(modeNotice?.retired ?? []), [modeNotice]);
  const available = useMemo(() => cart.filter((i) => !unavailableIds.has(i.id)), [cart, unavailableIds]);
  const unavailableCount = cart.length - available.length;
  const blocked = unavailableCount > 0;
  const blockedReason =
    unavailableCount === 1 ? "Remove the unavailable item to continue." : "Remove the unavailable items to continue.";
  // Review J S2: what the status line announces when the modes check retires a line (it arrives after load).
  const unavailableTitles = cart.filter((i) => unavailableIds.has(i.id)).map((i) => i.title);
  const blockedAnnouncement = blocked
    ? `${unavailableTitles.join(", ")} ${unavailableTitles.length === 1 ? "is" : "are"} no longer available.`
    : "";
  // Display only. Both figures are authored per currency; AED is never derived from INR (PRD-8).
  // An unavailable line is left out of the estimate shown; the cart and its stored totals are untouched.
  const totalMoney = blocked
    ? {
        inr: available.reduce((s, i) => s + i.total.inr, 0),
        aed: available.reduce((s, i) => s + i.total.aed, 0),
      }
    : { inr: cartTotalINR, aed: cartTotalAED };

  const byDate = useMemo(() => {
    const map = new Map<string, CartItem[]>();
    [...cart]
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
      .forEach((item) => {
        map.set(item.date, [...(map.get(item.date) ?? []), item]);
      });
    return [...map.entries()];
  }, [cart]);

  // AC-CART-01 — lines on one day that start close together or overlap, by their real times.
  // Keyed by the pair's line ids (review J N8): two identical lines can make the same sentence twice.
  const clashes = useMemo(() => findClashes(available).map((c) => ({ key: `${c.first.id}:${c.second.id}`, text: clashSentence(c) })), [available]);

  // AC-CART-02 — a relevant upsell whenever there is something in the cart.
  const suggestions = useMemo(() => {
    if (!cart.length) return [];
    const activityBySlug = (slug: string) => activities.find((a) => a.slug === slug);
    const inCart = new Set(cart.map((i) => i.slug));
    const related = cart
      .flatMap((i) => activityBySlug(i.slug)?.relatedSlugs ?? [])
      .filter((s) => !inCart.has(s));
    const unique = [...new Set(related)];
    return unique
      .map(activityBySlug)
      .filter((a): a is NonNullable<typeof a> => Boolean(a))
      .slice(0, 3);
  }, [cart, activities]);

  const fallbackSuggestions = activities.filter((a) => a.tier === "B").slice(0, 3);

  // After a removal the clicked button is gone: focus moves to the next line's Remove button
  // in the order shown, else the previous line's, else the heading (never <body>).
  // `undefined`: nothing pending; `null`: the heading.
  const focusAfterRemove = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const target = focusAfterRemove.current;
    if (target === undefined) return;
    focusAfterRemove.current = undefined;
    document.getElementById(target === null ? CART_HEADING_ID : removeButtonId(target))?.focus();
  }, [cart]);

  // Remove a line and offer Undo (pick 8). The line and its place in the cart are captured
  // first, so Undo puts it back where it was; restoring sends no add_to_cart event.
  const removeLine = (item: CartItem) => {
    const index = cart.findIndex((i) => i.id === item.id);
    const shown = byDate.flatMap(([, items]) => items.map((i) => i.id));
    focusAfterRemove.current = focusAfterRemoval(shown, item.id);
    removeFromCart(item.id);
    offerUndo({
      message: `Removed ${item.title}`,
      // The pill (or the page, after Control+Z) loses focus to nothing: put it on the restored line's
      // Remove button once the cart has re-rendered (the effect above), never <body>.
      onUndo: () => {
        focusAfterRemove.current = item.id;
        restoreCartItem(item, index);
      },
    });
  };

  if (!hydrated) {
    return <div className="skeleton mt-6 h-64 w-full rounded-[var(--radius-card)]" />;
  }

  if (cart.length === 0) {
    return (
      // The same paid-booking notice as the empty /checkout (src/lib/paid-booking.ts); otherwise the usual state.
      <EmptyCartOrPaidBooking
        key={restored}
        headingAs="h2"
        fallbackMessage="Your trip is empty"
        skeleton={<div className="skeleton h-64 w-full rounded-[var(--radius-card)]" />}
        fallback={
          <EmptyState
            headingAs="h2"
            illustration="cart"
            icon={<Sparkles className="h-6 w-6" />}
            title="Your trip is empty"
            body="Add an experience to build your trip. Your choices will appear here by date."
            action={<ButtonLink href="/search">Browse experiences</ButtonLink>}
            secondary={
              <ButtonLink href="/collections/first-time-dubai" variant="outline">
                See the first-timer plan
              </ButtonLink>
            }
          />
        }
      />
    );
  }

  const activityCount = `${available.length} ${available.length === 1 ? "activity" : "activities"}`;

  /**
   * The next step. While a line is unavailable it stays in the tab order with
   * `aria-disabled` and the reason as its description, and goes nowhere.
   */
  const nextStep = (where: "summary" | "bar") =>
    blocked ? (
      <Button
        type="button"
        size={where === "summary" ? "lg" : "md"}
        block={where === "summary"}
        aria-disabled="true"
        aria-describedby={`cart-blocked-${where}`}
        onClick={(e) => e.preventDefault()}
        className={cn("cursor-not-allowed opacity-55", where === "summary" && "mt-2")}
      >
        {nextLabel}
      </Button>
    ) : (
      <ButtonLink
        href={nextHref}
        size={where === "summary" ? "lg" : "md"}
        block={where === "summary"}
        className={where === "summary" ? "mt-4" : undefined}
      >
        {inquiry && where === "summary" && <Send className="h-[1.15rem] w-[1.15rem]" aria-hidden="true" />}
        {nextLabel}
      </ButtonLink>
    );

  return (
    <>
      <div className="mt-6 grid grid-safe gap-8 lg:grid-cols-[1.5fr_1fr] lg:items-start">
        <div className="min-w-0">
          {modeNotice && modeNotice.changed.length > 0 && (
            <Alert tone="warning" title="Some items in your trip have changed" className="mb-5" icon={<AlertTriangle className="h-4.5 w-4.5" />}>
              <p>
                {modeNotice.changed.join(", ")} {modeNotice.changed.length === 1 ? "is" : "are"} now confirmed by our team before you pay, so your trip goes as one quick check.
              </p>
            </Alert>
          )}

          {clashes.length > 0 && (
            <Alert
              tone="warning"
              title={clashes.length === 1 ? "Two activities are close together" : "Some activities are close together"}
              className="mb-5"
              icon={<AlertTriangle className="h-4.5 w-4.5" />}
            >
              <ul className={cn(clashes.length > 1 && "list-disc space-y-1 pl-4")}>
                {clashes.map((c) => (
                  <li key={c.key}>{c.text}</li>
                ))}
              </ul>
              <p className="mt-2">
                Move one to another day, or{" "}
                <Link href="/support" className="-mx-1 px-1 -my-1.5 py-1.5 font-bold underline">
                  ask us to rearrange it
                </Link>
                .
              </p>
            </Alert>
          )}

          {byDate.map(([date, items]) => (
            <section key={date} className="mb-8" aria-labelledby={`day-${date}`}>
              <h2 id={`day-${date}`} className="mb-3 text-lg">
                {shortDay(date)} · {items.length} {items.length === 1 ? "activity" : "activities"}
              </h2>
              <ol className="space-y-3">
                {items.map((item) => (
                  <li key={item.id}>
                    <CartRow
                      item={item}
                      currency={currency}
                      unavailable={unavailableIds.has(item.id)}
                      onRemove={() => removeLine(item)}
                    />
                  </li>
                ))}
              </ol>
            </section>
          ))}

          <section aria-labelledby="add-more">
            <SectionHeading id="add-more" title="More to do in Dubai" />
            <div className="grid gap-4 sm:grid-cols-3">
              {(suggestions.length ? suggestions : fallbackSuggestions).map((a, i) => (
                <ActivityCard
                  key={a.slug}
                  activity={a}
                  layout="compact"
                  position={i + 1}
                  source="cart_upsell"
                />
              ))}
            </div>
          </section>
        </div>

        <aside className="lg:sticky lg:top-(--header-offset)">
          <Card className="p-5">
            <h2 className="text-lg">Trip summary</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-700" data-testid="cart-mode">
              {cartModeSentence(cart, inquiry)}
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {cart.map((item) => {
                const gone = unavailableIds.has(item.id);
                return (
                  <li key={item.id} className="flex justify-between gap-3">
                    <span className="min-w-0 text-ink-600">
                      <span className="line-clamp-1">{item.title}</span>
                      <span className="block text-xs text-ink-500">{paxLabel(item.pax)}</span>
                    </span>
                    {gone ? (
                      <span className="shrink-0 text-xs font-semibold text-ink-700">No longer available</span>
                    ) : (
                      <span className="shrink-0 font-semibold tnum">
                        <PriceText text={priceIn(item.total, currency)} />
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="mt-3 flex justify-between border-t border-ink-200 pt-3">
              <span className="font-bold">Estimated total</span>
              <span className="font-display text-xl font-bold tnum"><PriceText text={priceIn(totalMoney, currency)} /></span>
            </div>

            {/* Review J S2: one always-mounted live region, so an item that becomes unavailable after the
                async modes check is announced with the reason. Empty (and no space) when nothing blocks. */}
            <p
              id="cart-blocked-summary"
              role="status"
              className={cn("text-sm font-semibold text-ink-900", blocked && "mt-4 flex items-start gap-1.5")}
            >
              {blocked && (
                <>
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-danger)]" aria-hidden="true" />
                  <span>
                    <span className="sr-only">{blockedAnnouncement} </span>
                    {blockedReason}
                  </span>
                </>
              )}
            </p>
            {nextStep("summary")}
            {inquiry && (
              <>
                <WhatsAppButton
                  block
                  size="lg"
                  className="mt-2"
                  label="Price this trip on WhatsApp"
                  context={{
                    intent: "inquiry",
                    items: available.map((c) => `${c.title} · ${formatDateKey(c.date)} · ${paxLabel(c.pax)}`),
                    priceLabel: priceIn(totalMoney, currency),
                    placement: "cart",
                  }}
                />
                <ResponsePromise className="mt-3 justify-center" />
              </>
            )}
            <Button
              variant="ghost"
              block
              size="sm"
              className="mt-1.5 min-h-11"
              onClick={() => window.history.back()}
            >
              Keep browsing
            </Button>
          </Card>

          {!inquiry && (
            <WhatsAppCard
              className="mt-4"
              context={{
                intent: "group",
                question: `My trip: ${available.map((c) => c.title).join(" / ")}`,
                placement: "cart",
              }}
              title="Want us to check this plan?"
              body="Ask us to check how the dates and pickups fit together."
            />
          )}
        </aside>
      </div>

      {/* Phone action bar (foundation F-1): the estimate and one button. It publishes its
          height, so the page padding and scroll-padding keep the last row and any focused
          field clear of it. Hidden from lg, where the summary card is beside the trip. */}
      <StickyActionBar
        label="Trip total and next step"
        className="lg:hidden"
        summary={
          blocked ? (
            <p id="cart-blocked-bar" className="text-sm font-semibold leading-snug text-ink-900">
              {blockedReason}
            </p>
          ) : (
            <>
              <p className="text-xs font-semibold text-ink-600">{activityCount} · Estimated total</p>
              <p className="font-display text-lg font-bold leading-tight tnum text-ink-900">
                <PriceText text={priceIn(totalMoney, currency)} />
              </p>
            </>
          )
        }
        action={nextStep("bar")}
      />
    </>
  );
}
