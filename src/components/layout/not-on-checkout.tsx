"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** True on /checkout and anything under it: the enclosed checkout (CO-23). */
export function isCheckoutPath(pathname: string | null | undefined): boolean {
  return pathname === "/checkout" || Boolean(pathname?.startsWith("/checkout/"));
}

/**
 * Renders its children everywhere except inside the enclosed checkout, which
 * has no footer sitemap (checkout redesign batch 2, CO-23). Children stay
 * Server Components; only the gate is client-side.
 */
export function NotOnCheckout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (isCheckoutPath(pathname)) return null;
  return <>{children}</>;
}

/** True on the client's payment page, which carries only its own logo (plan 31 §2.26). */
export function isPayPath(pathname: string | null | undefined): boolean {
  return pathname === "/pay" || Boolean(pathname?.startsWith("/pay/"));
}

/** Renders its children everywhere except on the payment page: no footer, and no cookie choice, as nothing is measured there. */
export function NotOnPay({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (isPayPath(pathname)) return null;
  return <>{children}</>;
}

/** The other half: renders its children only inside the enclosed checkout. */
export function OnlyOnCheckout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (!isCheckoutPath(pathname)) return null;
  return <>{children}</>;
}
