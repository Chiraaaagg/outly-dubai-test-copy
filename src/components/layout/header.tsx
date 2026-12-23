"use client";

import { SiteLink as Link } from "@/components/ui/site-link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Heart, Menu, ShoppingBag, User } from "lucide-react";
import { Logo } from "./logo";
import { CheckoutHeader } from "./checkout-header";
import { isCheckoutPath, isPayPath } from "./not-on-checkout";
import { MobileMenu } from "./mobile-menu";
import { HeaderSearch } from "@/components/commerce/search-box";
import { CurrencyToggle } from "@/components/commerce/price";
import { WhatsAppButton } from "@/components/commerce/whatsapp";
import { SHEET_EXIT_MS } from "@/components/ui/sheet";
import { useApp } from "@/components/providers/app-provider";
import { useCustomerHint } from "@/lib/use-customer-hint";
import { cn } from "@/lib/utils";

const PRIMARY_NAV = [
  { label: "Desert safaris", href: "/categories/desert-safari" },
  { label: "Attractions", href: "/categories/dubai-attractions" },
  { label: "Cruises & yachts", href: "/categories/cruises-yachts" },
  { label: "Theme parks", href: "/categories/theme-parks" },
  { label: "Combos", href: "/dubai-attraction-combos" },
  { label: "Luxury", href: "/categories/luxury-experiences" },
];

const SECONDARY_NAV = [
  { label: "Travelling this week", href: "/last-minute-dubai-activities" },
  { label: "With kids", href: "/collections/dubai-with-kids" },
  { label: "Honeymoon", href: "/collections/dubai-honeymoon" },
  { label: "Jain & pure veg", href: "/collections/jain-veg-friendly" },
  { label: "With parents", href: "/collections/senior-friendly" },
  { label: "Abu Dhabi", href: "/abu-dhabi-day-tours-from-dubai" },
];

export function Header() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const { cart, wishlist, hydrated } = useApp();
  // Shared with the inquiry form, which signs people in mid-flow and needs the
  // same read of the same cookie.
  const { signedIn } = useCustomerHint(pathname);
  const accountHref = signedIn ? "/account" : "/login";
  const accountLabel = signedIn ? "Your account" : "Sign in";

  // Focus goes back to the menu button when the visitor dismisses the menu (close
  // button, Escape, a tap outside), not when a link in it is followed.
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const closeMenu = useCallback(() => {
    returnFocus.current = true;
    setMenuOpen(false);
  }, []);
  const leaveMenu = useCallback(() => {
    returnFocus.current = false;
    setMenuOpen(false);
  }, []);

  useEffect(() => leaveMenu(), [pathname, leaveMenu]);

  // The Sheet returns focus to the element focused before it opened. Safari does not
  // focus a tapped button, so when focus is left on nothing after the exit motion,
  // the menu button takes it.
  useEffect(() => {
    if (menuOpen || !returnFocus.current) return;
    returnFocus.current = false;
    const timer = window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body) menuButtonRef.current?.focus();
    }, SHEET_EXIT_MS + 40);
    return () => window.clearTimeout(timer);
  }, [menuOpen]);

  const cartCount = hydrated ? cart.length : 0;
  const savedCount = hydrated ? wishlist.length : 0;

  // The admin console renders its own shell (src/app/admin/layout.tsx).
  if (pathname?.startsWith("/admin")) return null;
  // The payment page a client opens from our chat has its own logo bar and nothing that leads away.
  if (isPayPath(pathname)) return null;
  // The enclosed checkout (CO-23): logo, "Secure checkout" and Help only.
  if (isCheckoutPath(pathname)) return <CheckoutHeader />;

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-ink-900 focus:px-4 focus:py-3 focus:text-sm focus:font-bold focus:text-white"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-50 border-b border-ink-200 bg-sand/95 backdrop-blur supports-[backdrop-filter]:bg-sand/80">
        <div className="container-page">
          <div className="flex h-16 items-center gap-3 lg:gap-6">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              className="-ml-2 flex h-11 w-11 items-center justify-center rounded-full text-ink-800 hover:bg-ink-100 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink-800 lg:hidden"
            >
              <Menu aria-hidden="true" className="h-6 w-6" />
            </button>

            <Logo />

            <div className="hidden min-w-0 flex-1 lg:block">
              <HeaderSearch />
            </div>

            <div className="ml-auto flex items-center gap-1 lg:ml-0 lg:gap-2">
              <CurrencyToggle className="hidden sm:inline-flex" />

              <Link
                href="/saved"
                className="relative flex h-11 w-11 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100"
                aria-label={`Saved activities${savedCount ? ` (${savedCount})` : ""}`}
              >
                <Heart className="h-5 w-5" />
                {savedCount > 0 && <Dot>{savedCount}</Dot>}
              </Link>

              <Link
                href="/cart"
                className="relative flex h-11 w-11 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100"
                aria-label={`Your trip${cartCount ? ` (${cartCount} activities)` : ""}`}
              >
                <ShoppingBag className="h-5 w-5" />
                {cartCount > 0 && <Dot>{cartCount}</Dot>}
              </Link>

              <Link
                href={accountHref}
                className="hidden h-11 w-11 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100 sm:flex"
                aria-label={accountLabel}
              >
                <User className="h-5 w-5" />
              </Link>

              <WhatsAppButton
                size="sm"
                className="hidden xl:inline-flex"
                context={{ intent: "general", placement: "header" }}
                label="WhatsApp us"
              />
            </div>
          </div>

          {/* Mobile search sits under the bar so the tap target is full-width. */}
          <div className="pb-3 lg:hidden">
            <HeaderSearch />
          </div>

          <nav aria-label="Categories" className="hidden lg:block">
            <ul className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-2">
              {PRIMARY_NAV.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className={cn(
                      "flex min-h-11 items-center whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold transition-colors",
                      pathname === item.href
                        ? "bg-ink-900 text-white"
                        : "text-ink-700 hover:bg-ink-100",
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
              <li aria-hidden="true" className="mx-1 h-4 w-px bg-ink-200" />
              {SECONDARY_NAV.slice(0, 4).map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="flex min-h-11 items-center whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>

      <MobileMenu
        open={menuOpen}
        onClose={closeMenu}
        onNavigate={leaveMenu}
        signedIn={signedIn}
        pathname={pathname}
      />
    </>
  );
}

function Dot({ children }: { children: React.ReactNode }) {
  return (
    <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-sun-500 px-1 text-xs font-bold tnum text-ink-900">
      {children}
    </span>
  );
}
