/*
 * CodeEntry: the six-digit code step of preview C10 (frontend review 140,
 * Batch 2 B2-2). Not a new 21st.dev import: a wrapper over the Input OTP that
 * came with the OTP Verification Card (sean0205, 21st.dev, imported 12 Nov
 * 2026), used here exactly as `src/components/checkout/otp-verification-card.tsx`
 * uses it: `src/components/ui/shadcn/input-otp.tsx`, six slots, one input with
 * `autoComplete="one-time-code"`. The `input-otp` package is not forked.
 *
 * What it adds around the imported input:
 *   - the sent-to line ("We sent a 6-digit code to …"), a visible label for the
 *     code input, and the error line (danger icon, `role="alert"`,
 *     `aria-invalid` and `aria-describedby` on the input);
 *   - on a new error, focus returns to the first slot (first digit selected);
 *   - the resend countdown as text ("Send a new code in 0:24"), then a 44px
 *     "Send a new code" button; the caller owns the timer and the request, and
 *     decides that button apart from the input with `resendDisabled`;
 *   - optional 44px "Change number" button;
 *   - slots: one row, 8px apart, 16px+ digits in the display face, sized to fit
 *     320px; no `transition-all` (the imported slot's is overridden).
 * Known gap: the active slot keeps the imported 2px sun-700 ring; the slot does
 * not expose its active state, so the C10 3px sun-500/40 ring is not applied
 * there without forking the slot.
 */
"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { Field as FieldRoot, FieldDescription, FieldError, FieldLabel } from "@/components/ui/shadcn/field";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/shadcn/input-otp";

export interface CodeEntryProps {
  /** Input id; generated when omitted. */
  id?: string;
  /** Visible label of the code input. */
  label?: ReactNode;
  /** Where the code went (masked number or email), shown in the sent-to line. */
  sentTo?: ReactNode;
  /** Replaces the sent-to line entirely when the caller needs other wording. */
  description?: ReactNode;
  value?: string;
  onChange?: (code: string) => void;
  onComplete?: (code: string) => void;
  /** Wrong or expired code; announced, and focus returns to the first slot. */
  error?: ReactNode;
  /** Seconds until a new code may be sent; 0 or undefined shows the button. */
  resendIn?: number;
  onResend?: () => void;
  /**
   * When given, decides the "Send a new code" button on its own, apart from the
   * input: true keeps it shut while the code can still be typed, false keeps it
   * open while the input is locked. Left out, the button follows `disabled`.
   */
  resendDisabled?: boolean;
  resendLabel?: ReactNode;
  /** Text while waiting, given the m:ss left (default "Send a new code in 0:24"). */
  resendWaitLabel?: (time: string) => ReactNode;
  /** Shows a "Change number" button when given. */
  onChangeNumber?: () => void;
  changeNumberLabel?: ReactNode;
  name?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  className?: string;
}

/** m:ss, as in the preview ("0:24"). */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const SLOT =
  "h-13 w-10 rounded-[var(--radius-control)] border border-ink-300 bg-paper font-display text-[22px] font-bold text-ink-900 transition-[border-color,box-shadow] sm:h-14 sm:w-12";
const TEXT_BUTTON =
  "inline-flex min-h-11 items-center font-semibold text-sun-700 underline underline-offset-4 disabled:opacity-50";

export function CodeEntry({
  id: idProp,
  label = "6-digit code",
  sentTo,
  description,
  value,
  onChange,
  onComplete,
  error,
  resendIn,
  onResend,
  resendDisabled,
  resendLabel = "Send a new code",
  resendWaitLabel = (time) => `Send a new code in ${time}`,
  onChangeNumber,
  changeNumberLabel = "Change number",
  name,
  autoFocus = false,
  disabled = false,
  className,
}: CodeEntryProps) {
  const autoId = useId();
  const id = idProp ?? autoId;
  const hasError = Boolean(error);
  const errorId = `${id}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const waitRef = useRef<HTMLSpanElement>(null);
  const waitSizerRef = useRef<HTMLSpanElement>(null);
  const waitBoxRef = useRef<HTMLSpanElement>(null);
  const waitWidest = useRef(0);

  // On a new error, put the person back on the first digit. Keyed on the
  // message text (or on "there is an error" for a non-string message), so a
  // re-render with the same error does not move the caret while they type.
  const errorKey = typeof error === "string" ? error : hasError;
  useEffect(() => {
    if (!errorKey) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(0, Math.min(1, input.value.length));
  }, [errorKey]);

  const waiting = typeof resendIn === "number" && resendIn > 0;

  // The site face has no fixed-width figures, so a ticking countdown changes
  // width and moves the button after it. Before each paint, copy whatever
  // label is shown (callers word it themselves) into a hidden sizer with every
  // digit set to "0", the face's widest, and keep the box at the widest width
  // it has had during this wait (so "10s" to "9s" does not shrink it either).
  // No dependency list: it must follow every tick.
  useLayoutEffect(() => {
    const box = waitBoxRef.current;
    const sizer = waitSizerRef.current;
    if (!box || !sizer) {
      waitWidest.current = 0;
      return;
    }
    sizer.textContent = waitRef.current?.textContent?.replace(/\d/g, "0") ?? "";
    const width = box.getBoundingClientRect().width;
    if (width > waitWidest.current) {
      waitWidest.current = width;
      box.style.minWidth = `${width}px`;
    }
  });
  const sentLine =
    description ??
    (sentTo ? (
      <>
        We sent a 6-digit code to <b className="font-bold text-ink-900">{sentTo}</b>.
      </>
    ) : null);

  return (
    <FieldRoot role={undefined} className={cn("gap-2", className)}>
      {sentLine ? <p className="text-base text-ink-700">{sentLine}</p> : null}
      <FieldLabel htmlFor={id} className="text-sm font-bold text-ink-900">
        {label}
      </FieldLabel>
      <InputOTP
        ref={inputRef}
        id={id}
        name={name}
        maxLength={6}
        autoComplete="one-time-code"
        required
        value={value}
        onChange={onChange}
        onComplete={onComplete}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
      >
        <InputOTPGroup className="gap-1.5 sm:gap-2">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <InputOTPSlot key={index} index={index} className={cn(SLOT, hasError && "border-danger")} />
          ))}
        </InputOTPGroup>
      </InputOTP>
      {hasError ? (
        <FieldError id={errorId} className="flex items-start gap-1.5 font-semibold">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </FieldError>
      ) : null}
      <FieldDescription className="flex flex-wrap items-center gap-x-3 text-[13px]">
        {waiting ? (
          <span ref={waitBoxRef} className="inline-grid min-h-11 items-center tabular-nums">
            <span ref={waitRef} className="col-start-1 row-start-1">
              {resendWaitLabel(formatCountdown(resendIn ?? 0))}
            </span>
            <span ref={waitSizerRef} aria-hidden="true" className="invisible col-start-1 row-start-1" />
          </span>
        ) : (
          <button type="button" className={TEXT_BUTTON} disabled={resendDisabled ?? disabled} onClick={onResend}>
            {resendLabel}
          </button>
        )}
        {onChangeNumber ? (
          <button type="button" className={TEXT_BUTTON} disabled={disabled} onClick={onChangeNumber}>
            {changeNumberLabel}
          </button>
        ) : null}
      </FieldDescription>
    </FieldRoot>
  );
}

export default CodeEntry;
