"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { closeChangeRequest } from "@/app/admin/_actions/change-requests";
import { Panel, StatusPill } from "@/app/admin/_components/ui";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Alert } from "@/components/ui/primitives";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { CHANGE_OUTCOMES, CHANGE_REASON_MAX, CHANGE_REFERENCE_MAX, OPERATOR_CHANGES_OFFERED, type ChangeOutcome, type ChangeRequestView, type ChangeSlot } from "@/server/staffdesk/after-sale-contracts";
import { fmtDayTime } from "../desk/format";
import { holdFocus, reach } from "../desk/home/reach";
import { failText, wantedText, whenAt } from "./change-text";

/**
 * A client's change request on the booking page, and the form that closes it (doc 34 section 3.3). `RequestDetails` and
 * `AnswerForm` are also used on the Desk file, by a manager who cannot open the Bookings page.
 *
 * Give every booked activity its panel, with or without a request: it draws nothing without one, and after the answer
 * it stays to say what was stored.
 */
export function ChangePanel({ slot, serverNow }: { slot: ChangeSlot; serverNow: number }) {
  const [answered, setAnswered] = useState<ChangeRequestView | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The form is gone after the answer, so the message takes the focus.
  useEffect(() => {
    if (answered) box.current?.focus();
  }, [answered]);

  // The page still shows the request as open until its fresh read arrives.
  const open = slot.open && slot.open.id !== answered?.id ? slot.open : null;
  if (!open && !answered?.closed) return null;
  return (
    <div id={`change-${slot.orderItemId}`} className="scroll-mt-20">
      <Panel title="Change request" sub={slot.what}>
        {open ? (
          <div className="space-y-4">
            <RequestDetails request={open} cancelledSince={slot.cancelledSince} serverNow={serverNow} />
            {slot.canAnswer ? <AnswerForm key={open.id} request={open} onBookingPage onClosed={setAnswered} /> : <p className="text-sm text-ink-700">A manager or operations closes this.</p>}
          </div>
        ) : answered?.closed ? (
          <div ref={box} tabIndex={-1} className="rounded-[var(--radius-control)] outline-none">
            <Alert tone="success" title={`Request closed: ${CHANGE_OUTCOMES[answered.closed.outcome]}`}>
              {answered.closed.reason || answered.closed.newReference ? <p className="break-words whitespace-pre-line">{answered.closed.reason ?? `New booking: ${answered.closed.newReference}`}</p> : null}
              <p>
                Closed by you at {whenAt(answered.closed.at)}.{answered.mine ? "" : ` ${answered.askedBy} sees the answer on the booking.`}
              </p>
            </Alert>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

/** What the client asked for, in full. Without `serverNow` the browser's clock decides "Late", once the page is there. */
export function RequestDetails({ request: r, cancelledSince, serverNow }: { request: ChangeRequestView; cancelledSince: boolean; serverNow?: number }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (serverNow === undefined) setNow(Date.now());
  }, [serverNow]);
  return (
    <div className="space-y-2 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{wantedText(r)}</span>
        {now !== undefined && Date.parse(r.answerBy) < now ? <StatusPill tone="danger">Late</StatusPill> : null}
      </p>
      <p className="max-w-prose text-base break-words whitespace-pre-line">{r.details}</p>
      <p className="text-ink-600">
        Asked by {r.askedBy}, {fmtDayTime(r.askedAt)}. Answer by {fmtDayTime(r.answerBy)}.
      </p>
      {cancelledSince ? <Alert tone="warning" title="This booking was cancelled since" /> : null}
    </div>
  );
}

const OUTCOMES: { value: ChangeOutcome; description: string }[] = [
  ...(OPERATOR_CHANGES_OFFERED ? [{ value: "changed" as const, description: "The operator changed the booking and confirmed it in writing." }] : []),
  { value: "rebooked", description: "The old booking was cancelled, and a new one was sold." },
  { value: "refused", description: "Nothing changes." },
  { value: "withdrawn", description: "Nothing changes." },
];

/** Closes the record, and nothing else. What was typed stays after a refusal. */
export function AnswerForm({ request, onBookingPage = false, onClosed }: { request: ChangeRequestView; onBookingPage?: boolean; onClosed: (closed: ChangeRequestView) => void }) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<ChangeOutcome | "">("");
  const [newReference, setNewReference] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // A ref, not state: the second press of a double press comes before the next render.
  const lock = useRef(false);
  const noReason = outcome === "refused" && !reason.trim();

  const save = async () => {
    setTried(true);
    setProblem(null);
    if (!outcome) return form.current?.querySelector<HTMLElement>("[role=radio]")?.focus();
    if (noReason) return form.current?.querySelector("textarea")?.focus();
    if (lock.current) return;
    lock.current = true;
    const giveBackFocus = holdFocus();
    setSaving(true);
    const result = await reach(() =>
      closeChangeRequest({
        id: request.id,
        outcome,
        reason: outcome === "refused" ? reason.trim() : undefined,
        newReference: outcome === "rebooked" ? newReference.trim() || undefined : undefined,
      }),
    );
    lock.current = false;
    setSaving(false);
    if (!result.ok) {
      setProblem(failText(result, "The request was not closed."));
      return giveBackFocus();
    }
    onClosed(result.data);
    router.refresh();
  };

  return (
    <form
      ref={form}
      noValidate
      className="max-w-xl space-y-4 border-t border-ink-200 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-ink-700">This closes the record only. It does not cancel, rebook or refund anything.{onBookingPage ? " Do that first with the buttons on this page." : ""}</p>
      <div>
        <RadioCardGroup label="Outcome" value={outcome} onValueChange={(v) => setOutcome(v as ChangeOutcome)}>
          {OUTCOMES.map((o) => (
            <RadioCard key={o.value} value={o.value} label={CHANGE_OUTCOMES[o.value]} description={o.description} />
          ))}
        </RadioCardGroup>
        {tried && !outcome ? (
          <p role="alert" className="mt-2 text-sm font-semibold text-[var(--color-danger)]">
            Choose the outcome.
          </p>
        ) : null}
      </div>
      {outcome === "rebooked" ? <Field label="New booking reference" value={newReference} onValueChange={setNewReference} maxLength={CHANGE_REFERENCE_MAX} autoComplete="off" /> : null}
      {outcome === "refused" ? (
        <Field as="textarea" label="Reason to tell the client" required rows={3} maxLength={CHANGE_REASON_MAX} value={reason} onValueChange={setReason} error={tried && noReason ? "Write the reason." : undefined} />
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm font-semibold text-[var(--color-danger)]">
          {problem}
        </p>
      ) : null}
      <Button type="submit" className="max-sm:w-full" loading={saving} loadingLabel="Closing">
        Close request
      </Button>
    </form>
  );
}
