"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode, type RefObject } from "react";
import { fmtDayTime, fmtMinor } from "@/app/admin/_components/desk/format";
import { reach } from "@/app/admin/_components/desk/home/reach";
import { focusIfLost } from "@/components/commerce/order-status/focus-if-lost";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/shadcn/alert-dialog";
import { partialRefundMinor } from "@/lib/refund-steps";
import type { Currency } from "@/lib/types";
import type { OrderOpsDetail, RefundShare } from "@/server/services/ops-queue.service";
import {
  approveResolutionAction,
  cancelDeskBookingAction,
  checkManualCancelAction,
  deliberateReadAction,
  recordReturnedAction,
  refuseManualCancelAction,
  requestRefetchAction,
  requestResolutionAction,
  type CancelDeskBookingResult,
  type DeliberateReadResult,
  type ManualCancelResult,
  type RefetchResult,
  type ResolutionActionResult,
} from "../../../_actions/bookings";
import { INPUT_CLASS } from "../../../_components/ui";
import { isFinalRefusal, isLast, percentToShow, recordAnswered, refundNowText, stillTrue, wholePercent, type RequestState, type Turned } from "./answers";

/**
 * Staff actions on the order detail (doc 22 §23 B5, R-B4-5), as small forms
 * built on the console's `INPUT_CLASS`, the shared `Button` and the
 * feedback pattern of the TravelDesk booking controls (`booking-controls.tsx`).
 * The server actions check every permission again; these forms only render
 * for staff the page already found allowed.
 */

const OUTCOME_TEXT: Record<string, string> = {
  no_source: "No ticket source is configured on this deployment, so nothing was read.",
  busy: "Another read of this booking is running. Try again in a few minutes.",
};

const REFUSED_TEXT: Record<string, string> = {
  forbidden: "Your role may not do this.",
  same_person: "A second person must approve this.",
  expired: "This request has expired; ask again.",
  step_up_required: "The code was not accepted; wait for a new one.",
  not_flagged: "This row is not flagged any more.",
  holds_money_step: "This flag holds an automatic payment or booking step, so it cannot be cleared from the console.",
  holds_resend: "This flag stops an automatic resend, so it cannot be cleared from the console.",
  late_acceptance_hold: "The operator accepted this booking late; its hold stays until recovery or our team resolves it with the operator.",
  no_order: "This row has no order.",
  closed: "This request is already closed.",
  not_open_exception: "This is not an open exception request.",
  not_open_manual_request: "This request is not waiting for TravelDesk any more.",
  not_refund_failed: "This request has no failed refund to close any more.",
  refund_not_shown_at_provider: "The payment provider does not show this item refunded.",
  no_refund_not_settled: "This is only for a payment that does not match our payment account, or one with money already back. Record 0 again: that closes it, or says what it waits for.",
  record_changed: "What TravelDesk returns was changed since this page was loaded. Reload the page and look again.",
  supplier_shows_booked: "TravelDesk still shows it booked. Use TravelDesk refused instead.",
  supplier_shows_cancelled: "TravelDesk shows it cancelled. The booking is marked cancelled and the request stays open. No refund starts until someone records what TravelDesk returns.",
  supplier_read_failed: "TravelDesk could not be read just now. Try again in a few minutes.",
  supplier_busy: "Another TravelDesk request is running. Try again in a minute.",
  payment_open: "TravelDesk shows it cancelled, but the payment of this order is not finished. Try again later.",
};

/**
 * The submit button of these forms. It is never `disabled` while its form
 * runs: that would drop the keyboard focus to the page body. It says it is
 * busy instead, and a second press, or Enter in a field, sends nothing.
 */
function SubmitButton({ pending, pendingLabel, children, ...rest }: Pick<ComponentProps<typeof Button>, "size" | "variant" | "disabled" | "children"> & { pending: boolean; pendingLabel: string }) {
  return (
    <Button {...rest} type="submit" aria-disabled={pending || undefined} onClick={(e) => pending && e.preventDefault()} className={pending ? "cursor-default opacity-55 active:scale-100" : undefined}>
      {pending ? pendingLabel : children}
    </Button>
  );
}

function Problem({ result }: { result: { ok: false; message: string; fields?: Record<string, string> } }) {
  const field = result.fields ? Object.values(result.fields)[0] : undefined;
  return (
    <p className="text-xs font-semibold text-[var(--color-danger)]" role="alert">
      {field ?? result.message}
    </p>
  );
}

