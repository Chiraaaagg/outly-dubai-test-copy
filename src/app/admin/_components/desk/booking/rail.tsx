"use client";

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { Panel } from "@/app/admin/_components/ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { REFUND_STARTING_TEXT, type DeskFileView, type DeskPhase } from "@/server/staffdesk/contracts";
import { fmtDayTime, fmtMinor } from "../format";
import { refusalText } from "../home/reach";
import { SellStop } from "../sell-stop";
import { AnotherBooking } from "./another-booking";
import { ChangeRequestBlock } from "./change-request";
import { SameActivity } from "./client-history";
import { Delivery } from "./delivery";
import { replaceStep, wayBack, type NextStep } from "./next-step";
import { LinkPayment, QrPayment } from "./payment";
import { ApprovalChanges, ApprovalNote, Approved, NeedsApproval, Policy, PriceChanged, Terms, Total } from "./pieces";
import { Progress } from "./progress";
import { isBooked } from "./text";
import type { Runner } from "./use-desk-file";

export interface RailProps {
  panel: RefObject<HTMLDivElement | null>;
  view: DeskFileView;
  /** The server's phase, or "draft" while an edit is not saved yet. */
  phase: DeskPhase;
  now: number;
  /** The price check can still be used. */
  live: boolean;
  qr: ReactNode;
  runner: Runner;
  /** Codes and ticket emails: they never hold up the main button. */
  side: Runner;
  main: NextStep | null;
  second: NextStep | null;
  /** The main step is running, or starts by itself in a moment. */
  mainBusy: boolean;
  /** This manager's fresh check of the request is done. */
  rechecked: boolean;
  quiet: number | null;
  offline: boolean;
  onStep: (step: NextStep) => void;
  onReview: () => void;
  onCancelPayment: () => void;
  onCancelLink: () => void;
  onManual: (() => void) | null;
  /** Straight to the manual form with the refusal as the reason. */
  onRefusedToManual: () => void;
  onHandOver: () => void;
  /** Takes back the request, or asks before it withdraws an approval. */
  onWithdraw: () => void;
}

/** What staff may tell the client when nothing was booked, or nobody knows yet (plan 1.12). */
const SAY: Partial<Record<DeskPhase, string>> = {
  not_booked_released: "We couldn't book it. Your card wasn't charged; the hold will drop off.",
  not_booked_refunding: "We couldn't confirm it, so we've started your full refund.",
  attention: "We're checking your booking with the operator. You don't need to pay again.",
};

/** Staff recorded that TravelDesk returns nothing for the waiting cancellation. */
const recordedNothing = (view: DeskFileView) => view.cancelByHand && view.promisedRefund?.percent === 0;

