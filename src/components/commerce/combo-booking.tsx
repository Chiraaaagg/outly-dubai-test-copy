"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Check, Lock } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { Button } from "@/components/ui/button";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { DatePickerSheet, DateStrip, GuestSelector } from "./pickers";
import { CARD_METHODS, PaymentMethods } from "./trust";
import { WhatsAppLine } from "./whatsapp";
// Every on-screen amount is <Amount>: all three currencies in the HTML, CSS shows one,
// so no total changes after load (FR-24). priceIn stays only for text that leaves the page.
import { Amount } from "./price";
import { bookingDateLabel, bookingGuestsLabel, useBookingSelection, useDubaiToday, usePublishBooking, useWidgetInView } from "./booking-state";
import { SHEET_FOOTER_CLASS, useSheetFooterGuard } from "./sheet-footer";
import type { WidgetPlacement } from "./booking-widget";
import { track } from "@/lib/analytics";
import { ctaFor } from "@/lib/cta";
import { PRICE_NOTE } from "@/lib/claims";
import type { ComboResolution } from "@/lib/catalog/combo-savings";
import { extraUnitLabel, isFreeExtra } from "@/lib/catalog/price-labels";
import { ConfirmFirstNote, ResponsePromise } from "./inquiry-ui";
import type { Combo, PaxCount } from "@/lib/types";
import { EMPTY_PAX, cn, formatDateKey, paxBillable, priceIn, scaleMoney } from "@/lib/utils";

/** Same card class as the product widget (`booking-widget.tsx`); kept here so this file loads alone. The sheet footer is shared (`sheet-footer.ts`). */
const CARD_CLASS = "rounded-[var(--radius-tile)] border border-ink-200 bg-paper p-5 shadow-[var(--shadow-lift)]";

function samePax(a: PaxCount, b: PaxCount): boolean {
  return a.adult === b.adult && a.child === b.child && a.infant === b.infant && a.senior === b.senior;
}

/**
 * Combo booking panel.
 *
 * Simpler than the ADP widget by design: a package has one price, one start
 * date and no per-activity variants — the individual timed slots are sequenced
 * by us after purchase.
 *
 * `resolution` comes from `comboSavings` (owner change 3, FR-2): "bought
 * separately" and "You save" appear only when the saving is computed from
 * today's part prices. The stored comparison figure on the combo is never
 * shown. Display only: the total and the cart line are unchanged.
 *
 * Frontend review 140, package B3-3 (preview P06): the date, guests and
 * upgrades live in the page's booking state (`booking-state.tsx`; upgrades
 * are its `addOnIds`), shared with the mobile entry and the sticky bar. The
 * first date is the Dubai date (`useDubaiToday`: the page's build date until
 * hydration, then the live one), not the visitor's clock.
 * Order: date, guests, upgrades (own price and unit, no "+"), total, primary
 * action, one line of what happens next. Must sit inside `BookingHost`
 * (`booking-widget-host.tsx`); `ComboBookingHost` places it in the column or
 * the booking sheet.
 */
