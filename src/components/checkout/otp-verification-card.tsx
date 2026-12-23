/*
 * OTP Verification Card, imported from 21st.dev.
 * Author: sean0205. Source: https://21st.dev/@sean0205/components/otp-verification-card
 * (demo id 28138), retrieved 12 Nov 2026.
 * Licence: the owner holds a licence for this component (owner decision,
 * 12 Nov 2026). 21st.dev states: MIT.
 * Ported from the prototype's edited copy,
 * docs/checkout-redesign-review/components/otp-verification-card/outly/component.tsx
 * (original: ../component.tsx in the same folder).
 *
 * Edits carried over from the prototype copy (recorded in components/SOURCES.md):
 *   - copy: fixed English strings became props with OUTLYY defaults;
 *   - spacing: card padding p-4 sm:p-6, slots h-12 w-9 sm:w-11, 44px resend,
 *     48px verify; fits 320px;
 *   - colour/typography: help link underlined at rest;
 *   - wiring: value / onChange / onComplete / onResend / onVerify / onHelp are
 *     passed to the controls that already exist;
 *   - approved structural edit (owner, 12 Nov 2026): one FieldError line under
 *     the code for a wrong or expired code.
 * Edits for the app (docs/checkout-redesign-review/notes/batch2-components.md):
 *   - "use client"; imports point at src/components/ui/shadcn/ (the gap fillers
 *     the prototype resolved: new-york-v4 Button and Field, 21st-shipped Card
 *     and InputOTP);
 *   - brand colours: muted-foreground = ink-600, primary text = sun-700;
 *   - review fixes (part B): a `disabled` prop locks the input and buttons
 *     while a code is checked; the footer Verify button submits the form by
 *     `form={formId}` instead of a second onClick (it sat outside the form);
 *     "Change it" is a <button>, since it is an action, not a link.
 * Frontend review 140, Batch 2 B2-5 (markup swap only; props and callers unchanged):
 *   - the code field is the shared `CodeEntry` (src/components/ui/code-entry.tsx),
 *     which wraps the same Input OTP: six slots in one row, the visible label,
 *     `autoComplete="one-time-code"`, the error line with an icon and
 *     `role="alert"`, focus back on the first slot on a new error;
 *   - the resend control is CodeEntry's: while `resendDisabled`, the caller's
 *     `resendLabel` (the countdown) is shown as text; then a 44px
 *     "Send a new code" button. Same props, same `onResend`;
 *   - the error line's id is `${id}-error` (was `${id}-message`).
 * Frontend review 140, Batch 4 B4-4 (FR-41): the card is as wide as the
 * column it sits in, like every other checkout card (was max-w-md, centred).
 */
"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { CodeEntry } from "@/components/ui/code-entry";

export interface OtpVerificationCardProps {
  id?: string;
  title?: ReactNode;
  description?: ReactNode;
  label?: ReactNode;
  resendLabel?: ReactNode;
  resendDisabled?: boolean;
  onResend?: () => void;
  verifyLabel?: ReactNode;
  onVerify?: (code: string) => void;
  value?: string;
  onChange?: (code: string) => void;
  onComplete?: (code: string) => void;
  /** Kept for callers; the invalid state follows `message` (see the body). */
  invalid?: boolean;
  message?: ReactNode;
  helpText?: ReactNode;
  helpLinkLabel?: ReactNode;
  onHelp?: () => void;
  autoFocus?: boolean;
  /** Locks the code input and the buttons while a code is being checked (review fix, part B). */
  disabled?: boolean;
}

export default function OtpVerificationCard({
  id = "otp-verification",
  title = "Confirm your mobile number",
  description = "Enter the 6-digit verification code.",
  label = "6-digit code",
  resendLabel = "Send a new code",
  resendDisabled = false,
  onResend,
  verifyLabel = "Verify",
  onVerify,
  value,
  onChange,
  onComplete,
  message,
  helpText = "Wrong number?",
  helpLinkLabel = "Change it",
  onHelp,
  autoFocus = false,
  disabled = false,
}: OtpVerificationCardProps) {
  const formId = `${id}-form`;
  return (
    <div className="w-full">
      <Card className="w-full">
        <CardHeader className="p-4 sm:p-6">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="px-4 pb-4 sm:px-6 sm:pb-6">
          <form
            data-clarity-mask="true"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              onVerify?.(value ?? "");
            }}
          >
            <CodeEntry
              id={id}
              label={label}
              value={value}
              onChange={onChange}
              onComplete={onComplete}
              autoFocus={autoFocus}
              disabled={disabled}
              // One error line, only with a message (approved edit). CodeEntry
              // sets aria-invalid from it; callers pass `invalid` and `message`
              // together, so `invalid` is accepted and not read.
              error={message}
              // The caller owns the countdown and its wording: while waiting,
              // its label is the text CodeEntry shows in place of the button.
              resendIn={resendDisabled ? 1 : 0}
              resendWaitLabel={() => resendLabel}
              resendLabel={resendLabel}
              onResend={onResend}
            />
          </form>
        </CardContent>
        <CardFooter className="flex-col gap-2 px-4 pb-4 sm:px-6 sm:pb-6">
          {/* Submits its form by id: it sits in the footer, outside the <form> (review fix). */}
          <Button
            type="submit"
            form={formId}
            disabled={disabled}
            className="h-12 w-full text-base font-bold"
          >
            {verifyLabel}
          </Button>
          <div className="text-ink-600">
            {helpText}{" "}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onHelp?.()}
              className="text-sun-700 inline-flex min-h-11 items-center underline underline-offset-4 transition-colors hover:underline disabled:opacity-50"
            >
              {helpLinkLabel}
            </button>
          </div>
        </CardFooter>
      </Card>
    </div>
  );
}

export { OtpVerificationCard };
