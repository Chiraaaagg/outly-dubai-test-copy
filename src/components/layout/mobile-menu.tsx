"use client";

/**
 * Mobile menu (frontend review 140, package B6-2, owner pick 25; FR-26, FR-51,
 * FR-53; preview P00 "Mobile menu open").
 *
 * Built on the shared `Sheet` (wensity Drawer, package F-1, pick 18) as a right
 * drawer, so it inherits the dialog role, the focus trap, Escape, the 44px close
 * button (the first control in tab order, right after the "Menu" title), scroll
 * lock and the `inert` page behind. No new component was retrieved for pick 25.
 *
 * Rows are plain text links without emoji or icons, at least 44px tall, in three
 * groups named for what they hold: "Browse", "Ideas by traveller" and
 * "Account and help". Every link the old overlay carried is kept, including
 * "Saved activities" and the booking and help links that moved here from the
 * removed top bar (Batch 1).
 */

import { useEffect, useId } from "react";
import { SiteLink as Link } from "@/components/ui/site-link";
import { Sheet } from "@/components/ui/sheet";
import { CurrencyToggle } from "@/components/commerce/price";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { useSlimCatalog } from "@/lib/catalog/client";
import { cn } from "@/lib/utils";

interface MenuLink {
  label: string;
  href: string;
}

/** Browse, before and after the catalogue categories. */
const BROWSE_FIRST: MenuLink[] = [{ label: "All experiences", href: "/activities" }];
const BROWSE_LAST: MenuLink[] = [
  { label: "Travelling this week", href: "/last-minute-dubai-activities" },
  { label: "Abu Dhabi", href: "/abu-dhabi-day-tours-from-dubai" },
];

/** Ideas by traveller: the four collections, labelled as in preview P00. */
const TRAVELLER_LINKS: MenuLink[] = [
  { label: "With kids", href: "/collections/dubai-with-kids" },
  { label: "Couples", href: "/collections/dubai-honeymoon" },
  { label: "Travelling with parents", href: "/collections/senior-friendly" },
  { label: "Vegetarian and Jain meals", href: "/collections/jain-veg-friendly" },
];

function accountLinks(signedIn: boolean): MenuLink[] {
  return [
    signedIn ? { label: "Your account", href: "/account" } : { label: "Sign in", href: "/login" },
    { label: "My inquiries", href: signedIn ? "/account/inquiries" : "/login?next=%2Faccount%2Finquiries" },
    { label: "Track an inquiry", href: "/inquiry/track" },
    { label: "Booking status", href: "/manage-booking" },
    { label: "Saved activities", href: "/saved" },
    { label: "Help", href: "/support" },
  ];
}

/** Full height, about 88% of a phone's width, never wider than 24rem. */
const PANEL_CLASS = "w-[88%] max-w-sm";

/** One text row: 44px or taller, visible focus, no icon. */
const ROW_CLASS =
  "flex min-h-11 items-center rounded-xl px-2.5 py-2.5 text-[0.95rem] font-semibold text-ink-800 hover:bg-shell focus-visible:outline-3 focus-visible:outline-offset-[-3px] focus-visible:outline-ink-800 aria-[current=page]:bg-shell aria-[current=page]:text-ink-900";

/** The breakpoint at which the menu button is hidden and the desktop nav shows. */
const DESKTOP_QUERY = "(min-width: 1024px)";

export function MobileMenu({
  open,
  onClose,
  onNavigate,
  signedIn,
  pathname,
}: {
  open: boolean;
  /** Closed by the visitor (close button, Escape, a tap outside): focus goes back to the menu button. */
  onClose: () => void;
  /** Closed because a link was followed or the window grew past the menu's breakpoint. */
  onNavigate: () => void;
  signedIn: boolean;
  pathname: string | null;
}) {
  // The menu button is hidden from `lg`; a menu left open while the window grows is closed.
  useEffect(() => {
    if (!open) return;
    const query = window.matchMedia(DESKTOP_QUERY);
    if (query.matches) {
      onNavigate();
      return;
    }
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) onNavigate();
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [open, onNavigate]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Menu"
      variant="drawer"
      className={PANEL_CLASS}
      footer={
        <div className="space-y-3">
          <CurrencyToggle />
          <WhatsAppButton block context={{ intent: "general", placement: "mobile_menu" }} />
        </div>
      }
    >
      <MenuGroups signedIn={signedIn} pathname={pathname} onNavigate={onNavigate} />
    </Sheet>
  );
}

/** Rendered only while the Sheet is open, so the catalogue is read then and not on every page. */
function MenuGroups({
  signedIn,
  pathname,
  onNavigate,
}: {
  signedIn: boolean;
  pathname: string | null;
  onNavigate: () => void;
}) {
  const { categories } = useSlimCatalog();
  const browse: MenuLink[] = [
    ...BROWSE_FIRST,
    ...categories.map((c) => ({ label: c.shortName, href: `/categories/${c.slug}` })),
    ...BROWSE_LAST,
  ];

  return (
    <nav aria-label="Main" className="-mx-2 space-y-5">
      {/* The categories arrive a moment after the drawer opens. Reserving the list's height
          (1 + 8 categories + 2 rows of 44px, 2px apart = 504px) keeps the groups below
          from being pushed down when they do (review N N-11). */}
      <MenuGroup
        title="Browse"
        links={browse}
        pathname={pathname}
        onNavigate={onNavigate}
        listClassName="min-h-[31.5rem]"
      />
      <MenuGroup title="Ideas by traveller" links={TRAVELLER_LINKS} pathname={pathname} onNavigate={onNavigate} />
      <MenuGroup title="Account and help" links={accountLinks(signedIn)} pathname={pathname} onNavigate={onNavigate} />
    </nav>
  );
}

function MenuGroup({
  title,
  links,
  pathname,
  onNavigate,
  listClassName,
}: {
  title: string;
  links: MenuLink[];
  pathname: string | null;
  onNavigate: () => void;
  listClassName?: string;
}) {
  const headingId = useId();
  return (
    <div>
      <h3 id={headingId} className="mb-1 px-2.5 text-sm font-bold text-ink-600">
        {title}
      </h3>
      <ul aria-labelledby={headingId} className={cn("space-y-0.5", listClassName)}>
        {links.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={pathname === item.href ? "page" : undefined}
              className={ROW_CLASS}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
