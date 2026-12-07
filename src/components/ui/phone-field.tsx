/*
 * PhoneField: the mobile-number field of preview C10 (frontend review 140,
 * Batch 2 B2-2). Not a new 21st.dev import: a wrapper over the Phone Input
 * (mohitsapat, 21st.dev, imported 12 Nov 2026) at
 * `src/components/checkout/phone-input.tsx`, which is used as it is (no fork).
 *
 * What it adds around the imported input, matching `./field.tsx`:
 *   - visible label above (`for` the number input), "(optional)" when not
 *     `required`, the hint line tied by `aria-describedby`;
 *   - the error line with a danger icon and `role="alert"`, `aria-invalid` on
 *     the number input;
 *   - country order: the codes in `countryOrder` first (default UAE, then
 *     India), then the rest in the import's order; or an explicit `countries`;
 *     the field starts on the first of them unless `defaultCountry` says else;
 *   - C10 look through the import's `classNames`: 48px field, paper background,
 *     16px number text, ink-900 border and 3px sun-500/40 ring on focus.
 * The number input's accessible name is the label text (the import sets
 * `aria-label` from `label`), so the visible label and the name match.
 */
"use client";

import { useId, type ReactNode, type Ref } from "react";
import { CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { COUNTRIES, PhoneInput, type Country, type PhoneInputProps } from "@/components/checkout/phone-input";
import { Field as FieldRoot, FieldDescription, FieldError } from "@/components/ui/shadcn/field";
import { Label } from "@/components/ui/shadcn/label";

export interface PhoneFieldProps extends Omit<PhoneInputProps, "label" | "id" | "required"> {
  /** Visible label; also the number input's accessible name. */
  label?: string;
  hint?: ReactNode;
  error?: ReactNode;
  id?: string;
  required?: boolean;
  /** ISO codes shown first, in this order (default UAE, India). Ignored when `countries` is given. */
  countryOrder?: string[];
  /** Classes for the wrapper; `className` of the import goes on its root via `inputClassName`. */
  className?: string;
  inputClassName?: string;
  /** React 19 ref prop, forwarded to the number input. */
  ref?: Ref<HTMLInputElement>;
}

/** The import's country list with `order` first, in that order, then the rest unchanged. */
export function orderCountries(order: string[], list: Country[] = COUNTRIES): Country[] {
  const codes = order.map((c) => c.toUpperCase());
  const first = codes.flatMap((code) => list.filter((c) => c.code === code));
  return [...first, ...list.filter((c) => !codes.includes(c.code))];
}

const DEFAULT_ORDER = ["AE", "IN"];

export function PhoneField({
  label = "Mobile number",
  hint,
  error,
  id: idProp,
  required,
  countryOrder = DEFAULT_ORDER,
  countries,
  defaultCountry,
  className,
  inputClassName,
  classNames,
  ref,
  ...rest
}: PhoneFieldProps) {
  const autoId = useId();
  const id = idProp ?? autoId;
  const hasError = Boolean(error);
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = hasError ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId, rest["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  const list = countries ?? orderCountries(countryOrder);

  return (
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
      <PhoneInput
        {...rest}
        ref={ref}
        id={id}
        label={label}
        required={required}
        countries={list}
        defaultCountry={defaultCountry ?? list[0]?.code}
        aria-invalid={hasError ? true : rest["aria-invalid"]}
        aria-describedby={describedBy}
        className={cn("w-full", inputClassName)}
        classNames={{
          ...classNames,
          field: cn(
            "h-12 bg-paper focus-within:border-ink-900 focus-within:ring-sun-500/40",
            hasError && "border-danger focus-within:border-danger focus-within:ring-danger/20",
            classNames?.field,
          ),
          input: cn("text-base", classNames?.input),
          trigger: cn("min-w-[5.5rem]", classNames?.trigger),
        }}
      />
      {hasError ? (
        <FieldError id={errorId} className="flex items-start gap-1.5 font-semibold">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </FieldError>
      ) : null}
    </FieldRoot>
  );
}

export default PhoneField;
