"use client";

import { useState, type ReactNode } from "react";
import { Check, Clock } from "lucide-react";
import { changeTicketEmail, resendTicket, sendEmailCode, ticketChatOpened } from "@/app/admin/_actions/desk";
import { Timeline, TimelineContent, TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle } from "@/components/desk-imports/timeline";
import { Button, PrivateButtonLink } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Alert } from "@/components/ui/primitives";
import { CLIENT_ASKED_TEXT, type DeskFileView, type DeskPhase } from "@/server/staffdesk/contracts";
import { fmtLeft, fmtTime } from "../format";
import { reach, refusalText } from "../home/reach";
import { EmailCode } from "./delivery";
import { isBooked, ticketToPrint } from "./text";
import type { Runner } from "./use-desk-file";

type PaidPhase = Extract<DeskPhase, "authorized" | "captured" | "external_wait" | "confirmed" | "ticket_ready">;

/** Which line of the three is in progress. Each one before it has its own stored event. */
const STEP: Record<PaidPhase, 1 | 2 | 3 | 4> = { authorized: 1, captured: 2, external_wait: 2, confirmed: 3, ticket_ready: 4 };

const WAIT = "Wait. Do not book again and do not send another link.";
/** What staff do, and what they may tell the client (plan 1.12). */
const TELL: Record<Exclude<PaidPhase, "ticket_ready">, { title: string; say: string }> = {
  authorized: { title: WAIT, say: "Your card is approved, not charged yet. We're reserving your booking." },
  captured: { title: WAIT, say: "We've got your payment and we're confirming your booking." },
  external_wait: { title: WAIT, say: "The operator confirms this one by hand. We'll message you shortly." },
  confirmed: { title: "Booked. The ticket is not here yet.", say: "You're booked. Your ticket is on its way." },
};

/** Everything after the client paid, from stored events only: a line is done when its own event is stored. */
export function Progress({ view, phase, now, runner, mainButton }: { view: DeskFileView; phase: PaidPhase; now: number; runner: Runner; mainButton: ReactNode }) {
  const { steps, status } = view;
  const step = STEP[phase];
  // The server says when something takes too long.
  const slow = status.label.tone === "warning";
  const emailShown = view.can.changeEmail && (phase !== "ticket_ready" || view.ticket !== null);
  const lines = [
    { title: "Payment received", at: steps.paidAt, wait: "Card approved, not charged yet. Reserving with TravelDesk." },
    { title: "Booking confirmed", at: steps.confirmedAt, wait: phase === "external_wait" ? "Waiting for the operator, up to 30 minutes." : "TravelDesk is confirming." },
    { title: "Ticket ready", at: steps.ticketReadyAt, wait: "The ticket is being prepared." },
  ];
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg">{isBooked(phase) ? "Booked" : "Not confirmed yet"}</h2>
        {phase !== "ticket_ready" && steps.paidAt ? <p className="text-sm text-ink-600 tnum">Waiting {fmtLeft(now - Date.parse(steps.paidAt))}</p> : null}
      </div>
      <Timeline value={step} aria-label="Booking progress">
        {lines.map((x, i) => {
          const done = i + 1 < step;
          const current = i + 1 === step;
          return (
            <TimelineItem key={x.title} step={i + 1}>
              <TimelineIndicator>{done ? <Check strokeWidth={3} /> : current ? <Clock /> : null}</TimelineIndicator>
              <TimelineSeparator />
              <TimelineTitle className={i + 1 > step ? "text-ink-600" : undefined}>
                {x.title}
                <span className="sr-only">{done ? ", done" : ", not yet"}</span>
              </TimelineTitle>
              <TimelineContent>{done ? x.at ? <span className="tnum">{fmtTime(x.at)}</span> : null : current ? x.wait : null}</TimelineContent>
            </TimelineItem>
          );
        })}
      </Timeline>
      {phase === "ticket_ready" ? (
        <>
          {slow ? <Alert tone="warning" title={status.label.text}>{status.label.next}</Alert> : null}
          <Ticket view={view} mainButton={mainButton} />
        </>
      ) : (
        <Alert tone={slow ? "warning" : "info"} title={slow ? status.label.text : TELL[phase].title}>
          {slow ? <p className="mb-1.5">{status.label.next}</p> : null}
          {/* "Your ticket is on its way" is no answer to a client who asked to cancel. */}
          {status.label.text !== CLIENT_ASKED_TEXT ? <p>You can tell the client: &quot;{TELL[phase].say}&quot;</p> : null}
          <p className="mt-1.5">You can start the next client. This one stays on the list.</p>
        </Alert>
      )}
      {/* One place for every phase: an address half typed stays when the ticket arrives. */}
      {emailShown ? <TicketEmail view={view} runner={runner} /> : null}
    </>
  );
}

