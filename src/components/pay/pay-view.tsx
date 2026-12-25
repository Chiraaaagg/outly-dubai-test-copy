"use client";

import type { ReactNode, Ref } from "react";
import { Check, Circle, Clock } from "lucide-react";
import { CheckoutSummary } from "@/components/checkout/checkout-summary";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import type { PayLinkSummary, PayLinkView } from "@/lib/pay-link";
import { cn } from "@/lib/utils";
import { canPay, dubaiDayTime, payStateText } from "./pay-state";
import type { PayReturn } from "./pay-token";

/** The payment page for one answer of the server. Shows no phone number, no full email and no ticket. */
export interface PayViewProps {
  view: PayLinkView;
  returned: PayReturn | null;
  /** The press is on its way: the button is shut until it is answered. */
  busy: boolean;
  /** Why the last press started no payment. */
  notice: string | null;
  onPay: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
  buttonRef?: Ref<HTMLButtonElement>;
  /** The optional email code, shown last. */
  email?: ReactNode;
}

export function PayView({ view, returned, busy, notice, onPay, headingRef, buttonRef, email }: PayViewProps) {
  const { state, summary } = view;

  if (summary && canPay(state, returned)) {
    return (
      <>
        <PayHeading ref={headingRef}>{summary.activity}</PayHeading>
        <Facts rows={[["Date", summary.when], ["Guests", summary.guests], ["Option", summary.option], ["Sold by", summary.seller]]} />
        <Total summary={summary} />
        {summary.strict ? (
          <Alert tone="warning" className="mt-4" title={summary.cancellation}>
            Please check the date and time before you pay.
          </Alert>
        ) : (
          <p className="mt-4 font-semibold">{summary.cancellation}</p>
        )}
        {state === "paying" ? (
          <Alert className="mt-4" title="Your payment page is still open">
            If you haven&apos;t paid yet, continue below. If you have, you don&apos;t need to pay again.
          </Alert>
        ) : null}
        <p className="mt-3 text-sm text-ink-700">
          Pay before {dubaiDayTime(summary.payBefore)}, Dubai time. No seats are held until you pay.
        </p>
        <p className="mt-3 text-sm text-ink-700">
          By continuing you accept the <TermsLink href="/terms">booking terms</TermsLink> and{" "}
          <TermsLink href="/cancellation-policy">cancellation terms</TermsLink>. You then have about 10 minutes to pay.
        </p>
        {notice ? <Alert tone="warning" role="alert" className="mt-4" title={notice} /> : null}
        <Button ref={buttonRef} block size="lg" className="mt-4" loading={busy} loadingLabel="Checking price and seats" onClick={onPay}>
          Continue to payment
        </Button>
        {email}
      </>
    );
  }

  // `open` always has a summary (isPayLinkView), so what is left has a text of its own.
  const text = payStateText({ ...view, state: state === "open" ? "unavailable" : state });
  const moving = state === "paying" || state === "paid" || state === "booked" || state === "ticket_ready";
  return (
    <>
      <PayHeading ref={headingRef}>{text.title}</PayHeading>
      <p className="mt-2 text-ink-700">{text.body}</p>
      {state === "paid" || state === "booked" || state === "ticket_ready" ? <PaySteps state={state} /> : null}
      {summary ? (
        <Facts rows={[["Booking", view.reference ?? ""], ["Activity", summary.activity], ["Date", summary.when], ["Guests", summary.guests]]} />
      ) : null}
      {moving ? email : null}
      {moving && state !== "paying" ? <p className="mt-4 text-sm text-ink-600">You can close this page. You don&apos;t need to pay again.</p> : null}
    </>
  );
}

export function PayHeading({ children, ref }: { children: ReactNode; ref?: Ref<HTMLHeadingElement> }) {
  return (
    <h1 ref={ref} tabIndex={-1} className="text-[1.75rem] leading-tight break-words outline-none">
      {children}
    </h1>
  );
}

/** The server's total is the one that is charged, so rows that don't add up to it are left out. */
function Total({ summary }: { summary: PayLinkSummary }) {
  const [first, ...rest] = summary.lines;
  const addsUp = summary.lines.reduce((sum, line) => sum + line.amountMinor, 0) === summary.totalMinor;
  const rows = first && addsUp;
  return (
    <CheckoutSummary
      className="mt-4"
      currency={summary.currency}
      subtotalLabel={rows ? first.label : summary.guests}
      subtotal={rows ? first.amountMinor : summary.totalMinor}
      lines={rows ? rest.map((line, i) => ({ id: String(i), label: line.label, amount: line.amountMinor })) : []}
      totalLabel="Total, VAT included"
    />
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="mt-4 divide-y divide-ink-200 border-y border-ink-200 text-[0.95rem]">
      {rows
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <div key={label} className="flex justify-between gap-6 py-2.5">
            <dt className="shrink-0 text-ink-600">{label}</dt>
            <dd className="min-w-0 text-right font-semibold break-words tnum">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** A new tab, so the payment page stays where it is. The padding makes the touch area 44px. */
function TermsLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="relative font-semibold underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

const STEPS = [
  { title: "Payment approved", wait: "" },
  { title: "Booking confirmed", wait: "Confirming with the operator" },
  { title: "Ticket ready", wait: "Preparing your ticket" },
];
const STEPS_DONE = { paid: 1, booked: 2, ticket_ready: 3 } as const;

/** Each step says its state in words; the disc and its colour only repeat it. */
function PaySteps({ state }: { state: keyof typeof STEPS_DONE }) {
  const done = STEPS_DONE[state];
  return (
    <ol className="mt-5 space-y-4 rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4">
      {STEPS.map((step, i) => {
        const now = i === done;
        return (
          <li key={step.title} className="flex gap-3" aria-current={now ? "step" : undefined}>
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
                i < done
                  ? "bg-[var(--color-success-bg)] text-[var(--color-success)]"
                  : now
                    ? "bg-[var(--color-info-bg)] text-[var(--color-info)]"
                    : "bg-ink-100 text-ink-500",
              )}
            >
              {i < done ? <Check className="size-3.5" /> : now ? <Clock className="size-3.5" /> : <Circle className="size-3" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-ink-900">
                {step.title}
                <span className="font-normal text-ink-600">: {i < done ? "done" : now ? "in progress" : "not yet"}</span>
              </p>
              {now ? <p className="text-sm text-ink-700">{step.wait}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
