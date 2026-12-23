"use client";

import { usePathname } from "next/navigation";
import { CalendarDays, Heart, House, Inbox, UserRound } from "lucide-react";
import { NavTabs } from "@/components/ui/nav-tabs";
import { SignOutButton } from "./sign-out-button";

/**
 * The account tabs, in order. "Saved" is the public `/saved` list (the
 * header heart goes to the same page); `/account/saved` redirects there.
 */
export const ACCOUNT_TABS = [
  { label: "Overview", href: "/account", icon: House },
  { label: "Trips", href: "/account/bookings", icon: CalendarDays },
  { label: "Inquiries", href: "/account/inquiries", icon: Inbox },
  { label: "Saved", href: "/saved", icon: Heart },
  { label: "Profile", href: "/account/profile", icon: UserRound },
] as const;

/** Whether `href` is the tab for `pathname`: Overview only on `/account` itself, the others on their path and below. */
export function isCurrentTab(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) return false;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (href === "/account") return path === "/account";
  return path === href || path.startsWith(`${href}/`);
}

/**
 * Account tabs (owner pick 29, Underline Tabs with Icons by coss.com, as page
 * links): Overview · Trips · Inquiries · Saved · Profile, then Sign out at the
 * end of the row. The current page is marked with `aria-current="page"`; on
 * phones the row scrolls sideways with the current tab in view.
 */
export function AccountNav() {
  const pathname = usePathname();
  return (
    <NavTabs
      label="Account"
      className="mb-6"
      items={ACCOUNT_TABS.map(({ label, href, icon: Icon }) => ({
        label,
        href,
        icon: <Icon />,
        current: isCurrentTab(pathname, href),
      }))}
      end={<SignOutButton />}
    />
  );
}
