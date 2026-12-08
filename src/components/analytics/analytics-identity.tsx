"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { AUTH_CHANGED_EVENT } from "@/lib/analytics";
import { onConsentChange } from "@/lib/consent";
import { clearAnalyticsIdentity, syncAnalyticsIdentity } from "@/lib/analytics-identity";

/**
 * The signed-in customer's id from GET /api/auth/me; nothing else from the
 * response is used. A plain fetch rather than `fetchMe` from `src/lib/api`,
 * which would pull the whole client API module into every page's bundle.
 */
async function accountId(): Promise<unknown> {
  const res = await fetch("/api/auth/me", { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store" });
  if (!res.ok) throw new Error(`auth/me ${res.status}`);
  const body = (await res.json()) as { customer?: { id?: unknown } };
  return body.customer?.id;
}

/**
 * Account id sync for GA4 and PostHog (owner decision D4; logic in
 * src/lib/analytics-identity.ts). Renders nothing. Runs on every navigation
 * (sign-out and session expiry show up as a missing signed-in hint), after a
 * sign-in event, and when consent changes.
 */
export function AnalyticsIdentity() {
  const pathname = usePathname();

  useEffect(() => {
    void syncAnalyticsIdentity(accountId);
  }, [pathname]);

  useEffect(() => {
    const onAuth = () => void syncAnalyticsIdentity(accountId, { refresh: true });
    window.addEventListener(AUTH_CHANGED_EVENT, onAuth);
    const off = onConsentChange((next) => {
      if (next.measurement) void syncAnalyticsIdentity(accountId);
      else clearAnalyticsIdentity();
    });
    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuth);
      off();
    };
  }, []);

  return null;
}
