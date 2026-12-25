"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { CHANGE_OUTCOMES, type ChangeRequestView, type ChangeSlot } from "@/server/staffdesk/after-sale-contracts";
import { AnswerForm, RequestDetails } from "../../bookings/change-panel";
import { whenAt } from "../../bookings/change-text";
import { fmtDayTime } from "../format";
import { ChangeSheet } from "./change-sheet";

/**
 * "Client asks for a change" for one booked activity (doc 34 section 3.3), on the Desk file and, per activity, on the
 * booking page. A manager who cannot open the Bookings page answers here, with the same form.
 */
export function ChangeRequestBlock({ slot, className }: { slot: ChangeSlot; className?: string }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  // What this person just saved, shown until the page's fresh read holds it.
  const [asked, setAsked] = useState<ChangeRequestView | null>(null);
  const [answered, setAnswered] = useState<ChangeRequestView | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The pressed button is gone after a save, so the message takes the focus, once the dialog has let go of it.
  useEffect(() => {
    if (!asked && !answered) return;
    const timer = window.setTimeout(() => box.current?.focus(), 250);
    return () => window.clearTimeout(timer);
  }, [asked, answered]);

  const waiting = slot.open ?? (asked && (!slot.last || slot.last.askedAt < asked.askedAt) ? asked : null);
  const open = waiting && waiting.id !== answered?.id ? waiting : null;
  const last = answered && (!slot.last || slot.last.askedAt < answered.askedAt) ? answered : slot.last;
  if (!open && !last && !slot.canAsk && !asking) return null;

  return (
    <div className={className}>
      {open ? (
        <div className="space-y-4">
          <div ref={box} tabIndex={-1} className="rounded-[var(--radius-control)] outline-none">
            <Alert
              tone="info"
              title="Change asked"
              action={
                slot.answerHref ? (
                  <Link href={slot.answerHref} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
                    Open the booking page
                  </Link>
                ) : null
              }
            >
              Recorded by {open.mine ? "you" : open.askedBy} at {whenAt(open.askedAt)}. A manager answers by {fmtDayTime(open.answerBy)}.
            </Alert>
          </div>
          {slot.canAnswer && !slot.answerHref ? (
            <>
              <RequestDetails request={open} cancelledSince={slot.cancelledSince} />
              <AnswerForm key={open.id} request={open} onClosed={setAnswered} />
            </>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {last?.closed ? (
            <div ref={box} tabIndex={-1} className="rounded-[var(--radius-control)] outline-none">
              <Alert tone="info" title={`Change request closed: ${CHANGE_OUTCOMES[last.closed.outcome]}`}>
                {last.closed.reason ? <p className="break-words whitespace-pre-line">{last.closed.outcome === "refused" ? `Tell the client: "${last.closed.reason}"` : last.closed.reason}</p> : null}
                {last.closed.newReference ? <p className="break-words">New booking: {last.closed.newReference}</p> : null}
                <p>
                  Closed by {last.closed.mine ? "you" : last.closed.by} at {whenAt(last.closed.at)}.
                </p>
              </Alert>
            </div>
          ) : null}
          {slot.canAsk ? (
            <>
              <p className="text-sm text-ink-700">To change the date, guests or name, record the request here. Promise nothing until a manager answers.</p>
              <Button variant="ghost" className="-ml-3 px-3 text-sm" onClick={() => setAsking(true)}>
                Client asks for a change
              </Button>
            </>
          ) : null}
        </div>
      )}
      {asking ? (
        <ChangeSheet
          slot={slot}
          onClose={() => setAsking(false)}
          onSaved={(request) => {
            setAsked(request);
            setAsking(false);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
