"use client";

import { openConsentSettings } from "@/lib/consent";

/**
 * Reopens the consent banner. Withdrawing consent has to be as easy as giving
 * it, so this sits in the footer next to the policy links on every page.
 *
 * Frontend review 140, package B6-3: the button takes focus before it opens
 * the banner (Safari does not focus a button on click), so the banner knows
 * where to send focus back after a choice. The banner moves focus to its own
 * heading when it opens.
 */
export function CookieSettingsLink({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.currentTarget.focus();
        openConsentSettings();
      }}
      className={className}
    >
      Cookie settings
    </button>
  );
}
