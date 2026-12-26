"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import type { CancellationIneligibleReason, CancellationView } from "@/lib/customer-status";
import { OrderRequestError, requestCancellation } from "@/lib/api/order-status";
import { focusIfLost } from "./focus-if-lost";
import { DubaiTime } from "./status-timeline";
import { PriceText } from "../dirham-sign";
import { cancellationProgressText, formatMinor, ineligibleReasonText } from "./presenters";

/** How long the page may take to show an accepted request before the panel says so. */
const SENT_LATE_MS = 5_000;
const SENT_LATE_TEXT = "We have your request, but this page hasn't updated yet. You don't need to ask again.";

/**
 * One item's cancellation panel (doc 22 §23 B5, F51). What it offers is
 * exactly the server's `CancellationView`; it never computes eligibility.
 *
 *   eligible      the refund amount and deadline, then an explicit confirm
 *                 step before `POST …/cancellation { kind: "cancel" }`. A
 *                 client who asked our team before also reads that we have it;
 *   partial       the same for a partial refund step (doc 32): our team has
 *                 the operator cancel by hand, so it is worded as a request;
 *   not_eligible  the honest reason and, only when the server allows it, a
 *                 request to our team (`kind: "exception"`) that promises
 *                 nothing;
 *   requested     the request's progress in words.
 *
 * Built from the old booking-management sheet's confirm pattern and the
 * shared `Alert`/`Button`. Focus moves to the confirm question when it
 * opens and back to the trigger when it closes; a refused request is
 * announced with `role="alert"` and focus moves to the panel, which stays
 * when the refreshed view has no button any more.
 */
