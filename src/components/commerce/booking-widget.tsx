"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, Lock } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { Button } from "@/components/ui/button";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { DatePickerSheet, DateStrip, GuestSelector, TimeSlots, visitDateLabel } from "./pickers";
import { revealTime, TimeSlotPicker } from "./time-slot-picker";
import { CARD_METHODS, PaymentMethods } from "./trust";
import { WhatsAppButton, WhatsAppLine } from "./whatsapp";
// Every on-screen amount is <Amount>: all three currencies in the HTML, CSS shows one,
// so no total changes after load (FR-24). priceIn stays only for text that leaves the page.
import { Amount } from "./price";
import { ConfirmFirstNote, ResponsePromise } from "./inquiry-ui";
import {
  bookingDateLabel,
  bookingGuestsLabel,
  useBookingSelection,
  useBookingSheet,
  useDubaiToday,
  usePublishBooking,
  useWidgetInView,
  type BookingSelection,
  type BookingSnapshot,
} from "./booking-state";
import { SHEET_FOOTER_CLASS, useSheetFooterGuard } from "./sheet-footer";
import { listingBookable } from "./sticky-booking-bar";
import { track } from "@/lib/analytics";
import { ctaFor } from "@/lib/cta";
import { PRICE_NOTE } from "@/lib/claims";
import { bookableOnline, priceDisplayFor } from "@/lib/catalog/price-display";
import { extraUnitLabel, isFreeExtra, optionPriceLabel } from "@/lib/catalog/price-labels";
import { computeBreakdown, guestOptionSwitch, guestRowsFor, restoreLineGuests, toCartItem, variantById, type LineRestoreReason } from "@/lib/pricing";
import { guestLimitNotice, guestRowAges, guestRowLimits, guestRowMinimums, paxForAges } from "@/lib/pax-ages";
import { fetchStartTimes, type StartTimesAnswer } from "@/lib/api/start-times";
import { dateOnlyStartView, restoreTimeGate } from "@/lib/start-time-retry";
import { startMark } from "@/lib/perf-mark";
import { useAbortableRead } from "@/lib/use-abortable-read";
import type { PaxCount } from "@/lib/types";
import type { PublicActivity } from "@/lib/catalog/public-activity";
import type { WhatsAppContext } from "@/lib/whatsapp";
import { EMPTY_PAX, TICKET_NON_REFUNDABLE_STATEMENT, cancellationPolicyBeforeQuote, cn, formatDateKey, paxBillable, priceIn } from "@/lib/utils";

// The sticky booking bar lives in its own file (build plan 11, B3-3); re-exported so existing imports keep working.
export { StickyBookingBar } from "./sticky-booking-bar";
// The sheet footer is shared with the combo panel (`sheet-footer.ts`).
export { SHEET_FOOTER_CLASS } from "./sheet-footer";

/**
 * Where the one widget instance sits (`booking-widget-host.tsx`): the right
 * column from 1024px, the booking sheet below it, or "pending" while the
 * client does not know the width yet (server render and hydration). A pending
 * widget renders but stays dormant: it asks for no start times and restores
 * no cart line, so the move into the sheet on a phone wastes no request.
 */
export type WidgetPlacement = "pending" | "column" | "sheet";

/** The card around the widget in the page column; inside the sheet the sheet is the surface. */
export const WIDGET_CARD_CLASS = "rounded-[var(--radius-tile)] border border-ink-200 bg-paper p-5 shadow-[var(--shadow-lift)]";

/** True when both counts are the same. */
export function samePax(a: PaxCount, b: PaxCount): boolean {
  return a.adult === b.adult && a.child === b.child && a.infant === b.infant && a.senior === b.senior;
}

/** The line under the times when the time must be chosen again. Pinned by the e2e and unit tests. */
const CHOOSE_TIME_FIRST = "Choose a start time first.";

/** Preview P12: the banner at the top of the booking area of a listing that is currently unavailable. */
export const UNAVAILABLE_TEXT = "This experience can't be booked right now.";

/** Preview P12: why the primary action is disabled when every start time on the date is sold out. */
export function soldOutReason(date: string): string {
  const day = bookingDateLabel(date);
  return day ? `No start times can be booked on ${day}.` : "No start times can be booked on this date.";
}

/** True when the date's listed times are on screen and none of them can be booked (preview P12, sold out for the date). */
export function allTimesSoldOut(times: readonly { status: string }[] | null, loading: boolean): boolean {
  return !loading && !!times && times.length > 0 && !times.some((t) => t.status === "available" || t.status === "limited");
}

/** Remove the sheet's first-focus mark once the sheet has opened and taken focus (enter 240ms, ui/sheet.tsx). */
const SHEET_SETTLE_MS = 400;

