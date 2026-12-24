"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { checkEmailCode, giveTicketMyself, sendEmailCode, useEmail as sendTicketByEmail } from "@/app/admin/_actions/desk";
import { CodeEntry } from "@/components/ui/code-entry";
import type { DeskFileView } from "@/server/staffdesk/contracts";
import { refusalText } from "../home/reach";
import type { Runner } from "./use-desk-file";

const QUIET = "min-h-11 text-sm font-semibold underline decoration-ink-400 underline-offset-4 hover:decoration-ink-900 disabled:opacity-55";

/**
 * How the ticket reaches the client. The only code on this screen is the client's own email code. A typed, unchecked
 * address needs that code or one press on "Give the ticket myself" before a QR payment; a link never waits for it.
 */
export function Delivery({ view, runner, payError, onTyping }: { view: DeskFileView; runner: Runner; payError: string | null; onTyping: () => void }) {
  const { client, delivery } = view;
  if (!client.email) return <p className="text-sm text-ink-700">No email, so you give the ticket: print it or send it in the chat. Add an email under Client to send it there.</p>;
  const failure = runner.failure ? <Refused text={refusalText(runner.failure)} /> : null;
  if (delivery.choice === "by_staff")
    return (
      <div className="text-sm">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p>You give the ticket yourself.</p>
          <button type="button" className={QUIET} disabled={runner.busy !== null} onClick={() => void runner.run("by-email", () => sendTicketByEmail(view.id))}>
            Use email instead
          </button>
        </div>
        {failure}
      </div>
    );
  if (delivery.emailChecked)
    return (
      <p className="flex items-start gap-2 text-sm">
        <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]" />
        <span>
          Ticket goes to <b className="break-all">{client.email}</b> automatically. Address checked.
        </span>
      </p>
    );
  return (
    <div className="border-t border-ink-200 pt-4">
      <EmailCode view={view} runner={runner} error={payError} onTyping={onTyping} />
      <button type="button" className={QUIET} disabled={runner.busy !== null} onClick={() => void runner.run("by-staff", () => giveTicketMyself(view.id))}>
        Give the ticket myself
      </button>
    </div>
  );
}

function Refused({ text }: { text: string }) {
  return (
    <p role="alert" className="font-semibold text-[var(--color-danger)]">
      {text}
    </p>
  );
}

/** The client reads the code out, the agent types it. Used before payment, and after it for a new address. */
export function EmailCode({ view, runner, error, onTyping }: { view: DeskFileView; runner: Runner; error?: string | null; onTyping?: () => void }) {
  const [code, setCode] = useState("");
  const { email } = view.client;
  const sent = view.delivery.codeSentAt !== null;
  const sending = runner.busy === "code";
  const problem = runner.failure ? refusalText(runner.failure) : (error ?? undefined);

  const send = async () => {
    setCode("");
    onTyping?.();
    await runner.run("code", () => sendEmailCode(view.id));
  };
  const check = async (value: string) => {
    const result = await runner.run("code-check", () => checkEmailCode(view.id, value));
    if (result && !result.ok) setCode("");
  };

  return (
    <CodeEntry
      id="email-code"
      label="Client's email code"
      description={
        <span className="text-sm">
          {sending ? "Sending a code to " : sent ? "Sent to " : "Send a code to "}
          <b className="break-all">{email}</b>. {sent || sending ? "Ask the client to read it out." : "The client reads it out and you type it here."}
        </span>
      }
      value={code}
      onChange={(v) => {
        setCode(v);
        if (!v) return;
        runner.clearFailure();
        onTyping?.();
      }}
      onComplete={(v: string) => void check(v)}
      className="[&_.w-10]:w-9 min-[375px]:[&_.w-10]:w-10 sm:[&_.w-10]:w-11"
      error={problem}
      onResend={() => void send()}
      resendDisabled={runner.busy !== null}
      resendLabel={sent ? "Send a new code" : "Send the code"}
    />
  );
}