function ResolutionFeedback({ result }: { result: ResolutionActionResult | null }) {
  if (!result) return null;
  if (!result.ok) return <Problem result={result} />;
  const r = result.data;
  if (r.status === "pending")
    return (
      <p className="text-2xs font-semibold text-[var(--color-warning)]" role="status">
        Waiting for a second approver. Nothing has changed yet: another administrator must approve it with their own code within 30 minutes.
      </p>
    );
  // Not closed, but for the best reason: the cancellation the client asked for has happened.
  if (r.status === "refused" && r.reason === "supplier_shows_cancelled")
    return (
      <p className="text-xs font-semibold text-[var(--color-success)]" role="status">
        {REFUSED_TEXT[r.reason]}
      </p>
    );
  if (r.status === "refused")
    return (
      <p className="text-xs font-semibold text-[var(--color-danger)]" role="alert">
        Refused: {REFUSED_TEXT[r.reason] ?? r.reason}
      </p>
    );
  return (
    <p className="text-2xs font-semibold text-[var(--color-success)]" role="status">
      Done. The change is recorded in the audit log.
    </p>
  );
}

/**
 * Sends a form without React emptying it afterwards, so a refusal keeps what
 * was typed and chosen. Only the authenticator code goes: it works once. The
 * form keeps its `action` as well, for a press before the page is ready.
 */
function keepTyped(send: (fd: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const code = e.currentTarget.elements.namedItem("totpCode");
    if (code instanceof HTMLInputElement) code.value = "";
    startTransition(() => send(fd));
  };
}

function CodeField({ id }: { id: string }) {
  return (
    <label htmlFor={id} className="block text-xs font-semibold text-ink-800">
      Authenticator code
      <input
        id={id}
        name="totpCode"
        required
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        placeholder="123456"
        className={`${INPUT_CLASS} mt-1 min-h-10 w-32 font-mono text-sm font-normal tracking-widest`}
      />
    </label>
  );
}

function EvidenceField({ id, max, inputRef }: { id: string; max: number; inputRef?: RefObject<HTMLInputElement | null> }) {
  return (
    <label htmlFor={id} className="block text-xs font-semibold text-ink-800">
      Evidence reference
      <input ref={inputRef} id={id} name="evidence" required minLength={3} maxLength={max} placeholder="Ticket or call reference" className={`${INPUT_CLASS} mt-1 min-h-10 text-sm font-normal`} />
      <span className="mt-1 block text-2xs font-normal text-ink-500">A reference only, no customer details. Only a keyed hash of it is kept.</span>
    </label>
  );
}

export function DeliberateReadForm({ supplierBookingId, reference }: { supplierBookingId: string; reference: string }) {
  const [result, action, pending] = useActionState<DeliberateReadResult | null, FormData>(deliberateReadAction, null);
  return (
    <form action={action} className="space-y-1.5">
      <input type="hidden" name="supplierBookingId" value={supplierBookingId} />
      <input type="hidden" name="reference" value={reference} />
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Reading…">
        Read tickets from the operator
      </SubmitButton>
      <p className="text-2xs text-ink-500">One read of this booking&apos;s tickets. Audited.</p>
      {result && !result.ok && <Problem result={result} />}
      {result?.ok && (
        <p className="text-2xs font-semibold text-ink-700" role="status">
          {OUTCOME_TEXT[result.data.outcome] ?? `Read finished: ${result.data.outcome.replace(/_/g, " ")}.`}
        </p>
      )}
    </form>
  );
}

export function RefetchForm({ documentId, reference, reasons }: { documentId: string; reference: string; reasons: { value: string; label: string }[] }) {
  const [result, action, pending] = useActionState<RefetchResult | null, FormData>(requestRefetchAction, null);
  const id = `refetch-${documentId}`;
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="reference" value={reference} />
      <label htmlFor={id} className="text-xs font-semibold text-ink-800">
        Reason
        <select id={id} name="reason" required className={`${INPUT_CLASS} mt-1 min-h-10 text-sm font-normal`}>
          {reasons.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Asking…">
        Request a fresh copy
      </SubmitButton>
      {result && !result.ok && <Problem result={result} />}
      {result?.ok && (
        <p className="text-2xs font-semibold text-[var(--color-success)]" role="status">
          Requested. The current copy stays available until the new one replaces it.
        </p>
      )}
    </form>
  );
}

