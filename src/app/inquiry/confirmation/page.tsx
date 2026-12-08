"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { ActivityCard } from "@/components/commerce/activity-card";
import { NextSteps } from "@/components/commerce/inquiry-ui";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { useApp } from "@/components/providers/app-provider";
import { ButtonLink } from "@/components/ui/button";
import { Card, EmptyState, Skeleton } from "@/components/ui/primitives";
import { track } from "@/lib/analytics";
import { useCatalog } from "@/lib/catalog/client";
import { formatDeadline, isWithinBusinessHours, SLA, SLA_TZ_LABEL, supportHoursLine } from "@/lib/inquiry";
import type { Agent, CartItem, PaxCount } from "@/lib/types";
import { formatDateKey, paxLabel } from "@/lib/utils";

interface StoredInquiry {
  reference: string;
  slaDueAt: string;
  agent: Agent;
  outOfHours: boolean;
  items: CartItem[];
  /** "ending 4321", never the full number (PRV-4). */
  phoneMasked?: string;
  /** Whether the customer agreed to WhatsApp messages. Absent from older stored copies: treated as no. */
  whatsappConsent?: boolean;
  total: { inr: number; aed: number };
  flexible: boolean;
  date: string;
  pax: PaxCount;
}

/**
 * INQUIRY CONFIRMATION.
 *
 * Post-submit silence is drop-off risk #3. The page answers, in order: it was
 * received (reference), when we reply (support hours, out-of-hours aware),
 * where to follow it (the guest tracker, which needs no sign-in) or how to
 * reach us now (WhatsApp with the reference), what was asked, and what
 * happens next.
 *
 * Frontend review 140, P16 and FR-43: one summary block in one column instead
 * of six stacked cards; no green panel, icon circle or avatar (FR-27).
 *
 * Frontend review 140, FR-8: no fallback person or time. A name and a reply
 * time appear only when this tab holds the server's answer for this
 * reference (`stored`), and the name only when the server assigned a person
 * rather than the team. Every sentence that uses the first name has a no-name
 * form. Nothing is pre-ticked and nothing shows anyone as online.
 *
 * "What happens next" is a plain ordered list (`NextSteps`), none ticked.
 */