export function ComboBooking({
  combo,
  resolution,
  placement = "column",
}: {
  combo: Combo;
  resolution: ComboResolution;
  /** Set by `BookingSheetSlot`; default the page column. */
  placement?: WidgetPlacement;
}) {
  const router = useRouter();
  const { currency, addToCart, toast } = useApp();
  const [selection, update] = useBookingSelection();
  const { date, pax, addOnIds: upgradeIds } = selection;
  const [dateOpen, setDateOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const publish = usePublishBooking();
  const { ref: actionInViewRef } = useWidgetInView();
  const dateLabelId = useId();
  const inSheet = placement === "sheet";
  const today = useDubaiToday();
  const footerRef = useSheetFooterGuard(inSheet);
  const inquiryMode = combo.fulfilmentMode !== "instant";
  const cta = ctaFor(combo.fulfilmentMode);

  const billable = paxBillable(pax);
  const base = scaleMoney(combo.bundlePrice, billable);
  const upgrades = combo.upgrades.filter((u) => upgradeIds.includes(u.id));
  const upgradeTotal = upgrades.reduce(
    (sum, u) => ({
      inr: sum.inr + (u.perPerson ? u.price.inr * billable : u.price.inr),
      aed: sum.aed + (u.perPerson ? u.price.aed * billable : u.price.aed),
    }),
    { inr: 0, aed: 0 },
  );
  const total = { inr: base.inr + upgradeTotal.inr, aed: base.aed + upgradeTotal.aed };
  const computedSaving =
    resolution.state === "saving"
      ? { separate: scaleMoney(resolution.separate, billable), saving: scaleMoney(resolution.saving, billable) }
      : null;
  const primaryLabel = inquiryMode ? "Request availability & price" : "Book this package";

  // Display values for the sticky bar and the mobile entry (contract 1.3); the total is this panel's own.
  const snapshot = {
    chosen: touched || date !== today || !samePax(pax, EMPTY_PAX),
    dateLabel: bookingDateLabel(date),
    guestsLabel: bookingGuestsLabel(pax),
    total,
    cta: { label: primaryLabel, disabled: submitting },
    bookable: true,
  };
  useEffect(() => {
    publish(snapshot);
  });

  const setDate = (next: string) => {
    update({ date: next });
    setTouched(true);
  };

  const book = () => {
    setSubmitting(true);
    addToCart({
      id: `combo-${combo.slug}-${date}`,
      kind: "combo",
      slug: combo.slug,
      title: combo.name,
      image: combo.heroImage,
      date,
      time: "We'll sequence your slots",
      pax,
      addOnIds: upgradeIds,
      unit: combo.bundlePrice,
      total,
      confirmation: combo.confirmation,
      fulfilmentMode: combo.fulfilmentMode,
      // From the combo record (PRD-21), never a hard-coded figure.
      freeCancellationHours: combo.freeCancellationHours,
      durationMinutes: 0,
    });
    track(inquiryMode ? "inquiry_item_added" : "checkout_started", {
      combo_slug: combo.slug,
      tier: combo.tier,
      value: total.inr,
      currency: "INR",
      rail: inquiryMode ? "assisted" : "self_serve",
      fulfilment_mode: combo.fulfilmentMode,
    });
    toast({
      tone: "success",
      title: inquiryMode ? "Package added to your inquiry" : "Package added to your trip",
      body: `${combo.name} · from ${formatDateKey(date)}`,
      action: { label: "View trip", href: "/cart" },
    });
    router.push(cta.route);
  };

  return (
    <div className={cn("space-y-5", !inSheet && CARD_CLASS)}>
      {/* ---- 1. Date: the strip starts at the Dubai date ---- */}
      <div data-booking-step="date">
        <p id={dateLabelId} className="mb-2 text-sm font-bold text-ink-900">
          First activity date
        </p>
        <DateStrip value={date} onChange={setDate} labelledBy={dateLabelId} onMore={() => setDateOpen(true)} moreExpanded={dateOpen} />
        <p className="mt-2 text-xs text-ink-500">{combo.validity}</p>
      </div>

      {/* ---- 2. Guests ---- */}
      <div data-booking-step="guests">
        <p className="mb-1 text-sm font-bold text-ink-900">Guests</p>
        <GuestSelector
          value={pax}
          onChange={(next) => {
            update({ pax: next });
            setTouched(true);
          }}
        />
      </div>

      {/* ---- 3. Upgrades: own price and unit, never "+"; more than two fold behind "Add extras (n)" ---- */}
      {combo.upgrades.length > 0 && (
        <ChoiceCardGroup legend="Upgrades" count={combo.upgrades.length} selectedCount={upgradeIds.length}>
          {combo.upgrades.map((u) => (
            <ChoiceCard
              key={u.id}
              label={u.name}
              description={u.description || undefined}
              free={isFreeExtra(u)}
              price={<Amount money={u.price} />}
              unit={extraUnitLabel(u)}
              checked={upgradeIds.includes(u.id)}
              onCheckedChange={(on) => {
                update({ addOnIds: on ? (upgradeIds.includes(u.id) ? upgradeIds : [...upgradeIds, u.id]) : upgradeIds.filter((x) => x !== u.id) });
                setTouched(true);
              }}
            />
          ))}
        </ChoiceCardGroup>
      )}

      {/* In the booking sheet only the total and the primary action form the footer (`sheet-footer.ts`). */}
      <div ref={footerRef} className={cn("space-y-3", inSheet && SHEET_FOOTER_CLASS)}>
        {/* ---- 4. Total ---- */}
        <div data-booking-step="total">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-bold text-ink-900">
              {inquiryMode ? "Indicative package total" : "Package total"} for {billable}{" "}
              {billable === 1 ? "guest" : "guests"}
            </p>
            <p className="font-display text-2xl font-bold tnum text-ink-900" aria-live="polite">
              <Amount money={total} />
            </p>
          </div>
          {computedSaving && (
            <p className="mt-1 flex flex-wrap items-baseline gap-2 text-sm">
              <span className="text-ink-500 tnum">
                <Amount money={computedSaving.separate} /> bought separately today
              </span>
              <span className="rounded-full bg-sunset-50 px-2 py-0.5 text-xs font-bold text-sunset-600">
                You save <Amount money={computedSaving.saving} />
              </span>
            </p>
          )}
          {inquiryMode ? (
            // No payment marks before the price is confirmed (FR-14).
            <p className="mt-1 text-xs text-ink-600">{PRICE_NOTE.inquiry}</p>
          ) : (
            <p className="mt-1 text-xs font-semibold text-[var(--color-success)]">{PRICE_NOTE.instant}</p>
          )}
        </div>

        {/* ---- 5. One primary action ---- */}
        <div ref={actionInViewRef} data-booking-step="action">
          <Button block size="lg" loading={submitting} onClick={book}>
            {primaryLabel}
          </Button>
        </div>
      </div>

      {/* ---- 6. One line of what happens next, below the sheet's footer. No price-hold claim (CO-18): the price is fixed only by the quote at review. ---- */}
      <div data-booking-step="next" className="text-xs text-ink-600">
        {inquiryMode ? (
          <ResponsePromise />
        ) : (
          <div className="space-y-1.5">
            <p className="flex items-start gap-1.5">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-lagoon-500" aria-hidden="true" />
              You pay by card on Stripe&apos;s page. Nothing is charged before you confirm.
            </p>
            <PaymentMethods methods={CARD_METHODS} />
          </div>
        )}
      </div>

      <WhatsAppLine
        className="text-sm"
        lead="Questions first?"
        linkLabel="Ask us on WhatsApp"
        context={{
          intent: "combo",
          comboName: combo.name,
          activityUrl: `https://outlyy.com/combos/${combo.slug}`,
          date: formatDateKey(date),
          pax,
          priceLabel: priceIn(total, currency),
          placement: "combo_widget",
        }}
      />

      <div className="space-y-2 text-xs text-ink-600">
        {inquiryMode ? <ConfirmFirstNote /> : null}
        <p className="flex gap-1.5">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
          {combo.cancellationPolicy}
        </p>
      </div>

      <DatePickerSheet open={dateOpen} onClose={() => setDateOpen(false)} value={date} onChange={setDate} title="First activity date" />
    </div>
  );
}
