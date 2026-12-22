"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { NAV_TAB_ITEM_CLASS } from "@/components/ui/nav-tabs";
import { logoutCustomer } from "@/lib/api";
import { clearAnalyticsIdentity } from "@/lib/analytics-identity";
import { cn } from "@/lib/utils";

/**
 * POST /api/auth/logout clears both cookies and revokes the session row.
 *
 * Sits last in the account tab row, drawn like a tab (icon above the label,
 * 44px) but underlined as a text button, so it never reads as a page.
 */
export function SignOutButton() {
  const router = useRouter();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);

  const signOut = async () => {
    setBusy(true);
    try {
      await logoutCustomer();
      // Forget the account id in GA4 and PostHog (D4); the next page is anonymous again.
      clearAnalyticsIdentity();
      router.replace("/");
      router.refresh();
    } catch {
      setBusy(false);
      toast({ tone: "error", title: "Couldn't sign you out", body: "Try again in a moment." });
    }
  };

  return (
    <button
      type="button"
      onClick={() => void signOut()}
      disabled={busy}
      aria-busy={busy || undefined}
      className={cn(
        NAV_TAB_ITEM_CLASS,
        "border-transparent text-ink-700 hover:text-ink-900 disabled:opacity-55",
      )}
    >
      <span aria-hidden="true" className="flex size-4 items-center justify-center opacity-60 [&_svg]:size-4">
        <LogOut />
      </span>
      <span className="underline underline-offset-2">{busy ? "Signing out…" : "Sign out"}</span>
    </button>
  );
}
