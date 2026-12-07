import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Breadcrumbs } from "@/components/ui/primitives";
import { AccountNav } from "./_components/account-nav";
import { requireCustomer } from "./_lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false },
};

/**
 * Account shell (customer-auth contract §4; preview spec P21).
 *
 * Server Component. Resolves the customer session from the httpOnly cookie
 * and redirects to /login when there is none — pages under here can assume a
 * signed-in customer.
 *
 * One neutral H1, "Your account", with the masked phone or email the customer
 * signed in with, and "Add your name" while no name is stored. No sales
 * button. Tabs: Overview · Trips · Inquiries · Saved · Profile, with Sign out
 * at the end of the tab row (owner pick 29).
 */
export default async function AccountLayout({ children }: { children: ReactNode }) {
  const { customer } = await requireCustomer("/account");
  const signedInWith = customer.phoneMasked ?? customer.emailMasked ?? null;
  const named = Boolean(customer.firstName?.trim() || customer.fullName?.trim());

  return (
    <div className="container-page py-6 pb-20" data-clarity-mask="true">
      <Breadcrumbs items={[{ label: "Dubai", href: "/" }, { label: "Account" }]} className="mb-3" />

      <div className="mb-5 min-w-0">
        <h1 className="text-[1.75rem] sm:text-3xl">Your account</h1>
        {(signedInWith || !named) && (
          <p className="mt-1 text-base text-ink-700 [overflow-wrap:anywhere]">
            {signedInWith && (
              <>
                Signed in with <span className="tnum">{signedInWith}</span>.
              </>
            )}
            {signedInWith && !named ? " " : null}
            {!named && (
              <Link href="/account/profile" className="relative font-bold text-sun-700 underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']">
                Add your name
              </Link>
            )}
          </p>
        )}
      </div>

      <AccountNav />

      {children}
    </div>
  );
}