/** The right side: total, terms and one main button. What it holds follows the stored state. */
export function Rail(props: RailProps) {
  const { panel, view, phase, runner, main, mainBusy, quiet, offline, onStep, onHandOver, onWithdraw } = props;
  const back = wayBack(view, phase);
  const handOver = view.can.handOver && phase !== "manual";
  const mainButton = main ? (
    <Button block size="lg" className="hidden lg:inline-flex" onClick={() => onStep(main)} disabled={main.disabled || runner.busy !== null} loading={mainBusy} loadingLabel={main.busy}>
      {main.label}
    </Button>
  ) : null;
  // The same words are already in the box above the button, or in the code field.
  const failure = runner.failure && runner.failure.message !== view.refusal?.text && !inCodeField(props) ? refusalText(runner.failure) : null;

  // The button on small screens is far from the message, so the message comes into view.
  const problem = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (failure) problem.current?.scrollIntoView({ block: "nearest" });
  }, [failure]);

  return (
    <div ref={panel} tabIndex={-1} role="region" aria-label="Price and payment" className="space-y-4 outline-none lg:sticky lg:top-5">
      <Panel className="space-y-4">
        <Body {...props} mainButton={mainButton} />
        {failure ? (
          <p ref={problem} role="alert" className="scroll-mt-20 scroll-mb-28 text-sm font-semibold text-[var(--color-danger)]">
            {failure}
          </p>
        ) : null}
        {offline ? (
          <p className="text-sm font-semibold text-[var(--color-warning)]">No connection to OUTLYY. This page may be out of date.</p>
        ) : quiet !== null ? (
          <p className="text-sm text-ink-700">
            No change for {quiet} minutes. {sentence(view.status.label.next)}
          </p>
        ) : null}
        {back || handOver ? (
          <div className="flex flex-wrap gap-x-3 border-t border-ink-200 pt-3">
            {back ? (
              <Button variant="ghost" size="sm" className="-ml-3 min-h-11" disabled={runner.busy !== null} loading={runner.busy === "withdraw"} loadingLabel={back.busy} onClick={onWithdraw}>
                {back.label}
              </Button>
            ) : null}
            {handOver ? (
              <Button variant="ghost" size="sm" className="-ml-3 min-h-11" disabled={runner.busy !== null} onClick={onHandOver}>
                Hand over to a colleague
              </Button>
            ) : null}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Only where this person can start a payment now. */
export function deliveryShown(view: DeskFileView, phase: DeskPhase): boolean {
  if (view.sellStop) return false;
  return phase === "approved" || (phase === "priced" && (!view.needsApproval || view.can.approve));
}

/** The client's code is asked for in its own field, so the refusal is shown there. */
function inCodeField({ runner, view, phase, live }: RailProps): boolean {
  const field = Boolean(view.client.email) && !view.delivery.emailChecked && view.delivery.choice !== "by_staff";
  return runner.failure?.code === "email_not_checked" && live && field && deliveryShown(view, phase);
}

function Body(props: RailProps & { mainButton: ReactNode }) {
  const { view, phase, now, runner, mainButton, qr, second, onStep } = props;
  const { payment, status } = view;
  // The server sends it for a booked activity, and after a cancellation while a request is still open.
  const change = view.change ? <ChangeRequestBlock slot={view.change} className="border-t border-ink-200 pt-4" /> : null;
  switch (phase) {
    case "draft":
    case "refused":
      return <BeforePrice {...props} />;
    case "priced":
    case "approval_requested":
    case "approved":
      return view.check ? <Priced {...props} /> : <BeforePrice {...props} />;
    case "awaiting":
      if (payment?.kind === "qr") return <QrPayment view={view} payment={payment} now={now} qr={qr} busy={runner.busy} mainButton={mainButton} onCancel={props.onCancelPayment} onManual={props.onManual} />;
      if (payment?.kind === "link") return <LinkPayment key={payment.linkId} view={view} payment={payment} now={now} busy={runner.busy} onCancel={props.onCancelLink} replace={replaceStep(view)} onReplace={onStep} />;
      return <Said view={view} />;
    case "link_ended":
      return (
        <>
          <h2 className="text-lg">The link has ended</h2>
          <p className="text-sm text-ink-700">
            {payment ? `Ended ${fmtDayTime(payment.expiresAt)}. ` : ""}Nothing was paid. The client sees &quot;This link has ended. Message us for a new one.&quot;
          </p>
          <div className="space-y-2">
            {mainButton}
            <SecondButton step={second} runner={runner} onStep={onStep} />
          </div>
          <p className="text-sm text-ink-600">Price and seats are checked again first.{view.sellStop ? "" : " After the check the client can also pay by QR."}</p>
        </>
      );
    case "link_changed":
      return <LinkChanged view={view} mainButton={mainButton} />;
    case "payment_ended":
      // While the page is still being closed nothing can be edited, and the server's words say to wait.
      if (!view.can.edit) return <Said view={view} />;
      return (
        <>
          <h2 className="text-lg">The payment time has ended</h2>
          <p className="text-sm text-ink-700">{payment ? `Ended ${fmtDayTime(payment.expiresAt)}. ` : ""}Nothing was paid.</p>
          {mainButton}
          {props.onManual ? (
            <Button block variant="outline" disabled={runner.busy !== null} onClick={props.onManual}>
              Client cannot pay by card
            </Button>
          ) : null}
          <p className="text-sm text-ink-600">Price and seats are checked again first.</p>
        </>
      );
    case "authorized":
    case "captured":
    case "external_wait":
    case "confirmed":
    case "ticket_ready":
      return (
        <>
          <Progress view={view} phase={phase} now={now} runner={props.side} mainButton={mainButton} />
          {isBooked(phase) ? <AnotherBooking client={view.client} /> : null}
          {change}
        </>
      );
    case "cancel_waiting":
      return (
        <>
          <Alert tone={status.label.tone === "warning" ? "warning" : "info"} title={status.label.text} action={<BookingPageLink href={view.bookingHref} />}>
            <p>{sentence(status.label.next)}</p>
            <Share view={view} />
            <p className="mt-1.5">
              You can tell the client: &quot;We&apos;re cancelling your booking with the operator.{" "}
              {recordedNothing(view)
                ? "They return nothing to us, so there is no refund."
                : view.cancelByHand
                  ? "You get back what they return to us, once they confirm it."
                  : "Your refund starts once they confirm it."}
              &quot;
            </p>
          </Alert>
          {change}
        </>
      );
    case "not_booked_released":
    case "not_booked_refunding":
    case "not_booked_refunded":
      return (
        <>
          <Alert tone={phase === "not_booked_refunded" ? "info" : "warning"} title={status.label.text}>
            <p>{sentence(status.label.next)}</p>
            {phase !== "not_booked_released" && payment && payment.refundMinor !== null ? (
              <p className="mt-1.5">
                Refund:{" "}
                <b className="tnum">
                  <PriceText text={fmtMinor(payment.refundMinor, payment.currency)} />
                </b>
              </p>
            ) : null}
            <Tell view={view} phase={phase} />
          </Alert>
          {change}
          {mainButton}
        </>
      );
    case "attention":
      return (
        <>
          <Alert
            tone="danger"
            title={status.label.text}
            action={<BookingPageLink href={view.bookingHref} />}
          >
            <p>{sentence(status.label.next)}</p>
            {view.cancelByHand ? <Share view={view} /> : null}
            <p className="mt-1.5 font-semibold">Do not book again and do not take another payment.</p>
            {view.cancelByHand ? (
              <p className="mt-1.5">
                You can tell the client: &quot;Your booking is cancelled.{" "}
                {recordedNothing(view)
                  ? "The operator returns nothing to us, so there is no refund."
                  : view.promisedRefund && !view.promisedRefund.upTo
                    ? "You get back what the operator returns to us."
                    : "Our team is checking if a refund is due."}
                &quot;
              </p>
            ) : null}
            <Tell view={view} phase={phase} />
          </Alert>
          {change}
        </>
      );
    case "manual":
      return (
        <Alert
          tone="info"
          title="Moved to the manual form"
          action={
            <Link href={`/admin/inquiries/${view.id}`} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
              Open the manual form
            </Link>
          }
        >
          A team lead, operations or an admin finishes it there. The Desk takes no payment for it.
        </Alert>
      );
  }
}

/** For a manager who can open it. */
function BookingPageLink({ href }: { href: string | null }) {
  if (!href) return null;
  return (
    <Link href={href} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
      Open the booking page
    </Link>
  );
}

/** What comes back for a cancellation made by hand: the recorded share, or the most it can be. */
function Share({ view }: { view: DeskFileView }) {
  const refund = view.promisedRefund;
  if (!refund) return null;
  if (recordedNothing(view)) return <p className="mt-1.5">TravelDesk returns nothing, so the client gets no refund.</p>;
  return (
    <p className="mt-1.5">
      {refund.upTo ? "The client gets what TravelDesk returns, at most" : "TravelDesk returns"} <b className="tnum">{refund.percent}%</b>
      {refund.refundMinor !== null ? (
        <>
          ,{" "}
          <b className="tnum">
            <PriceText text={fmtMinor(refund.refundMinor, refund.currency)} />
          </b>
        </>
      ) : null}
    </p>
  );
}

/** A cancelled booking has no ready words for the client here: what they agreed with staff is not known. One cancelled by hand has its own (`cancelByHand`). */
function Tell({ view, phase }: { view: DeskFileView; phase: DeskPhase }) {
  const { text } = view.status.label;
  const say = text === REFUND_STARTING_TEXT ? "Your booking is cancelled. We're starting your refund." : text.startsWith("Cancel") ? null : SAY[phase];
  if (!say) return null;
  return <p className="mt-1.5">You can tell the client: &quot;{say}&quot;</p>;
}

/** The server's own words, where the screen has nothing to add. */
function Said({ view }: { view: DeskFileView }) {
  return (
    <>
      <h2 className="text-lg">{view.status.label.text}</h2>
      <p className="text-sm text-ink-700">{sentence(view.status.label.next)}</p>
    </>
  );
}

/** The other way on, under the main button. */
function SecondButton({ step, runner, onStep }: { step: NextStep | null; runner: Runner; onStep: (step: NextStep) => void }) {
  if (!step) return null;
  return (
    <Button block variant="outline" disabled={step.disabled || runner.busy !== null} loading={runner.busy === step.kind} loadingLabel={step.busy} onClick={() => onStep(step)}>
      {step.label}
    </Button>
  );
}

function BeforePrice({ view, phase, now, live, runner, mainButton, onRefusedToManual }: RailProps & { mainButton: ReactNode }) {
  const refusal = phase === "refused" ? view.refusal : null;
  return (
    <>
      {view.check && !refusal ? (
        <Total check={view.check} now={now} live={live} />
      ) : (
        <div>
          <h2 className="text-lg">Total</h2>
          <p className="mt-1 text-ink-700">{refusal ? "No price to take." : "Not checked yet."}</p>
        </div>
      )}
      {refusal ? (
        <Alert tone="warning" role="alert" title={view.status.label.text}>
          <p>{refusal.text}</p>
          <p className="mt-1">{sentence(view.status.label.next)}</p>
        </Alert>
      ) : null}
      {mainButton}
      {refusal && view.can.moveToManual ? (
        <Button block variant="outline" disabled={runner.busy !== null} loading={runner.busy === "manual"} loadingLabel="Moving" onClick={onRefusedToManual}>
          Move to manual form
        </Button>
      ) : null}
      <p className="text-sm text-ink-600">{view.missing.length ? `Still needed: ${view.missing.join(", ")}.` : "Checks the price and seats with TravelDesk."}</p>
    </>
  );
}

function Priced({ view, phase, now, live, runner, side, mainButton, second, rechecked, onStep, onReview, onManual }: RailProps & { mainButton: ReactNode }) {
  const { approval, check } = view;
  if (!check) return null;
  const manager = view.can.approve;
  const asked = phase === "approval_requested" || phase === "approved";
  const changes = asked ? (approval?.changes ?? []) : [];
  const rechecking = runner.busy === "recheck";
  const selling = phase === "priced" || phase === "approved";
  return (
    <>
      {changes.length ? (
        <div className="space-y-3">
          <ApprovalChanges changes={changes} />
          {phase === "approval_requested" && manager ? (
            approval?.changeReviewed ? (
              <p className="text-sm font-semibold">Change reviewed.</p>
            ) : (
              <Button variant="outline" block disabled={runner.busy !== null || !rechecked} loading={runner.busy === "review"} loadingLabel="Saving" onClick={onReview}>
                I have reviewed the change
              </Button>
            )
          ) : null}
        </div>
      ) : view.previousTotalMinor !== null && view.previousTotalMinor !== check.totalMinor ? (
        <PriceChanged title="The price changed" from={fmtMinor(view.previousTotalMinor, check.currency)} to={fmtMinor(check.totalMinor, check.currency)} />
      ) : null}
      <SameActivity same={view.sameActivity} />
      <Total check={check} now={now} live={live || rechecking} />
      <Terms check={check} />
      <Policy check={check} cost={view.can.seeCosts ? view.cost : null} />
      {phase === "approval_requested" && approval ? <ApprovalNote approval={approval} manager={manager} rechecking={rechecking} ready={live && rechecked} /> : null}
      {phase === "approved" && approval ? <Approved approval={approval} pay={view.can.takePayment} link={view.can.sendLink} /> : null}
      {phase === "priced" && view.needsApproval && !view.sellStop ? <NeedsApproval manager={manager} link={view.can.sendLink} /> : null}
      {selling && view.sellStop ? <SellStop stop={view.sellStop} /> : null}
      {live && deliveryShown(view, phase) ? (
        <Delivery view={view} runner={side} payError={runner.failure?.code === "email_not_checked" ? runner.failure.message : null} onTyping={runner.clearFailure} />
      ) : null}
      <div className="space-y-2">
        {mainButton}
        <SecondButton step={second} runner={runner} onStep={onStep} />
        {selling && onManual ? (
          <Button block variant="ghost" disabled={runner.busy !== null} onClick={onManual}>
            Client cannot pay by card
          </Button>
        ) : null}
      </div>
    </>
  );
}

function LinkChanged({ view, mainButton }: { view: DeskFileView; mainButton: ReactNode }) {
  const { linkChange, payment, status } = view;
  const currency = payment?.currency ?? "AED";
  const to = linkChange?.toMinor ?? null;
  // No new total: it cannot be sold any more. The same total: a time or the terms moved.
  const gone = linkChange !== null && to === null;
  const moved = linkChange !== null && to !== null && to !== linkChange.fromMinor;
  const then = view.can.sendLink ? "send a new link" : "check the price again";
  return (
    <>
      {linkChange && to !== null && moved ? (
        <PriceChanged title="The price changed before the client paid" from={fmtMinor(linkChange.fromMinor, currency)} to={fmtMinor(to, currency)} />
      ) : (
        <Alert tone="warning" role="alert" title={gone ? status.label.text : "The booking terms changed before the client paid"}>
          {gone ? sentence(status.label.next) : "Check the price again to see the new terms."}
        </Alert>
      )}
      <p className="text-sm text-ink-700">
        No payment started. {gone ? `Change the date, time or guests, then ${then}.` : `Tell the client ${moved ? "the new price" : "what changed"}, then ${then}.`}
      </p>
      {mainButton}
    </>
  );
}