/**
 * BookingWidget — the ADP's conversion engine, now mode-aware.
 *
 * `activity.fulfilmentMode` decides one thing (pivot plan §2.1, §4.4):
 *
 *   inquiry → no availability call, price labelled indicative, primary CTA
 *             "Request availability & price" → cart → /inquiry. No "spots left",
 *             no price-lock timer, no instant-confirmation claim.
 *   instant → "Book now" → /checkout. Availability, cutoff and the price are
 *             checked by the server quote when the visitor continues
 *             (PRD-1, PRD-6); the widget no longer shows invented sold-out
 *             marks or spot counts from the old deterministic mock.
 *
 * Frontend review 140, package B3-3 (preview C6, P09 to P12): the visitor's
 * selection (date, time, guests, option, extras) lives in the page's
 * `BookingStateProvider` (`booking-state.tsx`, contract 1.3), so the mobile
 * entry and the sticky bar read the same values; the widget stays the only
 * place that computes a breakdown and publishes display values only. The
 * order is date, guests, option, time, extras, total, primary action, one line
 * of what happens next. Options show their own price and extras their unit
 * (`lib/catalog/price-labels.ts`); no "+" difference is printed. One WhatsApp
 * control, a line under the action (the main action itself when the listing
 * cannot be booked online). The widget must sit inside the provider
 * (`BookingHost`, `booking-widget-host.tsx`).
 *
 * Start times (doc 29 Batch 2). An instant product asks
 * `/api/catalog/start-times` for the chosen date (one abortable read per
 * date, kept for a minute). When its offer sells as listed starts, the
 * answer's times replace the stored chips in the Time Slot Picker, with
 * their availability marks; any other answer, a failure or a busy budget
 * keeps the stored chips, and the quote decides as before. Guest rows follow
 * the offer: no Seniors row without a senior price (owner decision 5).
 * `retimeItemId` (from checkout's "Choose another time") restores that cart
 * line, says its time is gone and moves focus to the times; the new choice
 * replaces the line. With `restoreReason` "guests" (checkout's "Change
 * guests", guest picker fix D1) it keeps the line's time instead, drops the
 * guests its option cannot book, says so and moves focus to the guests. In
 * the booking sheet, a restore opens the sheet and focus lands there; with no
 * times to show, the notice is shown in the times' place and takes focus.
 *
 * Preview P12 (Batch 3 review S6), display only, from the data the widget
 * already has: every listed time on the date sold out disables the primary
 * button with the reason beside it (`cta.reason`) and offers another date; a
 * listing that is currently unavailable keeps its inquiry button (D19) and
 * adds a banner, its price as "Price when last available", and "Ask us about
 * dates" (WhatsApp) with "See similar experiences" as secondary actions.
 */
