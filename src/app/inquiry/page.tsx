"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Sparkles } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { InquiryForm } from "@/components/commerce/inquiry-form";
import { IndicativePriceNote } from "@/components/commerce/inquiry-ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { ButtonLink } from "@/components/ui/button";
import { Alert, Breadcrumbs, Card, EmptyState, Skeleton } from "@/components/ui/primitives";
import { Scene } from "@/components/ui/scene";
import { supportHoursLine } from "@/lib/inquiry";
import { formatDateKey, paxLabel, priceIn } from "@/lib/utils";
import { readCheckoutDraft } from "@/lib/checkout-draft";
import { inquiryNotesFromBooking, inquiryReasonText, parseInquiryReason, forgetBookingForInquiry, readBookingForInquiry, type InquiryReason } from "@/lib/inquiry-handoff";
import { fetchOrderStatus } from "@/lib/api/order-status";

/**
 * INQUIRY PAGE — replaces checkout as the cart's terminal step in inquiry mode.
 *
 * Layout adapted from 21st.dev "Contact 01 — Project Inquiry Form"
 * (@shadcnspace/contact-01): a 12-column grid with the form beside contact
 * details and trust signals, so credibility sits in the same viewport as the
 * ask. Column split inverted (form 7 / trust 5) because here the form is the
 * primary object, not the contact details. Zero new dependencies.
 *
 * /checkout is not deleted — it is gated by `cartRequiresInquiry` and returns
 * for instant-mode carts (pivot §2.2, §8.1 item 5).
 */
export default function InquiryPage() {
  return (
    <Suspense
      fallback={
        <div className="container-page py-10">
          <Skeleton className="h-96 w-full rounded-[var(--radius-tile)]" />
        </div>
      }
    >
      <InquiryInner />
    </Suspense>
  );
}

