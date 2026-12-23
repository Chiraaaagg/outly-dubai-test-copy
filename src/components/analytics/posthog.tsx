"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { ensureClientContext } from "@/lib/analytics";
import { getConsent, onConsentChange } from "@/lib/consent";
import { initPosthog, posthogKey, posthogWithdraw, shouldInitPosthog } from "@/lib/posthog-client";

/**
 * PostHog loader (analytics plan, batch O4; logic in src/lib/posthog-client.ts).
 *
 * Renders nothing. Initialises PostHog, once per page load, when a project
 * key is configured, the visitor has granted measurement consent and the
 * current page is measured (public or sensitive storefront; never /admin or
 * an unmeasured path). What may be sent from a sensitive page is decided per
 * event by `before_send`. Withdrawing consent opts PostHog out and deletes
 * its storage; a new grant in the same page opts back in.
 */
export function Posthog() {
  const pathname = usePathname();
  const [measurement, setMeasurement] = useState<boolean | null>(null);

  useEffect(() => {
    setMeasurement(getConsent()?.measurement === true);
    return onConsentChange((next) => {
      setMeasurement(next.measurement);
      if (!next.measurement) posthogWithdraw();
    });
  }, []);

  useEffect(() => {
    const key = posthogKey();
    if (!shouldInitPosthog(key, measurement === true, pathname)) return;
    // Mints `outlyy_aid` if this is the first measured page after consent; it becomes the distinct id.
    void initPosthog(key, ensureClientContext().anonId);
  }, [measurement, pathname]);

  return null;
}