export default function InquiryConfirmationPage() {
  return (
    <Suspense
      fallback={
        <div className="container-page py-10">
          <Skeleton className="h-96 w-full rounded-[var(--radius-card)]" />
        </div>
      }
    >
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const params = useSearchParams();
  const { activities } = useCatalog();
  const { toast } = useApp();
  const [stored, setStored] = useState<StoredInquiry | null>(null);
  const reference = (params.get("ref") ?? "").trim().toUpperCase();
  /**
   * B5 stop condition (review R-B5-5): "Got it" only once the server confirms
   * that this browser submitted this inquiry (`GET /api/inquiries/receipt`,
   * httpOnly receipt cookie). The URL and sessionStorage alone never show it.
   */
  const [receipt, setReceipt] = useState<"checking" | "received" | "unconfirmed">("checking");

  useEffect(() => {
    let cancelled = false;
    try {
      const raw = sessionStorage.getItem("outlyy.lastInquiry");
      const parsed = raw ? (JSON.parse(raw) as StoredInquiry) : null;
      // Only the stored copy of this same inquiry is used, as display detail.
      if (parsed && parsed.reference === reference) setStored(parsed);
    } catch {
      /* the page still works from the server's answer alone */
    }
    if (!reference) {
      setReceipt("unconfirmed");
      return;
    }
    fetch(`/api/inquiries/receipt?ref=${encodeURIComponent(reference)}`, { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { received?: boolean } | null) => {
        if (cancelled) return;
        const ok = body?.received === true;
        setReceipt(ok ? "received" : "unconfirmed");
        if (ok) track("page_view", { page_type: "inquiry_confirmation", inquiry_reference: reference });
      })
      .catch(() => {
        if (!cancelled) setReceipt("unconfirmed");
      });
    return () => {
      cancelled = true;
    };
  }, [reference]);

  // Only from the server's answer; "team" is the server's no-assignee fallback, not a person.
  const agent = stored?.agent && stored.agent.id !== "team" ? stored.agent : null;
  const firstName = agent ? agent.name.split(" ")[0] : null;
  const due = stored?.slaDueAt ? new Date(stored.slaDueAt) : null;
  const deadline = due && Number.isFinite(due.getTime()) ? due : null;
  // "We're closed now" is about now, so it is read from the published hours at render, with or without a stored
  // copy (review J N4: the stored flag is the submission time, stale after a reload hours later).
  const outOfHours = !isWithinBusinessHours();
  const whatsappConsent = stored?.whatsappConsent === true;
  const crossSell = activities.filter((a) => a.tier === "B").slice(0, 3);

  if (receipt === "checking") {
    return (
      <div className="container-page py-10" aria-busy="true">
        <p className="sr-only" role="status">
          Checking your inquiry…
        </p>
        <Skeleton className="mx-auto h-72 w-full max-w-3xl rounded-[var(--radius-card)]" />
      </div>
    );
  }

  if (receipt === "unconfirmed") {
    return (
      <div className="container-page py-10 pb-20" data-clarity-mask="true">
        <div className="mx-auto max-w-2xl">
          <h1 className="mb-4 text-[1.75rem] sm:text-3xl">Your inquiry</h1>
          <EmptyState
            title="We can’t verify this inquiry here"
            body="If you sent an inquiry, use your reference and phone number to track it. Our team replies on WhatsApp."
            action={<ButtonLink href="/inquiry/track">Track an inquiry</ButtonLink>}
            secondary={
              <WhatsAppButton
                variant="outline"
                context={{ intent: "inquiry_followup", placement: "inquiry_confirmation_unconfirmed" }}
                label="Message us on WhatsApp"
              />
            }
          />
        </div>
      </div>
    );
  }

  const trackHref = `/inquiry/track?ref=${encodeURIComponent(reference)}`;

  return (
    <div className="container-page py-8 pb-20">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-[1.75rem] sm:text-3xl">We have your inquiry.</h1>

        {/* One summary block (P16): reference, when we reply, where to follow it,
            what was asked, what happens next. */}
        <Card className="mt-5 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-ink-600">
              Reference{" "}
              <span className="font-display text-lg font-bold tnum text-ink-900">{reference}</span>
            </p>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(reference);
                toast({ tone: "success", title: "Reference copied" });
              }}
              aria-label={`Copy reference ${reference}`}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-ink-200 px-3 text-sm font-bold text-ink-900 hover:bg-ink-100 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800"
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copy
            </button>
          </div>

          {/* A name and a reply time only when the server sent both (FR-8). */}
          {firstName && deadline && (
            <p className="mt-4 text-[0.975rem] leading-relaxed text-ink-800">
              {firstName} from our Dubai team will reply by {formatDeadline(deadline)}.
            </p>
          )}
          <p className="mt-3 text-[0.975rem] leading-relaxed text-ink-800">
            {outOfHours
              ? `We’re closed now. We reply after ${SLA.businessStart} ${SLA_TZ_LABEL}.`
              : whatsappConsent
                ? `We reply on WhatsApp, ${supportHoursLine()}.`
                : `We reply ${supportHoursLine()}.`}
          </p>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row">
            {/* Guests follow it on the tracker, which needs no sign-in (FR-43). */}
            <ButtonLink href={trackHref} size="lg">
              Track this inquiry
            </ButtonLink>
            <WhatsAppButton
              variant="outline"
              size="lg"
              context={{
                intent: "inquiry_followup",
                inquiryReference: reference,
                placement: "inquiry_confirmation",
              }}
              label={firstName ? `Message ${firstName} on WhatsApp` : "Message us on WhatsApp"}
            />
          </div>

          <section className="mt-6 border-t border-ink-200 pt-5" aria-labelledby="iq-asked">
            <h2 id="iq-asked" className="text-lg">
              What you asked for
            </h2>
            {!stored ? (
              <p className="mt-2 text-sm leading-relaxed text-ink-600">
                This tab has no copy of your trip. Track this inquiry to see the dates and guests you sent.
              </p>
            ) : stored.items.length > 0 ? (
              <ul className="mt-2 divide-y divide-ink-200">
                {stored.items.map((item) => (
                  <li key={item.id} className="py-2.5">
                    <p className="text-sm font-bold leading-snug text-ink-900">{item.title}</p>
                    <p className="text-xs text-ink-600 tnum">
                      {[formatDateKey(item.date), item.time, paxLabel(item.pax)].filter(Boolean).join(" · ")}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm leading-relaxed text-ink-600">
                {stored.flexible ? "Dates flexible" : formatDateKey(stored.date)} · {paxLabel(stored.pax)}. No
                specific activities yet, {firstName ?? "we"} will suggest a plan around your dates and group.
              </p>
            )}
          </section>

          <section className="mt-6 border-t border-ink-200 pt-5" aria-labelledby="iq-next">
            <h2 id="iq-next" className="mb-3 text-lg">
              What happens next
            </h2>
            <NextSteps agentName={firstName ?? undefined} />
          </section>
        </Card>

        {/* No heading over an empty list (FR-3). */}
        {crossSell.length > 0 && (
          <section className="mt-8">
            <h2 className="mb-4 text-xl">While you wait</h2>
            <div className="grid gap-4 sm:grid-cols-3">
              {crossSell.map((a, i) => (
                <ActivityCard key={a.slug} activity={a} layout="compact" position={i + 1} source="inquiry_confirmation" />
              ))}
            </div>
          </section>
        )}

        <p className="mt-8 text-sm">
          <Link href="/search" className="inline-flex min-h-11 items-center font-bold text-sun-700 underline underline-offset-2">
            Keep browsing
          </Link>
        </p>
      </div>
    </div>
  );
}
