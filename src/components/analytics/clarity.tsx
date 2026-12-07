"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { getConsent, onConsentChange } from "@/lib/consent";
import { clarityProjectId, shouldRunClarity, startClarity, stopClarity, withdrawClarity } from "@/lib/clarity";

/**
 * Microsoft Clarity loader (analytics plan, batch O3; logic in src/lib/clarity.ts).
 *
 * Renders nothing. Loads the tag only when all three hold: a project id is
 * configured, the visitor has granted measurement consent, and the current
 * path is a public storefront page (`pathClass() === "public"`). Moving to a
 * sensitive or unmeasured page stops the recording; moving back resumes it.
 * Withdrawing consent stops it and deletes its cookies.
 */
export function Clarity() {
  const pathname = usePathname();
  const [measurement, setMeasurement] = useState<boolean | null>(null);

  useEffect(() => {
    setMeasurement(getConsent()?.measurement === true);
    return onConsentChange((next) => {
      setMeasurement(next.measurement);
      if (!next.measurement) withdrawClarity();
    });
  }, []);

  useEffect(() => {
    const id = clarityProjectId();
    if (!id || measurement === null) return;
    if (shouldRunClarity(id, measurement, pathname)) startClarity(id);
    else stopClarity();
  }, [measurement, pathname]);

  return null;
}
