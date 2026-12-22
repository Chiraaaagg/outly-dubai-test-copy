"use client";

import Link from "next/link";
import { Clock, MessageCircle, ShieldCheck } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/primitives";
import { Scene } from "@/components/ui/scene";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { PriceText } from "@/components/commerce/dirham-sign";
import { CONFIRM_FIRST, formatDeadline, supportHoursLine } from "@/lib/inquiry";
import { HOW_BOOKING_WORKS } from "@/lib/claims";
import {
  STAGES,
  inquiryStageSentence,
  inquiryStatusLabel,
  inquiryStatusTone,
  isClosedStatus,
  stageIndex,
} from "@/lib/inquiry-stages";
import type { Agent, Currency, InquiryStatus, Money, PaxCount } from "@/lib/types";
import { cn, formatDateKey, paxLabel, priceIn } from "@/lib/utils";

/**
 * Inquiry-mode UI primitives shared across ADP, cart, form and confirmation.
 *
 * Every element here traces back to one sentence (pivot §3.1): "We confirm
 * with the operator before you pay — so you never get a voucher that fails at
 * the gate." The pieces exist to answer the four new objections (§3.4) at the
 * exact point each one fires.
 */

/* ---------------------------------------------------------------------------
 * "Why can't I just book?" — one line beside the CTA
 * ------------------------------------------------------------------------ */

export function ConfirmFirstNote({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <p
      className={cn(
        "flex items-start gap-1.5 text-xs leading-relaxed text-ink-600",
        compact && "text-xs",
        className,
      )}
    >
      <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-lagoon-500" aria-hidden="true" />
      <span>{CONFIRM_FIRST}</span>
    </p>
  );
}

/* ---------------------------------------------------------------------------
 * "When will you reply?" — the support hours only, the same line in and out
 * of hours. No reply-time figure (frontend review 140, FR-15, D-1).
 * ------------------------------------------------------------------------ */

export function ResponsePromise({
  className,
  prefix = "Free to enquire",
}: {
  className?: string;
  prefix?: string;
}) {
  return (
    <p className={cn("flex items-center gap-1.5 text-xs font-semibold text-ink-700", className)}>
      <Clock className="h-3.5 w-3.5 shrink-0 text-sun-500" aria-hidden="true" />
      {`${prefix} · we reply ${supportHoursLine()}`}
    </p>
  );
}

/* ---------------------------------------------------------------------------
 * The person handling an inquiry, as the server returned them.
 * Adapted from the 21st.dev "Profile Card" (@waleedkibhen/profile-card) —
 * avatar, name, role, activity line, single action — rebuilt on OUTLYY tokens
 * with an initials avatar until real photos exist.
 *
 * Frontend review 140, FR-8: no "online" dot (nothing tells us anyone is
 * online), and the "Will message you by" line only when the caller passes a
 * deadline that came from the server.
 * ------------------------------------------------------------------------ */