export function CancellationPanel({
  reference,
  orderItemId,
  view,
  itemTitle,
  onChanged,
}: {
  reference: string;
  orderItemId: string;
  view: CancellationView;
  itemTitle: string;
  /** Called after the server accepted or refused a request, so the page refreshes its status. */
  onChanged: () => void;
}) {
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  // An accepted request, by what the panel showed when it was sent. Until the page brings the new status the old offer stays hidden.
  const [sent, setSent] = useState<{ from: string | null } | null>(null);
  const [late, setLate] = useState(false);
  const [refusedReason, setRefusedReason] = useState<CancellationIneligibleReason | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLParagraphElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const progressRef = useRef<HTMLParagraphElement>(null);
  const onCheckAgain = useRef(false);
  const id = useId();

  const waiting = sent !== null && sent.from === requestOf(view);

  // After a request is accepted the buttons disappear; focus follows to the progress line. So it does when the new
  // status takes "Check again" away.
  useEffect(() => {
    if (waiting) progressRef.current?.focus();
    else if (onCheckAgain.current) {
      onCheckAgain.current = false;
      focusIfLost(progressRef.current ?? panelRef.current);
    }
  }, [waiting]);

  // The refresh failed, or answered from before the request: ask once more, then leave it to a button.
  useEffect(() => {
    if (!waiting || late) return;
    const timer = window.setTimeout(() => {
      setLate(true);
      onChanged();
    }, SENT_LATE_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, late, onChanged]);

  useEffect(() => {
    if (step === "confirm") confirmRef.current?.focus();
    if (step === "idle" && restoreFocus.current) {
      restoreFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [step]);

  const offer = !waiting && (view.kind === "eligible" || view.kind === "partial") ? view : null;
  const percent = view.kind === "partial" ? view.percent : 100;
  // The percent on screen when the question opened. If a refresh lowers it before the press, the server answers `step_passed`.
  const askedPercent = useRef(percent);

  const send = async (kind: "cancel" | "exception") => {
    setStep("sending");
    setProblem(null);
    setRefusedReason(null);
    try {
      const reply = await requestCancellation(reference, orderItemId, kind, kind === "cancel" ? askedPercent.current : undefined);
      if (reply.kind === "not_eligible") {
        setRefusedReason(reply.reason);
        setStep("idle");
        panelRef.current?.focus();
        onChanged();
        return;
      }
      if (reply.kind === "not_found") {
        setProblem("We can't change this booking from this page any more. Find your booking again to carry on.");
        setStep("idle");
        return;
      }
      setSent({ from: requestOf(view) });
      setLate(false);
      setStep("idle");
      onChanged();
    } catch (e) {
      const rateLimited = e instanceof OrderRequestError && e.kind === "rate_limited";
      setProblem(
        rateLimited
          ? "Too many attempts in a short time. Wait a few minutes, then try again. Nothing has changed on your booking."
          : "We couldn't send that just now. Nothing has changed on your booking. Check your connection and try again.",
      );
      setStep(kind === "cancel" ? "confirm" : "idle");
    }
  };

  if (view.kind === "none") return null;

  return (
    <div ref={panelRef} tabIndex={-1} className="space-y-3 outline-none" data-testid="cancellation-panel" data-cancellation={view.kind}>
      {/* "Ask again" only while there is something to ask for. */}
      {refusedReason && (refusedReason !== "step_passed" || offer) && (
        <div role="alert" className="text-sm font-semibold text-[var(--color-danger)]">
          {ineligibleReasonText(refusedReason)}
        </div>
      )}
      {problem && (
        <Alert tone="danger" title="That didn't go through">
          {problem}
        </Alert>
      )}

      {offer && (
        <>
          {offer.kind === "eligible" && offer.askedAt && (
            <div>
              <p className="text-sm leading-relaxed text-ink-700">{cancellationProgressText("exception_open", "exception")}</p>
              <p className="mt-1 text-xs text-ink-500">
                Request sent on <DubaiTime iso={offer.askedAt} />.
              </p>
            </div>
          )}
          {offer.kind === "partial" ? (
            <p className="text-sm leading-relaxed text-ink-700">
              You can ask to cancel this booking. The operator&apos;s terms give{" "}
              <strong className="font-bold text-ink-900">
                up to {offer.percent}% back, <PriceText text={formatMinor(offer.refundMinor, offer.currency)} />
              </strong>
              , if you ask before <DubaiTime iso={offer.untilUtc} className="font-semibold text-ink-900" />. Our team asks the operator to
              cancel. You get back the share the operator returns to us, which can be less, or nothing.
            </p>
          ) : (
            <p className="text-sm leading-relaxed text-ink-700">
              You can cancel this booking for a refund of{" "}
              <strong className="font-bold text-ink-900">
                <PriceText text={formatMinor(offer.refundMinor, offer.currency)} />
              </strong> until{" "}
              <DubaiTime iso={offer.untilUtc} className="font-semibold text-ink-900" />. The operator is asked to cancel first, and the
              refund starts once they confirm it.
            </p>
          )}
          {step === "idle" ? (
            <Button
              ref={triggerRef}
              variant="danger"
              size="md"
              onClick={() => {
                askedPercent.current = percent;
                setStep("confirm");
              }}
              aria-describedby={`${id}-item`}
            >
              {offer.kind === "partial" ? `Ask to cancel, up to ${offer.percent}% back` : "Cancel this booking"}
            </Button>
          ) : (
            <div className="rounded-[var(--radius-control)] border border-ink-200 bg-shell p-4" role="group" aria-labelledby={`${id}-confirm`} aria-describedby={offer.kind === "partial" ? `${id}-note` : undefined}>
              <p id={`${id}-confirm`} ref={confirmRef} tabIndex={-1} className="text-sm font-bold text-ink-900 outline-none">
                {offer.kind === "partial" ? (
                  <>
                    Ask to cancel {itemTitle}? You get back what the operator returns to us: at most {offer.percent}%,{" "}
                    <PriceText text={formatMinor(offer.refundMinor, offer.currency)} />.
                  </>
                ) : (
                  <>
                    Cancel {itemTitle}? You will get <PriceText text={formatMinor(offer.refundMinor, offer.currency)} /> back once the operator
                    confirms the cancellation.
                  </>
                )}
              </p>
              {offer.kind === "partial" && (
                <p id={`${id}-note`} className="mt-1 text-sm leading-relaxed text-ink-700">
                  Your refund waits until the operator confirms the cancellation and what it returns. If it returns nothing, there is no
                  refund. You cannot undo this request.
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="danger" size="md" loading={step === "sending"} loadingLabel={offer.kind === "partial" ? "Sending your request…" : "Sending your cancellation…"} onClick={() => void send("cancel")}>
                  {offer.kind === "partial" ? "Yes, ask to cancel" : "Yes, cancel this booking"}
                </Button>
                <Button
                  variant="outline"
                  size="md"
                  disabled={step === "sending"}
                  onClick={() => {
                    restoreFocus.current = true;
                    setStep("idle");
                  }}
                >
                  Keep my booking
                </Button>
              </div>
            </div>
          )}
          <span id={`${id}-item`} className="sr-only">
            {itemTitle}
          </span>
        </>
      )}

      {!waiting && view.kind === "not_eligible" && (
        <>
          <p className="text-sm leading-relaxed text-ink-700">{ineligibleReasonText(view.reason)}</p>
          {view.exceptionAllowed && (
            <div className="space-y-2">
              <p className="text-sm leading-relaxed text-ink-600">
                You can ask our team to look at it. This is a request, not a cancellation: the operator&apos;s terms still apply, and
                your booking stays as it is unless we tell you otherwise.
              </p>
              <Button variant="outline" size="md" loading={step === "sending"} loadingLabel="Sending your request…" onClick={() => void send("exception")}>
                Ask our team
              </Button>
            </div>
          )}
        </>
      )}

      {(waiting || view.kind === "requested") && (
        <div>
          <p ref={progressRef} tabIndex={-1} className="text-sm font-semibold leading-relaxed text-ink-900 outline-none">
            {!waiting && view.kind === "requested" ? <ProgressText view={view} /> : null}
            {waiting ? (late ? SENT_LATE_TEXT : "We have your request. This page is updating.") : null}
          </p>
          {waiting && late && (
            <Button
              variant="outline"
              size="md"
              className="mt-3"
              onFocus={() => (onCheckAgain.current = true)}
              onClick={() => {
                onCheckAgain.current = true;
                onChanged();
              }}
            >
              Check again
            </Button>
          )}
          {!waiting && view.kind === "requested" && (
            <p className="mt-1 text-xs text-ink-500">
              {view.requestKind === "exception" ? "Request sent on" : "Cancellation requested on"} <DubaiTime iso={view.requestedAt} />. Last update{" "}
              <DubaiTime iso={view.updatedAt} />.
            </p>
          )}
          {/* F51: the operator refused the cancellation under its policy. The customer may still ask our team; that promises nothing. */}
          {!waiting && view.kind === "requested" && view.requestKind === "supported" && view.status === "refused" && !view.noRefund && (
            <div className="mt-3 space-y-2">
              <p className="text-sm leading-relaxed text-ink-600">
                You can ask our team to look at it. This is a request, not a cancellation: the operator&apos;s terms still apply, and your
                booking stays as it is unless we tell you otherwise.
              </p>
              <Button variant="outline" size="md" loading={step === "sending"} loadingLabel="Sending your request…" onClick={() => void send("exception")}>
                Ask our team
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Which request the status shows. A request that reached the page always changes this. */
function requestOf(view: CancellationView): string | null {
  if (view.kind === "eligible" && view.askedAt) return `asked:${view.askedAt}`;
  return view.kind === "requested" ? `${view.requestKind}:${view.requestedAt}` : null;
}

/** The progress sentence, with a partial refund's amount shown as every other price. */
function ProgressText({ view }: { view: Extract<CancellationView, { kind: "requested" }> }) {
  const text = cancellationProgressText(view.status, view.requestKind, view.partial, view.noRefund, view.cancelled);
  const amount = view.partial?.refundMinor ? formatMinor(view.partial.refundMinor, view.partial.currency) : "";
  const at = amount ? text.indexOf(amount) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <PriceText text={amount} />
      {text.slice(at + amount.length)}
    </>
  );
}
