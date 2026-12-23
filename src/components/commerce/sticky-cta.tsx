"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { landingBarVisible } from "@/lib/catalog/landing-layout";

/**
 * Sticky landing bar for phones (frontend review 140, FR-34, FR-15; preview
 * spec P07; build plan 11, B5-3), on the shared sticky bar shell
 * (`ui/sticky-action-bar.tsx`, contract 1.2).
 *
 * Shown only on a page with one clear action (a ticket page's "Book now"),
 * and only once that in-page action has scrolled up out of view; hidden and
 * `inert` while it is on screen. One action, no WhatsApp button beside it, no
 * reply-time figure. Never shown together with the compare tray: no landing
 * page renders the tray. Hidden from `lg`, where the page action is always
 * near.
 *
 * `summary` is drawn by the page (the lead option's price through the price
 * component), so this file never computes or formats a price.
 */
export function StickyLandingCTA({
  label,
  summary,
  actionLabel,
  href,
  watchId,
}: {
  /** Names the bar's region, e.g. "Dubai Frame tickets". */
  label: string;
  /** Left side: the lead option's price, as the page shows it. */
  summary?: ReactNode;
  actionLabel: string;
  href: string;
  /** Id of the in-page action the bar stands in for. */
  watchId: string;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const target = document.getElementById(watchId);
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(
        landingBarVisible(entry ? { isIntersecting: entry.isIntersecting, top: entry.boundingClientRect.top } : null),
      );
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [watchId]);

  return (
    <StickyActionBar
      label={label}
      visible={visible}
      className="lg:hidden"
      summary={summary}
      action={
        <ButtonLink href={href} size="md">
          {actionLabel}
        </ButtonLink>
      }
    />
  );
}
