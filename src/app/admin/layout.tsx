import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Bricolage_Grotesque, Plus_Jakarta_Sans } from "next/font/google";
import { authService } from "@/server/services/auth.service";
import { env } from "@/server/lib/env";
import { ROLE_NAMES, type RoleCode } from "@/server/lib/permissions";
import { AdminShell } from "./_components/shell";

/**
 * Root layout for `/admin/**` (§19 §4).
 *
 * Layouts cannot see the pathname, so the split is by route group:
 *   (auth)     login / verify / enrol — rendered bare (no session).
 *   (console)  everything else — `(console)/layout.tsx` redirects to
 *              /admin/login when the session is missing.
 * This layout resolves the session once and wraps children in the shell only
 * when a session exists, so pages that live outside `(console)` (the Agent
 * Console's `/admin/inquiries`) still get the nav. The storefront Header and
 * Footer hide themselves under /admin (see `src/components/layout`).
 */

/**
 * Console type (owner decision 22 Dec 2026, "Customer site only"): the admin
 * and agent consoles keep the pairing the whole site used before the customer
 * site moved to the family page's system fonts. Same settings as before:
 *  Bricolage Grotesque, display, 600/700/800.
 *  Plus Jakarta Sans, body, variable.
 * Loaded here, so only /admin pages fetch and preload them. CONSOLE_TYPE puts
 * the faces and the old weight map back on :root (globals.css tokens), not on
 * the shell, so dialogs, menus and toasts portalled to <body> follow too. It is
 * unlayered, so it beats the theme layer's values; the utilities still read the
 * same variables, so `font-semibold` and friends work as before.
 */
const display = Bricolage_Grotesque({
  subsets: ["latin", "latin-ext"],
  display: "swap",
  weight: ["600", "700", "800"],
});

const body = Plus_Jakarta_Sans({
  subsets: ["latin", "latin-ext"],
  display: "swap",
});

const CONSOLE_TYPE = `:root{--font-headline:${display.style.fontFamily}, "Trebuchet MS", system-ui, sans-serif;--font-display:${display.style.fontFamily}, "Trebuchet MS", system-ui, sans-serif;--font-sans:${body.style.fontFamily}, ui-sans-serif, system-ui, -apple-system, sans-serif;--font-weight-bold:700;--font-weight-extrabold:800;--font-weight-black:900;--font-weight-heading:700;--font-feature-body:"cv11", "ss01";}`;

// A plain <style> in the tree, not a hoisted one (`href` + `precedence`): React
// never removes hoisted styles, so after a client-side move from /admin to the
// customer site they would keep the console faces there. This one unmounts
// with the console.
function ConsoleType() {
  return <style data-outlyy-console-type="">{CONSOLE_TYPE}</style>;
}

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "OUTLYY Admin" },
  robots: { index: false, follow: false },
};

export default async function AdminRootLayout({ children }: { children: ReactNode }) {
  const session = await authService.resolveCookies();
  if (!session) {
    return (
      <>
        <ConsoleType />
        {children}
      </>
    );
  }
  const { user, actor } = session;
  const primaryRole = (user.roles[0] as RoleCode | undefined) ?? undefined;
  return (
    <>
      <ConsoleType />
      <AdminShell
        user={{
          displayName: actor.displayName ?? user.fullName,
          email: user.email,
          roleLabel: primaryRole ? ROLE_NAMES[primaryRole] : "No role",
          // Names only — never the session or secrets (§19 §4).
          permissions: [...actor.permissions],
          deskOn: env().STAFF_DESK_ENABLED,
        }}
      >
        {children}
      </AdminShell>
    </>
  );
}
