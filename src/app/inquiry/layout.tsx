import type { Metadata } from "next";

/** Client-rendered route — metadata lives in this layout instead of the page. */
export const metadata: Metadata = {
  title: { default: "Request availability & price", template: "%s | OUTLYY" },
  description:
    "Tell us who to reply to. We check your dates with the operator and send one total price. Nothing is charged until you say yes.",
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
