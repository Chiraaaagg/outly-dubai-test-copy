/*
 * Field: Email Field with Error State, imported from 21st.dev, with the hint
 * line of Label with Helper Text by the same author.
 * Author: cnippet-dev. Sources:
 *   - Email Field with Error State, https://21st.dev/@cnippet-dev/components/v-label-15
 *     (demo id 25083), retrieved 2 Dec 2026 through the connected 21st.dev MCP
 *     (get_component 25083): the label, the control, the error line and its wiring;
 *   - Label with Helper Text (registry slug v-label-9; owner's pick page as above),
 *     demo id 25066, retrieved 2 Dec 2026 through the connected 21st.dev MCP
 *     (get_component 25066): the hint line under the label only.
 * Licence: 21st.dev, owner's Pro licence; no licence field in the get_component
 * result (the listing page itself was not read).
 * Unedited reference copies: docs/21st-dev/vendor/v-label-15-cnippet-dev.tsx.txt and
 * docs/21st-dev/vendor/label-helper-text-cnippet-dev.tsx.txt.
 * Recorded in THIRD-PARTY-NOTICES.md and docs/21st-dev-implementation.md.
 *
 * NOT the shadcn Field: `src/components/ui/shadcn/field.tsx` is a different file
 * (the layout parts this one is built from) and stays for the OTP Verification
 * Card and the promo field. Do not merge the two.
 *
 * Adaptations for OUTLYY (frontend review 140, Batch 2 B2-2, preview C10):
 *   - imports: the author's `v-label-15-utils/field` (not served with the result)
 *     is the repository's shadcn Field and FieldDescription, plus its FieldError
 *     for the error line; `v-label-15-utils/input` and `label` are the
 *     repository's shadcn Input and Label (Label on the installed `radix-ui`);
 *     no new package;
 *   - structure kept: Field > label (with the 25066 hint line under it, in the
 *     author's `flex flex-col gap-1` block) > control > error line;
 *   - the demo's state (useState, the "taken" check) and its fixed copy ("Email
 *     address", "This email is already registered.") became props: `label`,
 *     `hint`, `error`; the caller owns value and validation;
 *   - `as` prop: input (default), textarea or select (the source is an email
 *     input only); the textarea is the repository's shadcn Textarea, the select a
 *     native <select> with the same classes;
 *   - the red "*" required mark is removed; fields that are not `required` show
 *     "(optional)" after the label instead;
 *   - hint: tied to the control by `aria-describedby` (the source's hint was
 *     not), 13px ink-600;
 *   - error: the source's line under the control kept, with a danger icon
 *     (aria-hidden), `role="alert"` and `aria-invalid` on the control;
 *     `aria-describedby` lists hint, error and any id the caller passes;
 *   - control: 16px text at every width (the shadcn `md:text-sm` overridden),
 *     48px height, --radius-control, 1px ink-300 border, paper background;
 *     focus is an ink-900 border plus a 3px sun-500/40 ring (`outline-none` only
 *     with that replacement); invalid keeps the source's danger border and ring;
 *   - the shadcn Field's `role="group"` is dropped: an unnamed group around every
 *     single field adds noise to the screen-reader flow and names nothing;
 *   - passes through every native attribute, including `autoComplete`,
 *     `inputMode`, `name`, `required`, `ref` (React 19 ref prop) and `type`;
 *     optional `onValueChange(value)` beside the native `onChange`;
 *   - colours are OUTLYY tokens (destructive = danger); no `dark:` classes.
 */
"use client";