export function BookingWidget({
  activity,
  className,
  compact,
  initialDate,
  retimeItemId,
  restoreReason = "time",
  placement = "column",
  restoredLine,
  similarHref,
}: {
  activity: PublicActivity;
  className?: string;
  compact?: boolean;
  initialDate?: string;
  /** A cart line whose start time the quote refused (`retimeHrefFor`, src/lib/start-time-retry.ts). */
  retimeItemId?: string;
  /** Why that line was sent back (`parseRestoreReason`): its start time, or its guests (`guestsHrefFor`). */
  restoreReason?: LineRestoreReason;
  /** Set by `BookingSheetSlot`; default the page column. */
  placement?: WidgetPlacement;
  /**
   * The cart line already restored on this page view, kept by the host so a move between the column and the
   * sheet (a tablet turned across 1024px remounts the widget) does not restore it a second time.
   */
  restoredLine?: readonly [string | null, (id: string) => void];
  /** Where "See similar experiences" goes for a listing that is currently unavailable (P12); none when the page has none. */
  similarHref?: string;
}) {
  const router = useRouter();
  const { currency, addToCart, removeFromCart, cart, toast } = useApp();
  const inquiryMode = activity.fulfilmentMode !== "instant";
  const cta = ctaFor(activity.fulfilmentMode, { quoteOnly: activity.quoteOnly });
  // What the listing's price means (FR-1): a zero price is "Price on request", never "from 0". Display only.
  const priceDisplay = priceDisplayFor(activity, { surface: "page" });
  const priceOnRequest = priceDisplay.kind === "on_request";
  // An instant listing with no price to show is not bookable online in display (FR-1): no "Book now" and no
  // card-payment line beside "Price on request"; the guest asks us instead. Routing and the cart are unchanged.
  const noOnlineBooking = !inquiryMode && !bookableOnline(activity);
  // Preview P12 with D19 (doc 30): a currently unavailable listing keeps its inquiry button (same route, payload and
  // events); the booking area adds a banner, "Price when last available" and "Ask us about dates" as a secondary action.
  const unavailable = !!activity.currentlyUnavailable && !activity.quoteOnly;
  /** No primary button: WhatsApp is the action. The same rule the entry and the bar read from the fields (`listingBookable`). */
  const askOnly = noOnlineBooking;
  const dormant = placement === "pending";
  const inSheet = placement === "sheet";
  const today = useDubaiToday();
  const footerRef = useSheetFooterGuard(inSheet && !activity.quoteOnly);

  // The selection is shared with the mobile entry and the sticky bar (contract 1.3): the same five values the
  // widget kept in `useState`, with the same initial values (`initialBookingSelection`). Service dates are Dubai
  // calendar days (PRD-18), whatever the visitor's own time zone.
  const [selection, update] = useBookingSelection();
  const { date, time, pax, variantId, addOnIds } = selection;
  const setDate = (next: string) => update({ date: next });
  const setTime = (next: string | undefined) => update({ time: next });
  const setVariantId = (next: string) => update({ variantId: next });
  const [dateOpen, setDateOpen] = useState(false);
  /** The visitor chose something in the widget (the sticky bar then shows the selection). */
  const [touched, setTouched] = useState(false);

  const sheet = useBookingSheet();
  const { openSheet } = sheet;
  const sheetOpen = sheet.open;
  const publish = usePublishBooking();
  const { ref: actionInViewRef } = useWidgetInView();

  const [submitting, setSubmitting] = useState(false);
  /** Why the times need the visitor's attention: the cart line's time is gone, or no time is chosen yet. */
  const [timeNotice, setTimeNotice] = useState<string | null>(null);
  const timesRef = useRef<HTMLDivElement>(null);
  const [focusTimes, setFocusTimes] = useState(false);
  const guestsRef = useRef<HTMLDivElement>(null);
  const [focusGuests, setFocusGuests] = useState(false);
  const timesUid = useId();
  const timeLabelId = `${timesUid}-label`;
  const timeNoticeId = `${timesUid}-notice`;
  const dateLabelId = `${timesUid}-date`;
  const ctaReasonId = `${timesUid}-reason`;
  const dateLabel = visitDateLabel({ openDated: activity.openDatedTicket, inquiry: inquiryMode });

  // Checkout sent the visitor back because the quote refused this line's start time: restore the line once.
  const retimeItem = retimeItemId ? cart.find((i) => i.id === retimeItemId && i.slug === activity.slug && i.kind === "activity") : undefined;
  const [localRestored, setLocalRestored] = useState<string | null>(null);
  const restored = restoredLine ? restoredLine[0] : localRestored;
  const setRestored = restoredLine ? restoredLine[1] : setLocalRestored;
  // The option the guest rows' ages were last read for (review 102 N4-02); see `guestOptionSwitch` below.
  const [ageNotice, setAgeNotice] = useState<string | null>(null);
  const [agesVariant, setAgesVariant] = useState(variantId);
  // The selection now belongs to the provider, so the restore is applied before paint rather than during this render
  // (React does not allow one component's render to update another's state). Same values, same order.
  useLayoutEffect(() => {
    if (dormant || !retimeItem || restored === retimeItem.id) return;
    setRestored(retimeItem.id);
    const patch: Partial<BookingSelection> = { date: retimeItem.date };
    // A restored line's guests were chosen on its own option: not an option switch, so no band notice (re-review R1).
    if (retimeItem.variantId) {
      patch.variantId = retimeItem.variantId;
      setAgesVariant(retimeItem.variantId);
    }
    // Guest picker fix: a line saved before its option's closed rows were enforced may hold children or infants the
    // option cannot book. Those are dropped here and said in words, never silently (`restoreLineGuests`).
    const restoredGuests = restoreLineGuests(activity, retimeItem, restoreReason, variantId);
    patch.pax = restoredGuests.pax;
    setAgeNotice(restoredGuests.notice);
    patch.addOnIds = retimeItem.addOnIds;
    if (restoreReason === "guests") {
      // Sent back for its guests (D1): the time was not refused, so it is kept.
      patch.time = retimeItem.time;
      setTimeNotice(null);
    } else {
      patch.time = undefined;
      // Neutral: the quote also refuses a start with fewer seats than the party, not only a sold-out one.
      setTimeNotice(`The ${retimeItem.time} start can't be booked for your group on ${formatDateKey(retimeItem.date)}. Choose another time.`);
    }
    update(patch);
    // D6: with a guest notice to read, focus goes to the guests, not past them to the times.
    if (restoredGuests.focus === "guests") setFocusGuests(true);
    else setFocusTimes(true);
  });

  // Guest rows follow the offer (owner decision 5): no Seniors row without a senior price.
  const guestRows = guestRowsFor(activity, variantId);
  // Ages follow the selected option (doc 30 N4, D22): its own child and infant ages, else the page's. On an instant
  // listing its typed units decide which rows it books and how many (guest picker fix; inquiry keeps its rows, D2).
  const guestAges = guestRowAges(variantById(activity, variantId), activity.fulfilmentMode);
  const guestLimits = guestRowLimits(variantById(activity, variantId), activity.fulfilmentMode);
  const guestMinimums = guestRowMinimums(variantById(activity, variantId), activity.fulfilmentMode);
  // Review 102 N4-02, N4-06: switching option says when the ages behind a count already set change, or a row closes;
  // a closed row's count is dropped from the party itself, so switching back never brings it back unseen.
  const sw = guestOptionSwitch(activity, agesVariant, variantId, pax);
  useLayoutEffect(() => {
    if (!sw) return;
    setAgesVariant(variantId);
    setAgeNotice(sw.notice);
    if (sw.pax !== pax) update({ pax: sw.pax });
  });
  const shownPax: PaxCount = paxForAges(guestRows.includes("senior") || pax.senior === 0 ? pax : { ...pax, senior: 0 }, guestAges);
  // D3: more (or, re-review 111b N4, fewer) guests of a type than the option's unit takes; the quote would refuse it.
  const limitNotice = guestLimitNotice(shownPax, guestLimits, guestMinimums);
  const guestNotice = [ageNotice, limitNotice].filter(Boolean).join(" ") || null;

  // Listed start times for the date (Batch 2). Inquiry products never ask: their times are preferences.
  // A dormant widget (width not known yet) asks nothing; the placed one asks once.
  const readKey = !dormant && !inquiryMode && activity.productId && variantId ? `${activity.productId}|${variantId}|${date}` : null;
  const startTimes = useAbortableRead<StartTimesAnswer>(readKey, async (signal) => {
    const done = startMark("times_for_date");
    try {
      return await fetchStartTimes({ productId: activity.productId!, variantId: variantId!, date }, signal);
    } finally {
      done();
    }
  });
  const listed = startTimes.status === "ready" && startTimes.data.source === "supplier" ? startTimes.data : null;
  // Doc 29 Batch 7 (owner decision c): a date-only offer with one start on this date. Its time, when a real one, is shown before payment.
  const dateOnlyAnswer = startTimes.status === "ready" && startTimes.data.source === "date_only" ? startTimes.data : null;
  // Review 92 B7-11, B7-13: never shown as a pickup time; a date the quote would refuse, or the start just refused, blocks.
  const dateOnlyView = dateOnlyAnswer
    ? dateOnlyStartView({
        startsAt: dateOnlyAnswer.startsAt,
        status: dateOnlyAnswer.status,
        pickup: activity.pickupIncluded,
        date,
        // Only a line sent back for its time had that start refused.
        retime: retimeItem && restoreReason === "time" ? { date: retimeItem.date, time: retimeItem.time } : null,
      })
    : null;
  const dateOnlyStart = dateOnlyAnswer && dateOnlyView && !dateOnlyView.blocked ? (dateOnlyAnswer.startsAt ?? undefined) : undefined;
  // Once this variant answered with listed starts, later dates show the picker's own loading state.
  // Keyed by variant: another variant that is simply not listed shows its stored times with no "live times" line.
  const [listedVariant, setListedVariant] = useState<string | null>(null);
  if (listed && variantId && listedVariant !== variantId) setListedVariant(variantId);
  const listedProduct = !!variantId && listedVariant === variantId;
  const pickerTimes = listed
    ? listed.times.map((t) => ({ time: t.time, status: t.status }))
    : null;
  const pickerLoading = listedProduct && startTimes.status === "loading";
  const usableTime = (t: string | undefined) => !!t && !!pickerTimes?.some((x) => x.time === t && (x.status === "available" || x.status === "limited"));
  // With listed times on screen, only a time they offer counts as chosen; while a date's times load, none does.
  // Without listed times, only one of the page's own times counts: a time picked from another date's listed starts
  // never carries over to a date that lists none (doc 29 Batch 7: a date-only offer shows times only on some dates).
  const chosenTime = pickerLoading ? undefined : pickerTimes ? (usableTime(time) ? time : undefined) : time !== undefined && activity.timeSlots.includes(time) ? time : undefined;
  // The live times could not be read (busy, unavailable, an error); a variant that is not listed is not a fallback.
  const timesFellBack =
    listedProduct && (startTimes.status === "error" || (startTimes.status === "ready" && startTimes.data.source === "stored" && startTimes.data.reason !== "not_listed"));

  useEffect(() => {
    // Wait for this date's answer, so focus lands on the times that will stay on screen.
    if (!focusTimes || startTimes.status === "loading") return;
    const el = timesRef.current;
    // No times on screen (every one unusable): drop the request, so a later date does not pull focus. In the closed
    // booking sheet, still open it (a restore on a phone must not leave the visitor on the page with the sheet shut).
    if (!el) {
      if (inSheet && !sheetOpen) openSheet();
      setFocusTimes(false);
      return;
    }
    // Onto the time to choose (the checked one, else the first usable), not the group around it.
    const target =
      el.querySelector<HTMLElement>('[role="radio"][tabindex="0"]') ??
      el.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
      el.querySelector<HTMLElement>("button:not([disabled])") ??
      el;
    if (inSheet && !sheetOpen) {
      // In the closed booking sheet: open it, with the sheet's first focus on the same time; this runs again once open.
      target.setAttribute("data-autofocus", "");
      openSheet();
      return;
    }
    el.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
    // In a long list the target can sit below the box's fold: scroll the box only (the page moved once, above).
    revealTime(target);
    if (inSheet) window.setTimeout(() => target.removeAttribute("data-autofocus"), SHEET_SETTLE_MS);
    setFocusTimes(false);
  }, [focusTimes, startTimes.status, inSheet, sheetOpen, openSheet]);

  useEffect(() => {
    // The guests to change, or a notice about them (D1, D6): onto the guest group, which reads its label and notice.
    if (!focusGuests) return;
    const el = guestsRef.current;
    if (el && inSheet && !sheetOpen) {
      el.setAttribute("data-autofocus", "");
      openSheet();
      return;
    }
    if (el) {
      el.scrollIntoView({ block: "center" });
      el.focus({ preventScroll: true });
      if (inSheet) window.setTimeout(() => el.removeAttribute("data-autofocus"), SHEET_SETTLE_MS);
    }
    setFocusGuests(false);
  }, [focusGuests, inSheet, sheetOpen, openSheet]);

  const breakdown = computeBreakdown(activity, shownPax, variantId, addOnIds);
  const variant = variantById(activity, variantId);

  // P12, sold out for the date: every listed time on screen is sold out. Display only; `proceed` is unchanged.
  const soldOutForDate = !askOnly && allTimesSoldOut(pickerTimes, pickerLoading);
  const ctaReason = unavailable ? UNAVAILABLE_TEXT : soldOutForDate ? soldOutReason(date) : undefined;

  // Display values for the sticky bar and the mobile entry (contract 1.3). They never compute a price.
  const snapshot: BookingSnapshot = activity.quoteOnly
    ? { chosen: false, dateLabel: null, guestsLabel: null, total: null, cta: { label: cta.primary, disabled: false }, bookable: true }
    : {
        chosen: touched || Boolean(initialDate) || restored !== null || date !== today || !samePax(pax, EMPTY_PAX),
        dateLabel: bookingDateLabel(date),
        guestsLabel: bookingGuestsLabel(shownPax),
        total: priceOnRequest ? null : breakdown.total,
        cta: { label: askOnly ? "Ask us" : cta.primary, disabled: submitting || soldOutForDate, reason: ctaReason },
        bookable: listingBookable(activity),
      };
  useEffect(() => {
    publish(snapshot);
  });

  const proceed = async () => {
    // Listed times on screen, or a line sent back for a new time: a time must be chosen, never assumed.
    // A date-only date the quote would refuse, or the start just refused: another date must be chosen.
    if (dateOnlyView?.blocked) {
      setFocusTimes(true);
      return;
    }
    // A date-only date with one start needs no choice, even for a line sent back for a new time; a line sent back for its
    // guests keeps its time and never waits on one (re-review 111b N1: a listing with no times would dead-end here).
    const timeGate = restoreTimeGate({
      chosenTime,
      timesOnScreen: !!pickerTimes || pickerLoading,
      storedTimes: activity.timeSlots,
      date,
      dateOnlyAnswered: !!dateOnlyAnswer,
      restore: retimeItem ? { reason: restoreReason, date: retimeItem.date, time: retimeItem.time } : null,
    });
    if (timeGate.mustChoose) {
      setTimeNotice(CHOOSE_TIME_FIRST);
      setFocusTimes(true);
      return;
    }
    // A guest count the option does not take: the notice says so above the rows; change the number first.
    if (limitNotice) {
      setFocusGuests(true);
      return;
    }
    setSubmitting(true);
    const item = toCartItem(activity, {
      date,
      time: chosenTime ?? dateOnlyStart ?? timeGate.keptTime ?? activity.timeSlots[0] ?? "Flexible",
      pax: shownPax,
      variantId,
      addOnIds,
    });
    // A line sent back from checkout is replaced, not duplicated.
    if (retimeItem && retimeItem.id !== item.id) removeFromCart(retimeItem.id);
    addToCart(item);

    if (inquiryMode) {
      track("inquiry_item_added", {
        activity_slug: activity.slug,
        tier: activity.tier,
        value: item.total.inr,
        currency: "INR",
        selected_date: date,
        fulfilment_mode: "inquiry",
      });
    } else {
      track("checkout_started", {
        activity_slug: activity.slug,
        tier: activity.tier,
        value: item.total.inr,
        currency: "INR",
        selected_date: date,
        rail: "self_serve",
        fulfilment_mode: "instant",
      });
    }
    toast({
      tone: "success",
      title: inquiryMode ? "Added to your inquiry" : "Added to your trip",
      body: `${activity.title} · ${formatDateKey(date)}`,
      action: { label: "View trip", href: "/cart" },
    });
    router.push(cta.route);
  };

  /* Tier D — quote only (AC-ADP-06). Unchanged by the pivot. */
  if (activity.quoteOnly) {
    return (
      <div className={cn(!inSheet && WIDGET_CARD_CLASS, className)}>
        {priceDisplay.kind === "amount" ? (
          <>
            {priceDisplay.prefix === "from" && <p className="text-xs font-bold uppercase tracking-wide text-ink-500">From</p>}
            <p className="font-display text-3xl font-bold tnum text-ink-900">
              <Amount money={priceDisplay.amount} />
              <span className="ml-1 text-sm font-medium text-ink-500">{priceDisplay.unit}</span>
            </p>
            <p className="mt-2 text-sm leading-relaxed text-ink-600">
              The price is per booking. Share your date, group size and route to request a confirmed quote.
            </p>
          </>
        ) : (
          <>
            <p className="font-display text-3xl font-bold text-ink-900">Price on request</p>
            <p className="mt-2 text-sm leading-relaxed text-ink-600">{PRICE_NOTE.onRequest}</p>
          </>
        )}
        <div ref={actionInViewRef} className="mt-4 space-y-2">
          <Button block size="lg" onClick={() => router.push(`/concierge?sku=${activity.slug}`)}>
            Request a quote
          </Button>
          <WhatsAppButton
            block
            size="lg"
            context={{
              intent: "concierge",
              activityTitle: activity.title,
              activityUrl: `https://outlyy.com/activities/${activity.slug}`,
              placement: "adp_quote",
            }}
            label="Speak to a trip designer"
          />
        </div>
      </div>
    );
  }

  const whatsappContext: WhatsAppContext = {
    intent: paxBillable(shownPax) >= 5 ? "group" : "activity",
    activityTitle: `${activity.title}${variant ? `, ${variant.name}` : ""}`,
    activityUrl: `https://outlyy.com/activities/${activity.slug}`,
    date: formatDateKey(date),
    time: chosenTime,
    pax: shownPax,
    // A currently unavailable listing has only a last known price: none is put in the message.
    priceLabel: priceOnRequest || unavailable ? undefined : priceIn(breakdown.total, currency),
    placement: "adp_widget",
  };
  const billable = paxBillable(shownPax);

  return (
    <div className={cn("space-y-5", !inSheet && WIDGET_CARD_CLASS, className)}>
      {/* ---- P12: a listing that is currently unavailable says so at the top of the booking area ---- */}
      {unavailable ? (
        <p role="status" data-booking-step="unavailable" className="rounded-[var(--radius-control)] bg-sun-50 p-3 text-sm font-semibold leading-relaxed text-sun-800">
          {UNAVAILABLE_TEXT}
        </p>
      ) : null}

      {/* ---- 1. Date: the strip starts at the Dubai date; "More dates" opens the calendar. No availability marks
          in either mode until a real calendar exists (PRD-6); nothing is asserted that has not been checked. ---- */}
      <div data-booking-step="date">
        <p id={dateLabelId} className="mb-2 text-sm font-bold text-ink-900">
          {dateLabel}
        </p>
        <DateStrip
          value={date}
          onChange={(next) => {
            setDate(next);
            setTouched(true);
          }}
          labelledBy={dateLabelId}
          onMore={() => setDateOpen(true)}
          moreExpanded={dateOpen}
        />
        {inquiryMode ? (
          <p className="mt-2 text-xs text-ink-500">
            Pick your preferred date. You can mark it as flexible in the next step.
          </p>
        ) : (
          <p className="mt-2 text-xs text-ink-500">
            We check live availability and the final price for this date when you continue. Nothing is charged before you confirm.
          </p>
        )}
        {/* Doc 29 §3.5 "valid-until note" (review 86 B5-03): the page has no live stock read, so the validity is stated, not guessed. */}
        {activity.openDatedTicket ? (
          <p className="mt-1.5 text-xs text-ink-500" data-testid="ticket-date-note">
            Tickets are valid until a date the operator sets. If your visit date is later, we say so when you continue, before anything is charged.
          </p>
        ) : null}
      </div>

      {/* ---- 2. Guests: rows follow the offer (owner decision 5) ---- */}
      <div data-booking-step="guests">
        <p className="mb-1 text-sm font-bold text-ink-900">Guests</p>
        <GuestSelector
          value={shownPax}
          onChange={(next) => {
            update({ pax: next });
            setAgeNotice(null);
            setTouched(true);
          }}
          rows={guestRows}
          ages={guestAges}
          limits={guestLimits}
          notice={guestNotice}
          focusable
          focusRef={guestsRef}
        />
      </div>

      {/* ---- 3. Option: each card shows its own price (a private option the party price), never a difference (C6) ---- */}
      {activity.variants.length > 1 && (
        <RadioCardGroup
          label="Choose your option"
          value={variantId}
          onValueChange={(id) => {
            const v = activity.variants.find((x) => x.id === id);
            if (!v) return;
            setVariantId(v.id);
            setTouched(true);
            track("variant_selected", {
              activity_slug: activity.slug,
              filters: v.name,
            });
          }}
        >
          {activity.variants.map((v) => {
            const own = optionPriceLabel(activity, v.id, shownPax);
            return (
              <RadioCard
                key={v.id}
                value={v.id}
                label={v.name}
                description={v.blurb || undefined}
                note={v.accessibilityNote || undefined}
                soldOut={v.soldOut}
                price={own ? <Amount money={own.amount} /> : undefined}
                unit={own?.unit}
              />
            );
          })}
        </RadioCardGroup>
      )}

      {/* ---- 4. Time: the supplier's listed starts for the date when the offer sells that way
          (Batch 2), otherwise the listing's slots with no availability claims ---- */}
      {dateOnlyView && !pickerTimes && (dateOnlyView.line || dateOnlyView.note) ? (
        <div ref={dateOnlyView.blocked ? timesRef : undefined} tabIndex={dateOnlyView.blocked ? -1 : undefined} className="outline-none" data-testid="date-only-start">
          {dateOnlyView.line ? (
            dateOnlyView.blocked ? (
              <p role="status" className="rounded-[var(--radius-control)] bg-sun-50 p-3 text-xs font-semibold leading-relaxed text-sun-800">
                {dateOnlyView.line}
              </p>
            ) : (
              <p className="text-sm text-ink-900">
                <span className="font-bold">{dateOnlyView.line}</span> <span className="text-ink-600">Dubai time</span>
              </p>
            )
          ) : null}
          {dateOnlyView.note ? <p className="mt-1 text-xs text-ink-600">{dateOnlyView.note}</p> : null}
        </div>
      ) : null}
      {pickerTimes || pickerLoading ? (
        <div data-booking-step="time">
          <p id={timeLabelId} className="mb-2 text-sm font-bold text-ink-900">
            {activity.pickupIncluded ? "Pickup time" : "Start time"}
          </p>
          <TimeNotice id={timeNoticeId} text={timeNotice} />
          <TimeSlotPicker
            date={date}
            slots={pickerTimes ?? []}
            loading={pickerLoading}
            value={chosenTime}
            groupRef={timesRef}
            labelledBy={timeLabelId}
            describedBy={timeNotice ? timeNoticeId : undefined}
            onValueChange={(t) => {
              setTime(t);
              setTimeNotice(null);
              track("time_selected", { selected_time: t });
            }}
            note={
              startTimes.slow ? (
                <p className="text-xs text-ink-600">This is taking longer than usual. You can still continue, or ask us on WhatsApp.</p>
              ) : listed ? (
                <p className="text-xs text-ink-500">
                  Checked with the operator at <span className="tnum">{asOfDubai(listed.checkedAt)}</span>. We check this time again before you pay.
                </p>
              ) : null
            }
          />
          {/* P12: no read says which other dates have times, so no date chips; the calendar is one tap away. */}
          {soldOutForDate ? (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="sold-out-for-date">
              <p className="text-sm text-ink-700">{soldOutReason(date)} Try another date.</p>
              <Button size="sm" variant="outline" onClick={() => setDateOpen(true)} aria-haspopup="dialog">
                Pick another date
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        activity.timeSlots.length > 1 && (
          <div data-booking-step="time">
            <p id={timeLabelId} className="mb-2 text-sm font-bold text-ink-900">
              {inquiryMode
                ? activity.pickupIncluded ? "Preferred pickup time" : "Preferred start time"
                : activity.pickupIncluded ? "Pickup time" : "Start time"}
            </p>
            <TimeNotice id={timeNoticeId} text={timeNotice} />
            <div
              ref={timesRef}
              role="group"
              aria-labelledby={timeLabelId}
              aria-describedby={timeNotice ? timeNoticeId : undefined}
              tabIndex={-1}
              className="outline-none"
            >
              <TimeSlots
                slots={activity.timeSlots.map((t) => ({ time: t, status: "available" }))}
                value={time}
                onChange={(t) => {
                  setTime(t);
                  setTimeNotice(null);
                }}
              />
            </div>
            {timesFellBack && (
              <p className="mt-2 text-xs text-ink-500">Live times aren&apos;t available right now. We check your time with the operator when you continue.</p>
            )}
          </div>
        )
      )}
      {/* No times to choose from on screen (one stored time, or none) but a notice about the time: shown here and focused,
          so a restore or a tap on the primary button never ends in silence (Batch 3 review S5). */}
      {timeNotice && !pickerTimes && !pickerLoading && activity.timeSlots.length <= 1 && !dateOnlyView?.blocked ? (
        <div ref={timesRef} tabIndex={-1} className="outline-none" data-booking-step="time">
          <TimeNotice id={timeNoticeId} text={timeNotice} />
        </div>
      ) : null}

      {/* ---- 5. Extras: own price and unit; more than two fold behind "Add extras (n)" (C6, owner pick 17) ---- */}
      {activity.addOns.length > 0 && (
        <ChoiceCardGroup
          legend={inquiryMode ? "Optional extras to ask about" : "Optional extras"}
          count={activity.addOns.length}
          selectedCount={addOnIds.length}
        >
          {activity.addOns.map((a) => (
            <ChoiceCard
              key={a.id}
              label={a.name}
              description={a.description || undefined}
              free={isFreeExtra(a)}
              price={<Amount money={a.price} />}
              unit={extraUnitLabel(a)}
              checked={addOnIds.includes(a.id)}
              onCheckedChange={(on) => {
                update({ addOnIds: on ? (addOnIds.includes(a.id) ? addOnIds : [...addOnIds, a.id]) : addOnIds.filter((x) => x !== a.id) });
                setTouched(true);
              }}
            />
          ))}
        </ChoiceCardGroup>
      )}

      {/* ---- 6. Total. The breakdown lines first; none while the price is on request, so no line reads "Free"
          for an unknown price (FR-1). No "You save" row: no reference price has a source (D-4, FR-6). ---- */}
      {!compact && !priceOnRequest && breakdown.lines.length > 0 && (
        <ul className="space-y-1.5 rounded-[var(--radius-control)] bg-shell p-3.5 text-sm" data-booking-step="breakdown">
          {breakdown.lines.map((line, i) => (
            <li key={`${line.label}-${i}`} className="flex justify-between gap-3">
              <span className="text-ink-600">
                {line.label}
                {line.detail && (
                  <span className="block text-xs text-ink-500">
                    {line.unit ? (
                      <>
                        <Amount money={line.unit} />{" "}
                      </>
                    ) : null}
                    {line.detail}
                  </span>
                )}
              </span>
              <span className="shrink-0 font-semibold tnum text-ink-900">
                {line.amount.inr === 0 ? "Free" : <Amount money={line.amount} />}
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* In the booking sheet only the total and the primary action form the footer (`sheet-footer.ts`). */}
      <div ref={footerRef} className={cn("space-y-3", inSheet && SHEET_FOOTER_CLASS)}>
        <div data-booking-step="total">
          {priceOnRequest ? (
            <>
              <p className="font-display text-2xl font-bold text-ink-900">Price on request</p>
              <p className="mt-0.5 text-xs text-ink-600">{PRICE_NOTE.onRequest}</p>
            </>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-bold text-ink-900">
                  {unavailable ? "Price when last available" : inquiryMode ? "Estimated total" : billable > 1 ? "Total for your group" : "Total"}
                  {billable > 1 && inquiryMode && !unavailable ? ` · ${billable} guests` : ""}
                </p>
                <p className="font-display text-2xl font-bold tnum text-ink-900" aria-live="polite">
                  <Amount money={breakdown.total} />
                </p>
              </div>
              {/* The note for what the price means (FR-1, FR-14): an inquiry total is indicative, not "all taxes included". */}
              <div className="text-xs text-ink-600">
                {unavailable ? null : inquiryMode ? (
                  priceOnRequest ? null : <p className="pt-1">{PRICE_NOTE.inquiry}</p>
                ) : (
                  <p className="mt-0.5 font-semibold text-[var(--color-success)]">{PRICE_NOTE.instant}</p>
                )}
              </div>
            </>
          )}
        </div>

        {/* ---- 7. One primary action; on a listing that cannot be booked online, WhatsApp is the action.
            Disabled with the reason beside it when every time on the date is sold out (P12). ---- */}
        <div ref={actionInViewRef} data-booking-step="action">
          {!askOnly && (
            <Button
              block
              size="lg"
              loading={submitting}
              loadingLabel={inquiryMode ? "Adding…" : "Adding to your trip…"}
              disabled={soldOutForDate}
              aria-describedby={soldOutForDate ? ctaReasonId : undefined}
              onClick={proceed}
            >
              {cta.primary}
            </Button>
          )}
          {soldOutForDate ? (
            <p id={ctaReasonId} className="mt-2 text-xs font-semibold text-ink-700">
              {ctaReason}
            </p>
          ) : null}
          {unavailable ? (
            <div className="mt-2 space-y-2">
              <WhatsAppButton block size="lg" variant="outline" context={whatsappContext} label="Ask us about dates" />
              {similarHref ? (
                <a
                  href={similarHref}
                  onClick={sheet.closeSheet}
                  className="inline-flex min-h-11 items-center text-sm font-bold text-sun-700 underline underline-offset-4"
                >
                  See similar experiences
                </a>
              ) : null}
            </div>
          ) : noOnlineBooking ? (
            <WhatsAppButton block size="lg" context={whatsappContext} />
          ) : null}
        </div>
      </div>

      {/* ---- 8. One line of what happens next: below the sheet's footer, so the footer stays small. ---- */}
      <div data-booking-step="next" className="text-xs text-ink-600">
        {askOnly ? null : inquiryMode ? (
          <ResponsePromise />
        ) : (
          // Instant products are paid by card on Stripe's page only (CO-12): card marks only, no UPI or wallet marks.
          <div className="space-y-1.5">
            <p className="flex items-start gap-1.5">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-lagoon-500" aria-hidden="true" />
              You pay by card on Stripe&apos;s page. Nothing is charged before you confirm.
            </p>
            <PaymentMethods methods={CARD_METHODS} />
          </div>
        )}
      </div>

      {/* The one WhatsApp control on the page (build plan 11, B3-4): a line under the action; "Ask us about dates" on an unavailable listing. */}
      {askOnly || unavailable ? null : (
        <WhatsAppLine context={whatsappContext} lead="Questions first?" linkLabel="Ask us on WhatsApp" className="text-sm" />
      )}

      <div className="space-y-2 text-xs text-ink-600">
        {inquiryMode ? <ConfirmFirstNote /> : null}
        <p className="flex items-start gap-1.5">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
          {activity.openDatedTicket
            ? // Doc 29 §4.4 (review 86 B5-03): issued tickets are never refunded, in either mode.
              TICKET_NON_REFUNDABLE_STATEMENT
            : activity.freeCancellationHours <= 0
              ? "This booking is non-refundable once confirmed."
              : inquiryMode
                ? `Free cancellation up to ${activity.freeCancellationHours} hours before you go.`
                : // Instant: before a quote, the catalogue figure as the operator's policy; the quote's
                  // exact statement replaces it at review (CO-01, the same words as the trip and checkout).
                  cancellationPolicyBeforeQuote(activity.freeCancellationHours)}
        </p>
      </div>

      <DatePickerSheet
        open={dateOpen}
        onClose={() => setDateOpen(false)}
        value={date}
        onChange={(next) => {
          setDate(next);
          setTouched(true);
        }}
        title={dateLabel}
      />
    </div>
  );
}

/**
 * Why the times need attention. The live region stays mounted (empty when
 * there is nothing to say), so a notice is announced when its text arrives;
 * the radio group also points at it with `aria-describedby`.
 */
function TimeNotice({ id, text }: { id: string; text: string | null }) {
  return (
    <div role="status" aria-live="polite">
      {text ? (
        <p id={id} className="mb-2 rounded-[var(--radius-control)] bg-sun-50 p-3 text-xs font-semibold leading-relaxed text-sun-800">
          {text}
        </p>
      ) : null}
    </div>
  );
}

/** `HH:mm` in Dubai for an "as of" line; the visitor's own clock never decides it. */
function asOfDubai(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Dubai" });
}