export function ClearAttentionForm({
  target,
  targetId,
  reference,
  reasons,
  evidenceMax,
}: {
  target: string;
  targetId: string;
  reference: string;
  reasons: { value: string; label: string }[];
  evidenceMax: number;
}) {
  const [result, action, pending] = useActionState<ResolutionActionResult | null, FormData>(requestResolutionAction, null);
  const id = `clear-${targetId}`;
  return (
    <form action={action} onSubmit={keepTyped(action)} className="space-y-2 rounded-[var(--radius-control)] border border-ink-200 p-3">
      <p className="text-xs font-semibold text-ink-800">Clear this attention flag</p>
      <input type="hidden" name="action" value="clear_attention" />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="targetId" value={targetId} />
      <input type="hidden" name="reference" value={reference} />
      <label htmlFor={`${id}-reason`} className="block text-xs font-semibold text-ink-800">
        Reason
        <select id={`${id}-reason`} name="reasonCode" required className={`${INPUT_CLASS} mt-1 min-h-10 text-sm font-normal`}>
          {reasons.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      <EvidenceField id={`${id}-evidence`} max={evidenceMax} />
      <CodeField id={`${id}-code`} />
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Sending…">
        Clear flag
      </SubmitButton>
      <ResolutionFeedback result={result} />
    </form>
  );
}

export function CloseExceptionForm({ targetId, reference, evidenceMax }: { targetId: string; reference: string; evidenceMax: number }) {
  const [result, action, pending] = useActionState<ResolutionActionResult | null, FormData>(requestResolutionAction, null);
  const id = `close-${targetId}`;
  return (
    <form action={action} onSubmit={keepTyped(action)} className="space-y-2 rounded-[var(--radius-control)] border border-ink-200 p-3">
      <p className="text-xs font-semibold text-ink-800">Close this exception request</p>
      <p className="text-2xs text-ink-500">No refund is made from here. Closing only records how the request was handled.</p>
      <input type="hidden" name="action" value="close_exception" />
      <input type="hidden" name="targetId" value={targetId} />
      <input type="hidden" name="reference" value={reference} />
      <fieldset className="space-y-1">
        <legend className="text-xs font-semibold text-ink-800">Outcome</legend>
        <label className="flex items-center gap-2 text-xs text-ink-800">
          <input type="radio" name="outcome" value="declined" defaultChecked /> Declined
        </label>
        <label className="flex items-center gap-2 text-xs text-ink-800">
          <input type="radio" name="outcome" value="handled_offline" /> Handled offline
        </label>
      </fieldset>
      <EvidenceField id={`${id}-evidence`} max={evidenceMax} />
      <CodeField id={`${id}-code`} />
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Sending…">
        Close request
      </SubmitButton>
      <ResolutionFeedback result={result} />
    </form>
  );
}

/**
 * R-B5-2: close a failed refund once the provider shows the item refunded another way. Moves no money. `share`: what is due for
 * one made by hand. When that is recorded as nothing, the same step ends the request as cancelled with no refund.
 */
export function CloseRefundFailedForm({ targetId, reference, evidenceMax, share }: { targetId: string; reference: string; evidenceMax: number; share: RefundShare | null }) {
  const [result, action, pending] = useActionState<ResolutionActionResult | null, FormData>(requestResolutionAction, null);
  const id = `close-refund-${targetId}`;
  const due = refundNowText(share);
  const nothing = share?.recorded === true && share.percent === 0;
  return (
    <form action={action} onSubmit={keepTyped(action)} className="space-y-2 rounded-[var(--radius-control)] border border-ink-200 p-3">
      <p className="text-xs font-semibold text-ink-800">{nothing ? "Close this request with no refund" : "Close this failed refund"}</p>
      {due && (
        <p className="text-sm font-semibold text-ink-900">
          {due}
          {!nothing && " Money that already went back counts too."}
        </p>
      )}
      {nothing ? (
        <p className="text-2xs text-ink-500">
          This ends the request as cancelled with no refund. No money moves. Use it when recording 0 did not close the request, because this payment does not match our
          payment account or money already went back on it. Check the provider&apos;s dashboard first, and give its reference.
        </p>
      ) : (
        <p className="text-2xs text-ink-500">
          Only when the payment provider already shows this item refunded (for example from its dashboard). No refund is made from here; the request is refused if
          the provider&apos;s refunded total does not cover what this client is owed. When this payment does not match our payment account, that total cannot be read: check the
          provider&apos;s dashboard first, refund it there if it is not refunded, and give its reference.
        </p>
      )}
      <input type="hidden" name="action" value="close_refund_failed" />
      <input type="hidden" name="targetId" value={targetId} />
      <input type="hidden" name="reference" value={reference} />
      <input type="hidden" name="outcome" value={nothing ? "no_refund_due" : "refunded_at_provider"} />
      <EvidenceField id={`${id}-evidence`} max={evidenceMax} />
      <CodeField id={`${id}-code`} />
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Sending…">
        {nothing ? "Close with no refund" : "Close as refunded at the provider"}
      </SubmitButton>
      <ResolutionFeedback result={result} />
    </form>
  );
}

/**
 * Doc 32: end a hand cancellation that TravelDesk never answers clearly. The
 * booking stands and nothing is refunded. `open`: the request still waits. The
 * page keeps this mounted after that, so the answer stays when the form goes.
 */
export function CloseManualRequestForm({ targetId, reference, evidenceMax, open }: { targetId: string; reference: string; evidenceMax: number; open: boolean }) {
  const [result, action, pending] = useActionState<ResolutionActionResult | null, FormData>(requestResolutionAction, null);
  const answer = useRef<HTMLDivElement>(null);
  const id = `close-manual-${targetId}`;
  const formGone = !open && result !== null;

  useEffect(() => {
    if (formGone) focusIfLost(answer.current);
  }, [formGone]);

  if (!open)
    return result ? (
      <div ref={answer} tabIndex={-1} className="outline-none">
        <ResolutionFeedback result={result} />
      </div>
    ) : null;
  return (
    <form action={action} onSubmit={keepTyped(action)} className="space-y-2 rounded-[var(--radius-control)] border border-ink-200 p-3">
      <p className="text-xs font-semibold text-ink-800">Close this cancellation request</p>
      <p className="text-2xs text-ink-500">
        Only when TravelDesk gives no clear answer here and their team told you how the booking stands. TravelDesk is checked once more before it closes. If it
        shows the booking cancelled, the request stays open and the client gets what TravelDesk returns. Otherwise the booking stays as it is and nothing is refunded.
      </p>
      <input type="hidden" name="action" value="close_manual_request" />
      <input type="hidden" name="targetId" value={targetId} />
      <input type="hidden" name="reference" value={reference} />
      <input type="hidden" name="outcome" value="no_clear_answer" />
      <EvidenceField id={`${id}-evidence`} max={evidenceMax} />
      <CodeField id={`${id}-code`} />
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Sending…">
        Close without a refund
      </SubmitButton>
      <ResolutionFeedback result={result} />
    </form>
  );
}

export function ApproveResolutionForm({ approvalId, reference }: { approvalId: string; reference: string }) {
  const [result, action, pending] = useActionState<ResolutionActionResult | null, FormData>(approveResolutionAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="approvalId" value={approvalId} />
      <input type="hidden" name="reference" value={reference} />
      <CodeField id={`approve-${approvalId}`} />
      <SubmitButton size="sm" variant="secondary" pending={pending} pendingLabel="Approving…">
        Approve
      </SubmitButton>
      <div className="basis-full">
        <ResolutionFeedback result={result} />
      </div>
    </form>
  );
}

type StaffCancellation = OrderOpsDetail["items"][number]["staffCancellation"];
/** `recorded`: what TravelDesk returns is recorded, so the panel below says what is left. */
type OpenRequest = { id: string; status: string; manual: boolean; recorded?: boolean };

/** How far a request is, as the staff messages tell it: waiting for our team, being sent to TravelDesk, or its own status. */
function phaseOf(r: OpenRequest): string {
  if (r.manual && r.status === "requested") return "by_hand";
  return ["requested", "cancelling", "cancel_unverified"].includes(r.status) ? "sending" : r.status;
}

/**
 * Cancelling one item sold on the Desk (doc 31 §2.7). What shows follows
 * `staffCancellation` alone: a cancel with its refund, a request to a manager,
 * the reason it cannot be done, or nothing. The page keeps this mounted for
 * every Desk item, so the answer stays after the offer is gone. A repeated
 * press is safe: the service answers with the request that is already open.
 *
 * Inside a refund step (doc 32) TravelDesk operations cancel it by hand, and
 * the client gets back what TravelDesk returns, at most the step's percent.
 * The form sends the percent it shows, and the service refuses when another
 * one is due by then. A client who asked our team in an earlier step keeps
 * that step's percent as the most. For one who asked while it was free, the
 * most is 100%, also made by hand.
 *
 * `request`: the item's open request now. The answer of a cancel stands only
 * while that request is where the answer left it: "ask TravelDesk" must not
 * stay once they refused or cancelled, and a refused one can be asked again.
 *
 * The page refreshes by itself. For someone who saw the cancel on its way, the
 * status line stays and says how it went on: it needs our team, or TravelDesk
 * refused. Its place in the page holds the focus. Once a share is recorded, the
 * panel below has the newer answer, so this line is empty.
 */
export function StaffCancelForm({ orderId, orderItemId, reference, booking, offer, request }: { orderId: string; orderItemId: string; reference: string; booking: string; offer: StaffCancellation; request: OpenRequest | null }) {
  const [result, action, pending] = useActionState<CancelDeskBookingResult | null, FormData>((prev, fd) => reach(() => cancelDeskBookingAction(prev, fd)), null);
  const [open, setOpen] = useState(false);
  const answer = useRef<HTMLParagraphElement>(null);
  const asked = result?.ok ? result.data.request : null;
  const phase = request && phaseOf(request);
  const done = asked !== null && request?.id === asked.id && phase === phaseOf(asked);
  const [sent, setSent] = useState(false);
  if (phase === "sending" && !sent) setSent(true);
  const following = sent || asked !== null;

  useEffect(() => {
    if (!done) return;
    setOpen(false);
    // The pressed button is gone, and after the refresh its dialog too: the answer takes the focus.
    answer.current?.focus();
  }, [done]);

  if (!offer && !following) return null;

  const hidden = (kind: "cancel" | "exception") => (
    <>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="orderItemId" value={orderItemId} />
      <input type="hidden" name="reference" value={reference} />
      <input type="hidden" name="kind" value={kind} />
    </>
  );
  const byHand = offer?.allowed === true && offer.byHand;
  // Nothing left to do here, for example after a refusal: the status line says it, so it is not said twice.
  const over = following && !done && offer?.allowed === false && !offer.canAskManager ? offer.message : null;
  const message = phase === "by_hand" && request?.recorded ? "" : done && result?.ok ? result.data.message : phase === "by_hand" && following ? "This cancellation now needs our team. The next step is below." : (over ?? "");
  const refund = offer?.allowed ? fmtMinor(Number(offer.refundMinor), offer.currency as Currency) : null;

  return (
    <div className="space-y-2">
      {offer?.allowed && (
        <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
          {!done && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <AlertDialogTrigger
                render={
                  <Button type="button" size="sm" variant="danger">
                    Cancel booking
                  </Button>
                }
              />
              <p className="text-sm text-ink-700">
                {byHand ? `Up to ${offer.percent}% back` : "Free cancellation"}
                {offer.fixedByClient ? ", fixed when the client asked our team" : `${byHand ? " if asked before" : " until"} ${fmtDayTime(offer.untilUtc)}`}. {byHand ? "At most" : "Refund"} {refund}.
              </p>
              {byHand && <p className="basis-full text-2xs text-ink-500">First press Cancel booking to open the request. Then ask TravelDesk operations to cancel it by hand, and what share they return.</p>}
            </div>
          )}
          <AlertDialogContent finalFocus={done ? answer : undefined}>
            <AlertDialogHeader>
              <AlertDialogTitle>Cancel this booking?</AlertDialogTitle>
              <AlertDialogDescription>
                {booking}, order {reference}.{" "}
                {byHand
                  ? `Ask TravelDesk operations to cancel it by hand. The client gets back the share TravelDesk returns to us, at most ${refund}. If TravelDesk returns nothing, nothing is refunded.`
                  : `The booking is cancelled with TravelDesk and ${refund} is refunded to the client.`}{" "}
                This cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <form action={action} className="grid gap-3">
              {hidden("cancel")}
              <input type="hidden" name="expectedPercent" value={offer.percent} />
              {result && !result.ok && <Problem result={result} />}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>Keep booking</AlertDialogCancel>
                <SubmitButton variant="danger" pending={pending} pendingLabel="Cancelling…">
                  Cancel booking
                </SubmitButton>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {offer && !offer.allowed && !done && !over && (
        <>
          <p className="text-sm text-ink-700">{offer.message}</p>
          {offer.canAskManager && (
            <form action={action} className="space-y-1.5">
              {hidden("exception")}
              <SubmitButton size="sm" variant="outline" pending={pending} pendingLabel="Sending…">
                Send to a manager
              </SubmitButton>
              <p className="text-2xs text-ink-500">Asks a manager to decide. Nothing is cancelled or refunded by this.</p>
            </form>
          )}
          {result && !result.ok && <Problem result={result} />}
        </>
      )}

      <p ref={answer} tabIndex={-1} role="status" className="text-sm font-semibold text-ink-900 outline-none">
        {message}
      </p>
    </div>
  );
}

type ManualCancellation = OrderOpsDetail["items"][number]["manualCancellation"];

/** An answer of the panel, with the request it was asked about. `since`: how many states of it the page had shown when the button was pressed. */
type PanelAnswer = Turned<ManualCancelResult> & { about: string; since: number };

/** What was typed, waiting for the yes in the dialog. */
type ReturnDraft = { percent: string; evidence: string };

/**
 * "TravelDesk returns N%" (owner's rule, 26 December 2026): the client gets
 * back that share and no more, so no refund starts without it. The dialog says
 * the amount first: once the booking is cancelled, a wrong number is paid.
 */
function RecordReturnForm({ request, max, record, recording, result, busy, evidenceMax, hidden, answer }: {
  request: NonNullable<ManualCancellation>;
  max: number;
  record: (fd: FormData) => void;
  recording: boolean;
  result: ManualCancelResult | null;
  busy: boolean;
  evidenceMax: number;
  hidden: ReactNode;
  answer: RefObject<HTMLParagraphElement | null>;
}) {
  const [draft, setDraft] = useState<ReturnDraft | null>(null);
  // A refusal is about the values that were sent, not about corrected ones.
  const [sent, setSent] = useState<ReturnDraft | null>(null);
  const id = `returned-${request.requestId}`;
  const evidence = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (result?.ok || isFinalRefusal(result)) setDraft(null);
  }, [result]);

  // A refresh can bring another recorded share, also a colleague's. The field shows it, unless someone typed in it.
  const prefilled = request.returnedPercent === null ? "" : String(request.returnedPercent);
  const field = useRef<HTMLInputElement>(null);
  const shown = useRef(prefilled);
  const seenResult = useRef(result);
  useEffect(() => {
    // Saved, so it is not typed text any more: left there it would stop the page from refreshing itself.
    const saved = result !== seenResult.current && result?.ok === true;
    if (saved && evidence.current) evidence.current.value = "";
    if (field.current) {
      const next = percentToShow({ value: field.current.value, shown: shown.current, recorded: prefilled, saved });
      if (next !== field.current.value) field.current.value = next;
    }
    seenResult.current = result;
    shown.current = prefilled;
  }, [result, prefilled]);

  const ask = (fd: FormData) => {
    // Nothing sent from this dialog yet: leaving it goes back to the form, also after an earlier record.
    setSent(null);
    setDraft({ percent: String(fd.get("percent") ?? "").trim(), evidence: String(fd.get("evidence") ?? "") });
  };
  const percent = draft && wholePercent(draft.percent, max);
  const amount = percent && request.payableMinor ? fmtMinor(Number(partialRefundMinor(BigInt(request.payableMinor), percent)), request.currency as Currency) : null;
  return (
    <>
      <form
        action={ask}
        // The typed values stay: the dialog can be left to correct them.
        onSubmit={(e) => {
          e.preventDefault();
          ask(new FormData(e.currentTarget));
        }}
        className="space-y-2 rounded-[var(--radius-control)] border border-ink-200 p-3"
      >
        <label htmlFor={`${id}-percent`} className="block text-xs font-semibold text-ink-800">
          TravelDesk returns (%)
          <input
            id={`${id}-percent`}
            name="percent"
            type="number"
            inputMode="numeric"
            required
            min={0}
            max={max}
            step={1}
            ref={field}
            defaultValue={request.returnedPercent ?? undefined}
            data-prefilled={prefilled}
            className={`${INPUT_CLASS} mt-1 min-h-10 w-32 text-sm font-normal`}
          />
          <span className="mt-1 block text-2xs font-normal text-ink-500">The share of the booking TravelDesk gives back, 0 to {max}. Enter 0 if they return nothing.</span>
        </label>
        <EvidenceField id={`${id}-evidence`} max={evidenceMax} inputRef={evidence} />
        <SubmitButton size="sm" variant="secondary" pending={recording} pendingLabel="Recording…" disabled={busy}>
          Record
        </SubmitButton>
      </form>
      <AlertDialog open={draft !== null} onOpenChange={(next) => !next && !recording && setDraft(null)}>
        <AlertDialogContent finalFocus={recordAnswered(result, sent) ? answer : undefined}>
          <AlertDialogHeader>
            <AlertDialogTitle>Record what TravelDesk returns?</AlertDialogTitle>
            <AlertDialogDescription>
              {draft && percent === null
                ? `Enter a whole number from 0 to ${max}.`
                : percent === 0
                ? `TravelDesk returns nothing. The client gets no refund, and ${request.refundRefused ? "this request closes if the payment provider shows that no money went back" : request.supplierCancelled ? "this request closes" : "the booking is cancelled once TravelDesk shows it so"}.`
                : `TravelDesk returns ${draft?.percent ?? ""}%. ${amount ? `The client gets ${amount} back. ` : ""}${request.refundRefused ? "No refund starts by itself: it is made at the payment provider." : "You can change this until the refund starts."}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            action={(fd) => {
              setSent(draft);
              record(fd);
            }}
            className="grid gap-3"
          >
            {hidden}
            <input type="hidden" name="percent" value={draft?.percent ?? ""} />
            <input type="hidden" name="evidence" value={draft?.evidence ?? ""} />
            {result && !result.ok && !recording && sent === draft && <Problem result={result} />}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={recording}>Go back</AlertDialogCancel>
              <SubmitButton pending={recording} pendingLabel="Recording…">
                Record
              </SubmitButton>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * An open cancellation TravelDesk operations make by hand (doc 32), on any
 * order: the most the client can get, what to do first, what TravelDesk
 * returns, and the ways it ends. Mounted for every item, like
 * `StaffCancelForm`, so the answer stays after the request is closed.
 * `mayAct`: this person may cancel and refund.
 *
 * `latestId`: the item's newest request, open or closed. An answer is shown
 * only while it is about that one: "the booking stays" must not stand beside
 * a new cancellation.
 *
 * `request.late`: TravelDesk is known to have cancelled it already. Nobody has
 * to ask them to cancel, and they did not refuse; what they return and the
 * check are left.
 *
 * What they return can be recorded before and after the check, and changed
 * until the refund starts. The refund waits for both. `request.refundRefused`:
 * no refund was opened and none will be, so staff refund at the payment
 * provider, and only the record can still be corrected here.
 *
 * `state`: what the page shows of that newest request. A saved answer goes, with
 * no announcement, once the request is no longer in a state it speaks of.
 *
 * Three buttons can answer. Only the newest answer is shown. One that was
 * refused for good is said here too, also when the refresh took its form or the
 * whole request away.
 */
export function ManualCancelPanel({ orderId, reference, booking, request, latestId, state, mayAct, evidenceMax }: { orderId: string; reference: string; booking: string; request: ManualCancellation; latestId: string | null; state: RequestState | null; mayAct: boolean; evidenceMax: number }) {
  const turns = useRef(0);
  // Every state of the request this page has shown, oldest first.
  const [states, setStates] = useState([state]);
  const shownNow = states.at(-1);
  if (shownNow?.status !== state?.status || shownNow?.returned !== state?.returned) setStates([...states, state]);
  const shownCount = useRef(states.length);
  useEffect(() => {
    shownCount.current = states.length;
  }, [states]);
  const turned = async (fd: FormData, call: () => Promise<ManualCancelResult>): Promise<PanelAnswer> => {
    const since = shownCount.current;
    const result = await reach(call);
    return { ...result, turn: ++turns.current, about: String(fd.get("requestId")), since };
  };
  const [checked, check, checking] = useActionState<PanelAnswer | null, FormData>((prev, fd) => turned(fd, () => checkManualCancelAction(prev, fd)), null);
  const [recorded, record, recording] = useActionState<PanelAnswer | null, FormData>((prev, fd) => turned(fd, () => recordReturnedAction(prev, fd)), null);
  const [refused, refuse, refusing] = useActionState<PanelAnswer | null, FormData>((prev, fd) => turned(fd, () => refuseManualCancelAction(prev, fd)), null);
  // The request whose refusal is being confirmed: the dialog never stays open for a newer one.
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const answer = useRef<HTMLParagraphElement>(null);
  const refusal = refused?.ok && refused.data.requestId === latestId ? refused.data : null;
  const found = checked?.ok && checked.data.requestId === latestId ? checked.data : null;
  const noted = recorded?.ok && recorded.data.requestId === latestId ? recorded.data : null;
  const newest = isLast(refused, [checked, recorded]) ? refused : isLast(recorded, [checked, refused]) ? recorded : checked;
  // "TravelDesk refused" has its answers in its dialog for as long as that is there. After that only a final one is said here.
  const inDialog = newest === refused && mayAct && request !== null && !request.supplierCancelled && !request.late && refused?.about === request.requestId;
  const stopped = newest && !newest.ok && isFinalRefusal(newest) && !inDialog ? newest : null;
  const closed = refusal !== null;
  const ended = found?.ended === true;
  // After a check that ended the wait, the refresh takes the pressed button away.
  const buttonsGone = ended && (!request || request.supplierCancelled);

  useEffect(() => {
    if (!closed) return;
    setAskedFor(null);
    // The pressed button and its dialog are gone after the refresh: the answer takes the focus.
    answer.current?.focus();
  }, [closed]);

  useEffect(() => {
    // Its dialog is closed: the answer takes the focus, as above. After the dialog's own return of the focus, which can point at a button that is gone.
    if (noted || stopped) queueMicrotask(() => answer.current?.focus());
  }, [noted, stopped]);

  useEffect(() => {
    if (buttonsGone) focusIfLost(answer.current);
  }, [buttonsGone]);

  // A refresh that brings this request, or changes what is left to do, can take the focused button away. Never on the first load.
  const step = request && `${request.requestId} ${request.late} ${request.supplierCancelled}`;
  const seen = useRef(step);
  useEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    if (step) focusIfLost(panel.current, { preventScroll: true });
  }, [step]);

  if (!request && !closed && !ended && !noted && !stopped) return null;

  const amount = request?.maxMinor ? fmtMinor(Number(request.maxMinor), request.currency as Currency) : null;
  const max = amount && request?.percent ? request.percent : null;
  const returned = request?.returnedPercent ?? null;
  const gets = request?.returnedMinor && returned ? fmtMinor(Number(request.returnedMinor), request.currency as Currency) : null;
  const hidden = request && (
    <>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="requestId" value={request.requestId} />
      <input type="hidden" name="reference" value={reference} />
    </>
  );
  const which = request?.supplierRef ? `booking ${request.supplierRef}` : "this booking";
  const what = request && `${which} by hand${request.stepUntilUtc ? `, before ${fmtDayTime(request.stepUntilUtc)}` : ""}`;
  // "Still booked" says nothing any more once the request ended another way, for example closed below.
  const waiting = request !== null && !request.supplierCancelled;
  const checkedLast = isLast(checked, [recorded, refused]);
  // The client may have asked again in the meantime: then the refusal is not about the request on the screen.
  const stoppedText = stopped && (latestId && stopped.about !== latestId ? "Nothing changed. That request is closed. This is a newer one." : stopped.message);
  const saved = isLast(refused, [checked, recorded]) ? refusal : isLast(recorded, [checked, refused]) ? noted : checkedLast && (ended || waiting) ? found : null;
  // Only the words go. The line stays in place, so a focus on it is not lost.
  const message = (stopped ? stoppedText : saved && newest && stillTrue(states.slice(newest.since - 1), saved.speaksOf) ? saved.message : null) ?? "";
  const recordText = returned === null ? null : returned === 0 ? "Recorded: TravelDesk returns nothing, so the client gets no refund." : `Recorded: TravelDesk returns ${returned}%${gets ? `, so the client gets ${gets}` : ""}.`;

  return (
    <div ref={panel} tabIndex={-1} className="space-y-2 outline-none">
      {request && (
        <>
          <p className="text-sm font-semibold text-ink-900">
            {max ? `Cancellation asked. The client gets what TravelDesk returns, at most ${max}%, ${amount}.` : "Cancellation asked. The most the client can get cannot be read. Send this to a manager."}
          </p>
          {request.supplierCancelled ? (
            <p className="text-sm text-ink-700">
              TravelDesk shows it cancelled.{" "}
              {!max
                ? "No refund is made until a manager handles it."
                : request.refundRefused && returned === 0
                  ? `${recordText} This request is still open. ${mayAct ? "Record 0 again to close it. If it stays open, have it closed with no refund under Cancellation and refunds. If the share is wrong, record the right one." : "Tell a manager or our operations team."}`
                : request.refundRefused
                  ? `${recordText ?? "Nobody recorded what TravelDesk returns."} The refund was not made here and does not start by itself. ${mayAct ? "Is the recorded share wrong or missing? Record the right one before anybody refunds at the payment provider." : "Tell a manager or our operations team if that share is wrong or missing."}`
                : recordText
                  ? `${recordText} ${returned === 0 ? "The request closes by itself." : "The refund starts by itself."}`
                  : `No refund starts until someone records what TravelDesk returns.${mayAct ? "" : " Tell a manager or our operations team."}`}
            </p>
          ) : (
            <p className="text-sm text-ink-700">
              {recordText && `${recordText} `}
              {!max
                ? "No refund is made until a manager handles it."
                : request.late
                ? `TravelDesk has already cancelled ${which}. ${
                    mayAct
                      ? recordText
                        ? "Press Check with TravelDesk."
                        : "Record what TravelDesk returns, then press Check with TravelDesk."
                      : "Tell a manager or our operations team. They record what TravelDesk returns, and check it here."
                  }`
                : mayAct
                  ? recordText
                    ? `When TravelDesk operations say they cancelled ${which}, press Check with TravelDesk. No refund starts before that.`
                    : `First ask TravelDesk operations what share they return, and to cancel ${what}. If it is less than ${max}%, ask the client before TravelDesk cancels. Record the share here, then press Check with TravelDesk. No refund starts before both.`
                  : `Tell a manager or our operations team. They ask TravelDesk what share it returns, and to cancel ${what}. They record and check it here. No refund starts before both.`}
            </p>
          )}
          {mayAct && max !== null && (
            <RecordReturnForm
              key={request.requestId}
              request={request}
              max={max}
              record={record}
              recording={recording}
              result={recorded}
              busy={checking || refusing}
              evidenceMax={evidenceMax}
              hidden={hidden}
              answer={answer}
            />
          )}
          {!request.supplierCancelled && (
            <>
              {mayAct && (
                <div className="flex flex-wrap items-center gap-2">
                  <form action={check}>
                    {hidden}
                    <SubmitButton size="sm" variant="secondary" pending={checking} pendingLabel="Checking…" disabled={refusing}>
                      Check with TravelDesk
                    </SubmitButton>
                  </form>
                  {!request.late && (
                    <AlertDialog key={request.requestId} open={askedFor === request.requestId} onOpenChange={(next) => !refusing && setAskedFor(next ? request.requestId : null)}>
                      <AlertDialogTrigger
                        render={
                          <Button type="button" size="sm" variant="outline" disabled={checking}>
                            TravelDesk refused
                          </Button>
                        }
                      />
                      <AlertDialogContent finalFocus={closed ? answer : undefined}>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Did TravelDesk refuse to cancel?</AlertDialogTitle>
                          <AlertDialogDescription>
                            {booking}, order {reference}. We check with TravelDesk first. If it is still booked there, the booking stays confirmed, nothing is refunded and the client sees that it could not be cancelled. This cannot be undone.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <form action={refuse} className="grid gap-3">
                          {hidden}
                          {refused && !refused.ok && refused.about === request.requestId && <Problem result={refused} />}
                          <AlertDialogFooter>
                            <AlertDialogCancel disabled={refusing}>Go back</AlertDialogCancel>
                            <SubmitButton variant="danger" pending={refusing} pendingLabel="Saving…">
                              Yes, they refused
                            </SubmitButton>
                          </AlertDialogFooter>
                        </form>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                </div>
              )}
              {checkedLast && checked && !checked.ok && !stopped && <Problem result={checked} />}
            </>
          )}
        </>
      )}
      <p ref={answer} tabIndex={-1} role="status" className="text-sm font-semibold text-ink-900 outline-none">
        {message}
      </p>
    </div>
  );
}