export function AgentCard({
  agent,
  deadline,
  className,
}: {
  agent: Agent;
  deadline?: Date;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3.5 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-sun-100 font-display text-base font-bold text-sun-700"
      >
        {agent.initials}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[0.95rem] font-bold leading-tight text-ink-900">{agent.name}</p>
        <p className="text-xs text-ink-600">
          {agent.role} · {agent.languages.join(", ")}
        </p>
        {deadline && (
          <p className="mt-1 flex items-center gap-1.5 text-xs font-bold text-[var(--color-success)]">
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Will message you by {formatDeadline(deadline)}
          </p>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * How booking works — 3 numbered steps + connector + CTA.
 * Adapted from 21st.dev "How It Works Steps" (@ln-dev7/how-it-works-09):
 * numbered circles, a horizontal connector line, typography does the work.
 * Steps are the owner's instant-first wording from `HOW_BOOKING_WORKS`
 * (owner decisions 2026-12-02, change 1).
 * ------------------------------------------------------------------------ */

export function HowItWorks({
  className,
  compact,
  cta = true,
}: {
  className?: string;
  compact?: boolean;
  cta?: boolean;
}) {
  return (
    <section
      className={cn("rounded-[var(--radius-tile)] border border-ink-200 bg-paper", compact ? "p-5" : "p-6 sm:p-8", className)}
      aria-labelledby="how-it-works"
    >
      <div className={cn("mb-5 text-center", compact && "mb-4")}>
        <h2 id="how-it-works" className={compact ? "text-xl" : "text-2xl sm:text-[1.75rem]"}>
          How booking works
        </h2>
      </div>

      <ol className="relative grid gap-6 sm:grid-cols-3 sm:gap-4">
        {/* Connector, behind the circles on sm+ */}
        <span
          aria-hidden="true"
          className="absolute left-[16.6%] right-[16.6%] top-5 hidden h-px bg-ink-200 sm:block"
        />
        {HOW_BOOKING_WORKS.map((step, i) => (
          <li key={step.lead} className="relative flex gap-3 sm:flex-col sm:items-center sm:text-center">
            <span className="relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-ink-900 bg-paper font-display text-sm font-extrabold text-ink-900">
              {i + 1}
            </span>
            <p className="text-sm leading-relaxed text-ink-600">
              <strong className="font-bold text-ink-900">{step.lead}</strong>
              {step.rest ? ` ${step.rest}` : null}
            </p>
          </li>
        ))}
      </ol>

      {cta && (
        <div className="mt-6 flex flex-col items-center gap-2">
          <ButtonLink href="/search" size="lg">
            Plan my Dubai trip
          </ButtonLink>
        </div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------------------
 * What happens next — a plain ordered list for the confirmation page.
 *
 * Frontend review 140, FR-8 and P16: nothing is marked done or ticked, no
 * step claims a message was sent, and the first step states a fact ("We
 * received your inquiry."). A first name appears only when the server named
 * the assignee. The support hours and any reply time are said once, in the
 * confirmation's summary block, not here.
 * ------------------------------------------------------------------------ */

export function NextSteps({
  agentName,
  className,
}: {
  /** First name of the assignee, only when the server response named one. */
  agentName?: string;
  /**
   * Kept so existing callers compile; no longer read. The reply time and the
   * channel are stated in the confirmation's summary block (P16).
   */
  deadline?: Date;
  /** Kept so existing callers compile; no longer read (see `deadline`). */
  whatsappConsent?: boolean;
  className?: string;
}) {
  const steps = [
    "We received your inquiry.",
    agentName ? `${agentName} checks with the operator.` : "We check with the operator.",
    "You get one total price.",
    "You pay only if you’re happy.",
  ];

  return (
    <ol className={cn("list-decimal space-y-2 pl-5 text-[0.975rem] leading-relaxed text-ink-800 marker:font-bold marker:text-ink-900", className)}>
      {steps.map((step) => (
        <li key={step} className="pl-1">
          {step}
        </li>
      ))}
    </ol>
  );
}

/* ---------------------------------------------------------------------------
 * Customer inquiry status — shared by /account, /account/inquiries and the
 * guest tracker at /inquiry/track so one status never reads differently on
 * two pages.
 *
 * The 4-stage progress track is the already-adapted 21st.dev "Order History"
 * (@kavikatiyar/order-history) pattern: a horizontal set of stages from
 * placed to delivered with the current one highlighted. Stage definitions
 * live in `src/lib/inquiry-stages.ts` (pure, server-safe).
 * ------------------------------------------------------------------------ */

export function InquiryStatusBadge({
  status,
  size = "sm",
}: {
  status: InquiryStatus;
  size?: "sm" | "md";
}) {
  return (
    <Badge tone={inquiryStatusTone(status)} size={size}>
      {inquiryStatusLabel(status)}
    </Badge>
  );
}

/** The stage sentence lives in `lib/inquiry-stages.ts`, shared with the account row; re-exported for existing imports. */
export { inquiryStageSentence };

export function InquiryTrack({ status, className }: { status: InquiryStatus; className?: string }) {
  const current = stageIndex(status);
  return (
    <div className={className}>
      <p className="text-sm font-semibold text-ink-900">{inquiryStageSentence(status)}</p>
      {/* The bar repeats the sentence for sighted readers; the sentence carries it for everyone. */}
      <div aria-hidden="true" className="mt-2 grid grid-cols-4 gap-1">
        {STAGES.map((s, i) => (
          <span
            key={s.id}
            className={cn("block h-1.5 rounded-full", i <= current ? "bg-[var(--color-success)]" : "bg-ink-200")}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The fields a customer inquiry card needs. Structural on purpose: both the
 * `InquiryLookupResult` returned by `lookupInquiry` and the server's
 * `customerService.listInquiries` projection satisfy it without adapters.
 */
export interface CustomerInquiryLike {
  reference: string;
  status: InquiryStatus;
  currency: Currency;
  indicativeTotal: Money;
  datesFlexible: boolean;
  travelDateFrom?: string;
  pax?: PaxCount;
  agent?: Agent;
  slaDueAt?: string;
  firstResponseAt?: string;
  convertedOrderReference?: string;
  items: Array<{
    id: string;
    title: string;
    image?: string;
    date?: string;
    time?: string;
    pax?: PaxCount;
    indicativeTotal?: Money;
    confirmedTotal?: Money;
  }>;
}

/**
 * One inquiry, customer view: status pill, reference, what was asked for,
 * the 4-stage track, the named agent with a concrete deadline while the
 * first reply is still owed, and the WhatsApp follow-up carrying the
 * reference (intent `inquiry_followup`). `detailed` adds the item list — the
 * tracker shows it, the account list keeps rows short.
 */
export function CustomerInquiryCard({
  inquiry,
  placement,
  detailed,
  className,
}: {
  inquiry: CustomerInquiryLike;
  placement: string;
  detailed?: boolean;
  className?: string;
}) {
  const closed = isClosedStatus(inquiry.status);
  const first = inquiry.items[0];
  const extra = inquiry.items.length - 1;
  const agentFirstName = inquiry.agent?.name.split(" ")[0];

  // Only promise a time while the first reply is still owed and the deadline is ahead of us.
  const due = inquiry.slaDueAt ? new Date(inquiry.slaDueAt) : undefined;
  const deadline =
    due && !inquiry.firstResponseAt && !closed && due.getTime() > Date.now() ? due : undefined;

  const when = inquiry.datesFlexible
    ? "dates flexible"
    : inquiry.travelDateFrom
      ? formatDateKey(inquiry.travelDateFrom)
      : "";

  return (
    <Card className={cn("p-4 sm:p-5", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <InquiryStatusBadge status={inquiry.status} />
            <span className="text-xs font-bold tnum text-ink-500">{inquiry.reference}</span>
            {(when || inquiry.pax) && (
              <span className="text-xs text-ink-500">
                {when ? `· ${when}` : ""}
                {inquiry.pax ? ` · ${paxLabel(inquiry.pax)}` : ""}
              </span>
            )}
          </div>
          <h3 className="mt-1.5 text-[1.02rem] leading-snug text-ink-900">
            {first ? first.title : "Trip planning request"}
            {extra > 0 && (
              <span className="font-sans text-sm font-semibold text-ink-500"> + {extra} more</span>
            )}
          </h3>
          <p className="mt-0.5 text-sm text-ink-600">
            Indicative <PriceText text={priceIn(inquiry.indicativeTotal, inquiry.currency)} />
            {inquiry.convertedOrderReference && (
              <>
                {" "}
                · booking <span className="font-bold tnum text-ink-900">{inquiry.convertedOrderReference}</span>
              </>
            )}
          </p>
        </div>
        {first?.image && (
          <span className="hidden h-16 w-20 shrink-0 overflow-hidden rounded-lg sm:block">
            <Scene src={first.image} alt="" />
          </span>
        )}
      </div>

      {!closed && <InquiryTrack status={inquiry.status} className="mt-4" />}

      {inquiry.agent && !closed && (
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <AgentCard agent={inquiry.agent} deadline={deadline} className="flex-1 border-0 bg-shell p-3" />
          <WhatsAppButton
            size="md"
            context={{ intent: "inquiry_followup", inquiryReference: inquiry.reference, placement }}
            label={detailed ? `Message ${agentFirstName} on WhatsApp` : `Message ${agentFirstName}`}
          />
        </div>
      )}

      {!inquiry.agent && !closed && (
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-ink-600">
            Not yet assigned, the next free specialist picks it up.
          </p>
          <WhatsAppButton
            size="md"
            context={{ intent: "inquiry_followup", inquiryReference: inquiry.reference, placement }}
            label="Message us on WhatsApp"
          />
        </div>
      )}

      {detailed && inquiry.items.length > 0 && (
        <ul className="mt-4 divide-y divide-ink-200 border-t border-ink-200">
          {inquiry.items.map((item) => (
            <li key={item.id} className="flex gap-3 py-3">
              {item.image && (
                <span className="h-14 w-16 shrink-0 overflow-hidden rounded-lg">
                  <Scene src={item.image} alt="" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold leading-snug text-ink-900">{item.title}</p>
                <p className="text-xs text-ink-500">
                  {[item.date ? formatDateKey(item.date) : null, item.time, item.pax ? paxLabel(item.pax) : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              {(item.confirmedTotal ?? item.indicativeTotal) && (
                <p className="shrink-0 text-right text-sm font-bold tnum">
                  <PriceText text={priceIn((item.confirmedTotal ?? item.indicativeTotal) as Money, inquiry.currency)} />
                  {item.confirmedTotal && (
                    <span className="block text-xs font-semibold text-[var(--color-success)]">confirmed</span>
                  )}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------------------
 * Indicative price note — "Will the price change?" (§3.4)
 * ------------------------------------------------------------------------ */

export function IndicativePriceNote({ className }: { className?: string }) {
  return (
    <p className={cn("text-xs leading-relaxed text-ink-600", className)}>
      We confirm your final price before you pay.{" "}
      <Link href="/faq#inquiry" className="-mx-2 px-2 -my-1.5 py-1.5 font-bold text-sun-700 underline underline-offset-2">
        How it works
      </Link>
    </p>
  );
}