import { useId, type ChangeEventHandler, type ComponentProps, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { Field as FieldRoot, FieldDescription, FieldError } from "@/components/ui/shadcn/field";
import { Input } from "@/components/ui/shadcn/input";
import { Label } from "@/components/ui/shadcn/label";
import { Textarea } from "@/components/ui/shadcn/textarea";

interface FieldCommonProps {
  /** Visible label, above the control. */
  label: ReactNode;
  /** One line under the label, read with the control (`aria-describedby`). */
  hint?: ReactNode;
  /** Error under the control; announced (`role="alert"`) and sets `aria-invalid`. */
  error?: ReactNode;
  /** Control id; generated when omitted. The hint and error ids derive from it. */
  id?: string;
  /** Required fields show no mark; the others show "(optional)". */
  required?: boolean;
  /** Classes for the wrapper. */
  className?: string;
  /** Classes for the control, merged after the defaults. */
  controlClassName?: string;
  /** Called with the new value on every change, after any native `onChange`. */
  onValueChange?: (value: string) => void;
}

type Native<T extends "input" | "textarea" | "select"> = Omit<ComponentProps<T>, "id" | "required" | "className">;

export type FieldInputProps = FieldCommonProps & { as?: "input" } & Native<"input">;
export type FieldTextareaProps = FieldCommonProps & { as: "textarea" } & Native<"textarea">;
export type FieldSelectProps = FieldCommonProps & { as: "select" } & Native<"select">;
export type FieldProps = FieldInputProps | FieldTextareaProps | FieldSelectProps;

type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** C10 control look, shared by the three controls. */
const CONTROL =
  "bg-paper text-base text-ink-900 md:text-base focus-visible:border-ink-900 focus-visible:ring-[3px] focus-visible:ring-sun-500/40";
const CONTROL_INVALID = "border-danger focus-visible:border-danger focus-visible:ring-danger/20";
const SELECT_BASE =
  "h-12 w-full min-w-0 rounded-[var(--radius-control)] border border-ink-300 px-3 shadow-xs transition-[color,box-shadow] outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger";

export function Field(props: FieldProps) {
  const {
    as = "input",
    label,
    hint,
    error,
    id: idProp,
    required,
    className,
    controlClassName,
    onValueChange,
    ...rest
  } = props;
  const autoId = useId();
  const id = idProp ?? autoId;
  const hasError = Boolean(error);
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = hasError ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId, rest["aria-describedby"]].filter(Boolean).join(" ") || undefined;

  const nativeOnChange = rest.onChange as ChangeEventHandler<FieldElement> | undefined;
  const onChange: ChangeEventHandler<FieldElement> | undefined = onValueChange
    ? (event) => {
        nativeOnChange?.(event);
        onValueChange(event.target.value);
      }
    : nativeOnChange;

  const shared = {
    ...rest,
    id,
    required,
    onChange,
    "aria-describedby": describedBy,
    "aria-invalid": hasError ? true : rest["aria-invalid"],
  };

  let control: ReactNode;
  if (as === "textarea") {
    control = (
      <Textarea
        {...(shared as ComponentProps<"textarea">)}
        className={cn(CONTROL, "min-h-24 py-3", hasError && CONTROL_INVALID, controlClassName)}
      />
    );
  } else if (as === "select") {
    control = (
      <select
        {...(shared as ComponentProps<"select">)}
        className={cn(SELECT_BASE, CONTROL, hasError && CONTROL_INVALID, controlClassName)}
      />
    );
  } else {
    control = (
      <Input
        {...(shared as ComponentProps<"input">)}
        className={cn("h-12 px-3", CONTROL, hasError && CONTROL_INVALID, controlClassName)}
      />
    );
  }

  return (
    // role={undefined}: no unnamed group around each field (see header).
    <FieldRoot role={undefined} className={cn("gap-1.5", className)}>
      <div className="flex flex-col gap-1">
        <Label htmlFor={id} className="block text-sm leading-snug font-bold text-ink-900">
          {label}
          {required ? null : <span className="font-medium text-ink-600"> (optional)</span>}
        </Label>
        {hint ? (
          <FieldDescription id={hintId} className="text-[13px] leading-snug">
            {hint}
          </FieldDescription>
        ) : null}
      </div>
      {control}
      {hasError ? (
        <FieldError id={errorId} className="flex items-start gap-1.5 font-semibold">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </FieldError>
      ) : null}
    </FieldRoot>
  );
}

export default Field;
