"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CodeEntry } from "@/components/ui/code-entry";
import { Alert } from "@/components/ui/primitives";
import { ApiError } from "@/lib/api";
import { track } from "@/lib/analytics";
import { serverErrorCode } from "@/lib/server-error";
// The hCaptcha container is owned by the form, not this panel: it must exist
// before the first send, and one element with that id has to serve both.
import { type OtpAttempt } from "@/lib/otp-flow";
import { cn } from "@/lib/utils";

/**
 * The code step inside the inquiry flow.
 *
 * Deliberately not a sign-in screen. The inquiry is written and ready; this is
 * the last confirmation before it goes out, so the copy talks about the
 * inquiry, never about accounts, signing in or registering. The visitor never
 * leaves the page and never loses what they typed — if they close this, the
 * filled-in form is still behind it.
 *
 * Rendered as a panel over the form rather than a route, for the same reason:
 * a navigation here would read as a signup wall and would throw away the form
 * state on back.
 *
 * The `purpose="checkout"` copy is kept, but since checkout redesign batch 2
 * the instant checkout uses the approved OTP card instead
 * (src/components/checkout/checkout-verify.tsx), with the same calls.
 */

/**
 * Frontend review 140, P15: the inquiry code step is titled "Confirm your
 * mobile number" and says only where the code went (CodeEntry's sent-to line,
 * with the masked number), so it carries no body sentence of its own.
 */
const COPY: Record<"inquiry" | "checkout", { title: string; body: string | null; action: string; sending: string }> = {
  inquiry: {
    title: "Confirm your mobile number",
    body: null,
    action: "Confirm and send",
    sending: "Sending your inquiry…",
  },
  checkout: {
    title: "One last thing",
    body: "Enter it to confirm the number for this booking. It ties the booking to your number, so you can open it again with a code on any device.",
    action: "Confirm and continue to payment",
    sending: "Opening the secure payment page…",
  },
};

const CODE_LENGTH = 6;
const RESEND_AFTER_SECONDS = 30;
/** Id of the code input, so focus can return to it after a resend. */
const CODE_INPUT_ID = "iq-code";

export function InquiryVerify({
  attempt,
  onAttemptChange,
  onVerified,
  onCancel,
  sending,
  className,
  purpose = "inquiry",
}: {
  attempt: OtpAttempt;
  onAttemptChange: (next: OtpAttempt) => void;
  /** Runs after the session exists. The caller creates the inquiry here. */
  onVerified: () => void | Promise<void>;
  onCancel: () => void;
  /** True while the caller is creating the inquiry, so the panel stays busy. */
  sending: boolean;
  className?: string;
  purpose?: keyof typeof COPY;
}) {
  const copy = COPY[purpose];
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendIn, setResendIn] = useState(RESEND_AFTER_SECONDS);
  // Auto-submit must fire once per distinct code, or a failed attempt would
  // retry itself forever as React re-renders.
  const submitted = useRef<string | null>(null);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  const verify = async (value: string) => {
    if (busy || sending) return;
    if (value.length !== CODE_LENGTH) {
      setError(`Enter the full ${CODE_LENGTH}-digit code.`);
      return;
    }
    submitted.current = value;
    setBusy(true);
    setError(null);
    try {
      await attempt.verify(value);
      track("otp_verified", { context: purpose });
      await onVerified();
    } catch (err) {
      const serverCode = serverErrorCode(err);
      if (serverCode === "NOT_FOUND" || serverCode === "UNAUTHORIZED") {
        setError("That code has expired. Send a new one.");
        setResendIn(0);
      } else if (serverCode === "RATE_LIMITED") {
        setError("Too many attempts. Wait a few minutes, then send a fresh code.");
      } else if (err instanceof ApiError) {
        setError(err.fields?.code ?? err.recovery);
      } else if (err instanceof Error && err.message === "no_access_token") {
        // The code was right but the provider's response did not contain a
        // token we recognise. Distinct copy so this is not mistaken for a
        // wrong code — it is our problem, not the customer's.
        setError("Your code was accepted but we couldn't finish signing you in. Please try once more.");
      } else {
        setError("We couldn't check that code. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const onCodeChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, CODE_LENGTH);
    setCode(digits);
    if (error) setError(null);
    if (digits.length === CODE_LENGTH && submitted.current !== digits) void verify(digits);
  };

  const resend = async () => {
    if (busy || sending || resendIn > 0) return;
    setBusy(true);
    setError(null);
    try {
      const next = await attempt.resend();
      onAttemptChange(next);
      track("otp_sent", { context: purpose, resend: true });
      setCode("");
      submitted.current = null;
      setResendIn(RESEND_AFTER_SECONDS);
      document.getElementById(CODE_INPUT_ID)?.focus();
    } catch {
      setError("We couldn't send another code just now. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const locked = busy || sending;

  return (
    <div
      className={cn(
        "rounded-[var(--radius-tile)] border border-ink-200 bg-paper p-5 shadow-[var(--shadow-card)]",
        className,
      )}
      role="group"
      aria-labelledby="iq-verify-title"
    >
      <h2 id="iq-verify-title" className="text-lg font-bold text-ink-900">
        {copy.title}
      </h2>
      {copy.body && <p className="mt-1 text-sm leading-relaxed text-ink-600">{copy.body}</p>}

      {/* Shared CodeEntry (B2-2): the sent-to line with the masked number, a
          visible label, error announced, focus back on the first digit after a
          wrong code, "Change number"; the countdown and resend are this panel's. */}
      <CodeEntry
        id={CODE_INPUT_ID}
        label={`${CODE_LENGTH}-digit code`}
        sentTo={attempt.phoneMasked}
        className="mt-3"
        value={code}
        onChange={onCodeChange}
        autoFocus
        disabled={locked}
        error={error}
        resendIn={resendIn}
        onResend={() => void resend()}
        onChangeNumber={onCancel}
      />

      <div className="mt-4">
        <Button
          type="button"
          block
          size="lg"
          loading={locked}
          loadingLabel={sending ? copy.sending : "Checking…"}
          onClick={() => void verify(code)}
        >
          {copy.action}
        </Button>
      </div>

      <Alert tone="info" className="mt-4">
        Nothing you typed is lost. Go back, change anything, and send again.
      </Alert>
    </div>
  );
}