function Ticket({ view, mainButton }: { view: DeskFileView; mainButton: ReactNode }) {
  const { ticket, client } = view;
  const main = ticketToPrint(view);
  if (!ticket || !main) return <p className="text-sm text-ink-700">The ticket file is not here. Call operations.</p>;
  const others = ticket.documents.filter((d) => d.id !== main.id);
  return (
    <>
      {mainButton}
      <div className="grid grid-cols-1 gap-2 min-[375px]:grid-cols-2">
        <PrivateButtonLink variant="outline" href={main.href} download>
          Download PDF
        </PrivateButtonLink>
        {ticket.chatHref ? (
          <PrivateButtonLink variant="outline" href={ticket.chatHref} target="_blank" rel="noopener noreferrer" onClick={() => void reach(() => ticketChatOpened(view.id))}>
            WhatsApp chat<span className="sr-only"> (opens in a new tab)</span>
          </PrivateButtonLink>
        ) : null}
      </div>
      <div className="space-y-1.5 text-sm text-ink-600">
        {client.phoneFull ? (
          <p>
            Read the number back to the client: <b className="text-ink-900 tnum">{client.phoneFull}</b>
          </p>
        ) : null}
        <p>For the chat: download the PDF, open the chat, attach it and press send.</p>
        {ticket.chatOpenedAt ? <p className="tnum">Chat opened {fmtTime(ticket.chatOpenedAt)}. We can&apos;t see whether the ticket was sent.</p> : null}
      </div>
      {others.length ? (
        <ul className="text-sm">
          {others.map((d) => (
            <li key={d.id}>
              <a href={d.href} download className="inline-flex min-h-11 items-center font-semibold underline decoration-ink-400 underline-offset-4 hover:decoration-ink-900">
                Download {d.label}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** Email after payment: sent by itself to a checked address; a new address needs the client's code first. */
function TicketEmail({ view, runner }: { view: DeskFileView; runner: Runner }) {
  const { client, delivery } = view;
  const emailedAt = view.ticket?.emailedAt ?? null;
  const [typing, setTyping] = useState(false);
  const [address, setAddress] = useState(client.email ?? "");
  const busy = runner.busy !== null;
  const failure = runner.failure;

  const save = async () => {
    const result = await runner.run("address", async () => {
      const changed = await changeTicketEmail(view.id, address.trim());
      return changed.ok ? sendEmailCode(view.id) : changed;
    });
    if (result?.ok) setTyping(false);
  };

  if (typing)
    return (
      <form
        noValidate
        className="space-y-3 border-t border-ink-200 pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Email for the ticket" type="email" required autoComplete="off" value={address} onValueChange={setAddress} error={failure ? (failure.fields?.email ?? refusalText(failure)) : undefined} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" className="min-h-11" loading={runner.busy === "address"} loadingLabel="Sending" disabled={busy}>
            Send the code
          </Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" disabled={busy} onClick={() => { runner.clearFailure(); setTyping(false); }}>
            Cancel
          </Button>
        </div>
      </form>
    );

  const change = (
    <Button variant="ghost" size="sm" className="-ml-3 min-h-11" disabled={busy} onClick={() => { runner.clearFailure(); setAddress(client.email ?? ""); setTyping(true); }}>
      {client.email ? "Change email" : "Email the ticket"}
    </Button>
  );
  // A code is on its way to an address nobody has checked yet.
  if (client.email && !delivery.emailChecked && delivery.codeSentAt)
    return (
      <div className="border-t border-ink-200 pt-4">
        <EmailCode view={view} runner={runner} />
        {change}
      </div>
    );
  return (
    <div className="border-t border-ink-200 pt-3 text-sm">
      {emailedAt ? (
        <p className="tnum">
          Emailed to <b className="break-all">{client.email}</b> at {fmtTime(emailedAt)}.
        </p>
      ) : client.email && delivery.emailChecked ? (
        <p>
          The ticket goes to <b className="break-all">{client.email}</b> automatically.
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="font-semibold text-[var(--color-danger)]">
          {refusalText(failure)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-x-4">
        {emailedAt ? (
          <Button variant="ghost" size="sm" className="-ml-3 min-h-11" disabled={busy} loading={runner.busy === "resend"} loadingLabel="Sending" onClick={() => void runner.run("resend", () => resendTicket(view.id))}>
            Send again
          </Button>
        ) : null}
        {change}
      </div>
    </div>
  );
}
