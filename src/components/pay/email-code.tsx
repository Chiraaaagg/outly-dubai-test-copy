"use client";

import { useEffect, useRef, useState } from "react";
import { CodeEntry } from "@/components/ui/code-entry";
import type { PayLinkView } from "@/lib/pay-link";
import type { PayCodeReply } from "./pay-api";

const RESEND_AFTER_SECONDS = 30;

/** A text per refusal reason, and `failed` for a reason this page does not know. */
type Texts = { failed: string } & Partial<Record<string, string>>;
const CHECK_TEXT: Texts = {
  wrong: "That code didn't match. Check the email and try again.",
  expired: "This code has expired. Get a new one.",
  limit: "Too many tries. Your ticket still comes in our WhatsApp chat.",
  unavailable: "We can't check the code now. Your ticket still comes in our WhatsApp chat.",
  failed: "We couldn't check that code. Try again.",
};
const SEND_TEXT: Texts = {
  limit: "We can't send another code now. Your ticket still comes in our WhatsApp chat.",
  unavailable: "We can't send a code now. Your ticket still comes in our WhatsApp chat.",
  failed: "We couldn't send a code. Try again.",
};

/**
 * Optional, and never in the way of paying. The address is masked and cannot
 * be changed here, because anyone with the link can open this page.
 */
export function EmailCode({
  email,
  onSend,
  onCheck,
  onChecked,
}: {
  email: NonNullable<PayLinkView["email"]>;
  onSend: () => Promise<PayCodeReply>;
  onCheck: (code: string) => Promise<PayCodeReply>;
  onChecked: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [wait, setWait] = useState(0);
  const busy = useRef(false);
  const justChecked = useRef(false);
  const statusRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  // The code field is gone once the address is checked: focus moves to the line that says so.
  useEffect(() => {
    if (email.checked && justChecked.current) statusRef.current?.focus();
  }, [email.checked]);

  const send = async () => {
    if (busy.current) return;
    busy.current = true;
    setError("");
    setStatus("Sending a code");
    const r = await onSend();
    busy.current = false;
    setStatus(r.ok ? "Code sent. Check your inbox and spam folder." : "");
    if (r.ok) {
      setCode("");
      setWait(RESEND_AFTER_SECONDS);
    } else setError(SEND_TEXT[r.reason] ?? SEND_TEXT.failed);
  };

  const type = async (next: string) => {
    // The field stays enabled while a code is checked, so focus is kept; typing just waits.
    if (busy.current) return;
    const digits = next.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    setError("");
    if (digits.length !== 6 || digits === code) return;
    busy.current = true;
    setStatus("Checking the code");
    const r = await onCheck(digits);
    busy.current = false;
    setStatus("");
    if (r.ok) {
      justChecked.current = true;
      onChecked();
    } else {
      if (r.reason === "expired") setWait(0);
      setError(CHECK_TEXT[r.reason] ?? CHECK_TEXT.failed);
    }
  };

  const masked = <b className="[overflow-wrap:anywhere]">{email.masked}</b>;
  return (
    <section aria-label="Ticket by email" className="mt-6 border-t border-ink-200 pt-5">
      {email.checked ? null : (
        <CodeEntry
          label="Email code (optional)"
          description={<>Want your ticket by email too? Get a code at {masked} and type it here.</>}
          value={code}
          onChange={(next) => void type(next)}
          error={error || undefined}
          resendIn={wait}
          resendLabel="Email me a code"
          onResend={() => void send()}
        />
      )}
      <p ref={statusRef} tabIndex={-1} role="status" className={email.checked ? "font-semibold outline-none" : "text-sm text-ink-600"}>
        {email.checked ? <>Email checked. We&apos;ll also send your ticket to {masked}.</> : status}
      </p>
    </section>
  );
}
