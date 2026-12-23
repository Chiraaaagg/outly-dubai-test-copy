"use client";

import { useState } from "react";
import { COUNTRIES } from "@/components/checkout/phone-input";
import { PhoneField } from "@/components/ui/phone-field";
import { normalisePhone } from "@/lib/phone";

/** What is wrong with a full number, in words for staff. Null when it is complete. */
export function phoneProblem(e164: string): string | null {
  const p = normalisePhone(e164);
  // Nothing typed yet, or only a leading zero; the shared text for this case speaks to a customer.
  if (!p.national) return "Type the client's phone number.";
  return p.valid ? null : (p.reason ?? "Type the full phone number.");
}

/** The website's phone field, holding one full number ("+971500000177") instead of country and number apart. */
export function ClientPhone({ id, value, onChange, error }: { id?: string; value: string; onChange: (e164: string) => void; error?: string }) {
  const [start] = useState(() => {
    const country = COUNTRIES.filter((c) => value.startsWith(c.dialCode)).sort((a, b) => b.dialCode.length - a.dialCode.length)[0];
    return { code: country?.code, national: country ? value.slice(country.dialCode.length).trim() : "" };
  });
  const [national, setNational] = useState(start.national);
  return (
    <PhoneField
      id={id}
      label="Phone"
      required
      autoComplete="off"
      defaultCountry={start.code}
      value={national}
      onValueChange={(next, country) => {
        setNational(next);
        onChange(/\d/.test(next) ? normalisePhone(next, country.dialCode).e164 : "");
      }}
      error={error}
    />
  );
}
