import type { Metadata } from "next";
import { Logo } from "@/components/layout/logo";
import { PayClient } from "@/components/pay/pay-client";

const TITLE = "OUTLYY payment";

/** Fixed, so a chat's preview of the link says nothing about the booking. */
export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: TITLE,
  openGraph: { type: "website", siteName: "OUTLYY", title: TITLE, description: TITLE },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * `/pay`: the page a client opens from the link in our chat. The link is
 * `/pay#<token>`; browsers never send the fragment to a server, so this
 * response is the same for everyone and holds nothing about any booking.
 * Loading it only reads the state, so a link preview changes nothing: a payment
 * starts from the button alone. No analytics run here. The site's menu, footer
 * and cookie notice stay away through `isPayPath` in the root layout and header.
 */
export default function PayPage() {
  return (
    <div className="min-h-dvh bg-sand">
      <header className="border-b border-ink-200 bg-paper px-4 py-4">
        <div className="mx-auto max-w-md">
          <Logo href={null} />
        </div>
      </header>
      <div className="mx-auto max-w-md px-4 py-6">
        <PayClient />
      </div>
    </div>
  );
}
