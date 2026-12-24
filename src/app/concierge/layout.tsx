import type { Metadata } from "next";
import { SUPPORT_HOURS_SHORT } from "@/lib/claims";

/** Client-rendered route — metadata lives in this layout instead of the page. */
export const metadata: Metadata = {
  title: "Concierge & private itineraries",
  description: `Private yacht charters, helicopter flights and bespoke Dubai itineraries. Tell us what you want and we reply on WhatsApp or email, ${SUPPORT_HOURS_SHORT}.`,
  robots: { index: true, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