function InquiryInner() {
  const { cart, currency, hydrated } = useApp();
  // The reason comes from the router's search params, not window.location: after checkout's
  // router.replace the new page can render before the address bar changes (e2e, final run).
  const params = useSearchParams();
  // Doc 29 Batch 6: the booking status page sends a released external hold here too (`from=booking`).
  const from = params.get("from");
  const reason = from === "checkout" || from === "booking" ? parseInquiryReason(params.get("reason")) : null;
  // From checkout (CO-07): why the trip came here, and the details already typed in this tab. Read once on
  // the client; nothing below renders before `hydrated`, so the server and client markup agree.
  const [draftInitial] = useState<{ name: string; phone: string; countryCode: string; email: string } | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    const draft = readCheckoutDraft();
    return draft ? { name: draft.fullName, phone: draft.phone, countryCode: draft.countryCode, email: draft.email } : undefined;
  });
  const fromCheckout: { reason: InquiryReason | null; initial?: typeof draftInitial } = { reason, initial: draftInitial };
  // Doc 29 Batch 6 (review 89 B6-16, B6-21): from the status page, the released booking's reference comes through this
  // tab's sessionStorage (never the URL), and its activity, date and guests are read through the access-checked status
  // API (this browser must already see the order) and filled into the form.
  const [orderRef] = useState<string | null>(() => (from === "booking" && typeof window !== "undefined" ? readBookingForInquiry() : null));
  const [fromBooking, setFromBooking] = useState<{ notes: string; date: string } | null | undefined>(orderRef ? undefined : null);
  useEffect(() => {
    if (!orderRef) return;
    forgetBookingForInquiry();
    let live = true;
    fetchOrderStatus(orderRef)
      .then((s) => {
        const notes = s ? inquiryNotesFromBooking({ reference: s.reference, items: s.items }) : null;
        // A booking without items gives no prefill (it used to throw here and land in the catch below, with the same null).
        const firstItem = s?.items[0];
        if (live) setFromBooking(s && notes && firstItem ? { notes, date: firstItem.serviceDate } : null);
      })
      .catch(() => live && setFromBooking(null));
    return () => {
      live = false;
    };
  }, [orderRef]);
  const total = cart.reduce(
    (sum, i) => ({ inr: sum.inr + i.total.inr, aed: sum.aed + i.total.aed }),
    { inr: 0, aed: 0 },
  );

  if (!hydrated || fromBooking === undefined) {
    return (
      <div className="container-page py-10">
        <Skeleton className="h-96 w-full rounded-[var(--radius-tile)]" />
      </div>
    );
  }

  return (
    // The phone sticky bar's height (F-1) is in the body's bottom padding (globals.css),
    // so the end of the page clears it; this page keeps only its own 2rem.
    <div className="container-page py-6 pb-8">
      <Breadcrumbs
        items={[
          { label: "Dubai", href: "/" },
          { label: "Your trip", href: "/cart" },
          { label: "Request availability and price" },
        ]}
        className="mb-3"
      />

      <div className="mb-6 max-w-2xl">
        <h1 className="text-[1.75rem] sm:text-3xl">Request availability and price</h1>
        {/* Visible on phones too (P15): it says what the two fields are for. */}
        <p className="mt-1.5 text-[0.95rem] leading-relaxed text-ink-600">
          Tell us who to reply to. We check your dates with the operator and send one total price.
        </p>
      </div>

      {fromCheckout.reason && (
        <div className="mb-5 max-w-2xl" data-testid="inquiry-reason">
          <Alert tone="info" title="Why this trip is with our team">
            {/* No charge claim here: this page cannot see whether an earlier payment page is still open (FR-16). */}
            {inquiryReasonText(fromCheckout.reason)}
            {fromCheckout.initial ? " The details you typed at checkout are filled in below." : ""}
            {fromBooking ? " The activity, date and guests of your booking are filled in below." : ""}
          </Alert>
        </div>
      )}

      {cart.length === 0 ? (
        <div className="grid grid-safe gap-8 lg:grid-cols-[1.4fr_1fr] lg:items-start">
          <Card className="p-5 sm:p-6">
            {!fromBooking && (
              <p className="mb-4 flex items-center gap-2 rounded-[var(--radius-control)] bg-shell p-3 text-sm text-ink-700">
                <Sparkles className="h-4 w-4 shrink-0 text-sun-500" aria-hidden="true" />
                Nothing picked yet? That&apos;s fine, tell us your dates and group and we&apos;ll
                suggest a plan.
              </p>
            )}
            <InquiryForm items={[]} initial={fromCheckout.initial} initialNotes={fromBooking?.notes} initialDate={fromBooking?.date} />
          </Card>
          <HoursLine />
        </div>
      ) : (
        <div className="grid grid-safe gap-8 lg:grid-cols-[1.4fr_1fr] lg:items-start">
          <Card className="p-5 sm:p-6">
            <InquiryForm items={cart} initial={fromCheckout.initial} />
          </Card>

          <aside className="space-y-4 lg:sticky lg:top-(--header-offset)">
            <Card className="p-5">
              <h2 className="text-lg">Your trip</h2>
              <ul className="mt-3 divide-y divide-ink-200">
                {cart.map((item) => (
                  <li key={item.id} className="flex gap-3 py-3">
                    <span className="h-14 w-16 shrink-0 overflow-hidden rounded-lg">
                      <Scene src={item.image} alt="" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-sm font-bold leading-snug text-ink-900">
                        {item.title}
                      </p>
                      <p className="text-xs text-ink-500">
                        {formatDateKey(item.date)} · {paxLabel(item.pax)}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-bold tnum"><PriceText text={priceIn(item.total, currency)} /></p>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex items-baseline justify-between border-t border-ink-200 pt-3">
                <span className="text-sm font-bold">Estimated total</span>
                <span className="font-display text-xl font-bold tnum"><PriceText text={priceIn(total, currency)} /></span>
              </div>
              <IndicativePriceNote className="mt-2" />
              <Link
                href="/cart"
                className="mt-3 inline-flex min-h-11 items-center text-xs font-bold text-sun-700 underline underline-offset-2"
              >
                Edit trip
              </Link>
            </Card>
            <HoursLine />
          </aside>
        </div>
      )}

      {cart.length === 0 && (
        <div className="mt-8">
          <EmptyState
          illustration="cart"
            title="Or start from the catalogue"
            body="Add one or more experiences and they'll appear here, pre-filled with your dates and guests."
            action={<ButtonLink href="/search">Browse experiences</ButtonLink>}
          />
        </div>
      )}
    </div>
  );
}

/**
 * One line of support hours beside the trip, instead of the old "Who replies"
 * card with an initials avatar (frontend review 140, FR-43, P15). The hours
 * come from the single promise source (`supportHoursLine`), with no reply-time
 * figure (FR-15).
 */
function HoursLine() {
  return (
    <p className="text-sm leading-relaxed text-ink-600">We reply {supportHoursLine()}.</p>
  );
}
