"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BarChart3, ClipboardList, FolderTree, GitMerge, Inbox, LayoutDashboard, ListTree, LogOut, Menu, Package, Receipt, ScrollText, Settings, Ticket, Upload, Users, X } from "lucide-react";
import { deskUnread } from "@/app/admin/_actions/desk";
import { reach } from "@/app/admin/_components/desk/home/reach";
import { setDeskUnread, useDeskUnread } from "@/app/admin/_components/desk/home/unread";
import { usePoll } from "@/app/admin/_components/desk/home/use-poll";
import { Logo } from "@/components/layout/logo";
import { cn } from "@/lib/utils";

/**
 * Admin console shell: left rail on desktop, top bar with a disclosure menu on
 * mobile. Receives only plain data from the server layout (display name, role
 * label, permission names as strings) — never session material.
 *
 * Nav items are hidden when the user lacks the permission; every page enforces
 * the same permission server-side (`_lib/guard.ts`). The sidebar-plus-mobile-
 * disclosure layout is the conventional admin shape, built on OUTLYY tokens
 * (sand ground, paper rail, sun accent, 44px targets); nothing was copied
 * from an external pattern library.
 */

export interface ShellUser {
  displayName: string;
  email: string;
  /** Human role label, e.g. "Administrator". */
  roleLabel: string;
  permissions: string[];
  /** `STAFF_DESK_ENABLED`. The Desk item shows only when this is true. */
  deskOn?: boolean;
}

interface NavItem {
  href: string;
  label: string;
  icon: typeof Inbox;
  /** Required permission; undefined = everyone signed in. */
  permission?: string;
  /** Match only the exact path (for `/admin`). */
  exact?: boolean;
}

const DESK_HREF = "/admin/desk";
const DESK_POLL_MS = 30_000;

const NAV: NavItem[] = [
  { href: DESK_HREF, label: "Desk", icon: Ticket, permission: "desk.use" },
  { href: "/admin/inquiries", label: "Inquiries", icon: Inbox },
  { href: "/admin/bookings", label: "Bookings", icon: ClipboardList, permission: "orders.view_all" },
  { href: "/admin/fiscal", label: "Fiscal", icon: Receipt, permission: "payments.reconcile" },
  { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/admin/users", label: "Users", icon: Users, permission: "users.manage" },
  { href: "/admin/settings", label: "Settings", icon: Settings, permission: "settings.edit" },
  { href: "/admin/audit", label: "Audit", icon: ScrollText, permission: "audit.view" },
  { href: "/admin/activities", label: "Activities", icon: ListTree, permission: "products.edit" },
  { href: "/admin/categories", label: "Categories", icon: FolderTree, permission: "products.edit" },
  { href: "/admin/imports", label: "Imports", icon: Upload, permission: "imports.run" },
  { href: "/admin/products", label: "Fulfilment", icon: Package, permission: "products.edit" },
  { href: "/admin/suppliers/traveldesk", label: "TravelDesk", icon: GitMerge, permission: "suppliers.manage" },
  { href: "/admin/analytics", label: "Analytics", icon: BarChart3, permission: "analytics.view" },
];

function visibleNav(permissions: string[], deskOn: boolean) {
  const set = new Set(permissions);
  return NAV.filter((n) => (n.href !== DESK_HREF || deskOn) && (!n.permission || set.has("*") || set.has(n.permission)));
}

/**
 * The unread count of the Desk item. Asked on every page change and every 30
 * seconds while the tab is in front; never when the item is not there.
 */
function useDeskBadge(ask: boolean, pathname: string): number {
  const refresh = useCallback(async () => {
    if (!ask) return;
    const r = await reach(deskUnread);
    // A refusal (no network, a busy server) keeps the number that is on screen.
    if (r.ok) setDeskUnread(r.data);
  }, [ask]);
  useEffect(() => void refresh(), [pathname, refresh]);
  usePoll(() => void refresh(), ask ? DESK_POLL_MS : null);
  return useDeskUnread();
}

export function AdminShell({ user, children }: { user: ShellUser; children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const items = visibleNav(user.permissions, user.deskOn === true);
  const unread = useDeskBadge(items.some((n) => n.href === DESK_HREF), pathname);

  useEffect(() => setOpen(false), [pathname]);

  const isActive = (item: NavItem) => (item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(item.href + "/"));

  const navLinks = (
    <ul className="space-y-0.5">
      {items.map((item) => {
        const Icon = item.icon;
        const active = isActive(item);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] px-3 text-[0.95rem] font-semibold transition-colors",
                active ? "bg-sun-50 text-sun-700" : "text-ink-700 hover:bg-ink-100 hover:text-ink-900",
              )}
            >
              <Icon className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
              {item.label}
              {item.href === DESK_HREF && unread > 0 && (
                <span className="ml-auto min-w-5 rounded-full bg-sun-500 px-1.5 text-center text-xs leading-5 font-bold tnum text-ink-900">
                  <span aria-hidden="true">{unread > 99 ? "99+" : unread}</span>
                  <span className="sr-only">, {unread} waiting for you</span>
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );

  const userBlock = (
    <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-ink-200 bg-shell/60 p-2.5">
      <div className="min-w-0">
        <p className="truncate text-sm font-bold text-ink-900">{user.displayName}</p>
        <p className="truncate text-xs text-ink-600">{user.roleLabel}</p>
      </div>
      <SignOutButton />
    </div>
  );

  return (
    <div data-density="compact" className="min-h-dvh bg-sand text-ink-900 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      {/* Desktop rail */}
      <aside className="hidden border-r border-ink-200 bg-paper lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:gap-4 lg:p-4">
        <div className="flex items-center gap-2 px-1">
          <Logo />
          <span className="rounded-full bg-ink-900 px-2 py-0.5 text-2xs font-extrabold uppercase tracking-wider text-dune-200">Admin</span>
        </div>
        <nav aria-label="Admin" className="flex-1">
          {navLinks}
        </nav>
        {userBlock}
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 border-b border-ink-200 bg-paper lg:hidden">
        <div className="flex min-h-14 items-center justify-between gap-2 px-3">
          <div className="flex items-center gap-2">
            <Logo />
            <span className="rounded-full bg-ink-900 px-2 py-0.5 text-2xs font-extrabold uppercase tracking-wider text-dune-200">Admin</span>
          </div>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="admin-mobile-nav"
            className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-control)] text-ink-800 hover:bg-ink-100"
          >
            {open ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
            <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
          </button>
        </div>
        {open && (
          <nav id="admin-mobile-nav" aria-label="Admin" className="space-y-3 border-t border-ink-200 p-3">
            {navLinks}
            {userBlock}
          </nav>
        )}
      </header>

      <div className="min-w-0">
        <div className="mx-auto w-full max-w-7xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">{children}</div>
      </div>
    </div>
  );
}

/** POSTs the logout route (which revokes the DB session and clears cookies), then leaves. */
export function SignOutButton({ className }: { className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    try {
      await fetch("/api/admin/auth/logout", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" } });
    } finally {
      router.replace("/admin/login");
      router.refresh();
    }
  };
  return (
    <button
      type="button"
      onClick={signOut}
      disabled={busy}
      className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-700 hover:bg-ink-100 disabled:opacity-60", className)}
    >
      <LogOut className="h-4.5 w-4.5" aria-hidden="true" />
      <span className="sr-only">Sign out</span>
    </button>
  );
}
