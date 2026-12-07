import { CalendarCheck2, CreditCard, ShieldCheck, Smartphone, Tag } from "lucide-react";
import { WHATSAPP_HOURS_LINE } from "@/lib/claims";
import type { FulfilmentMode } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Trust modules.
 *
 * Every claim here maps to something the product actually does, because the
 * competitor we are beating is the customer's local travel agent, whose
 * advantage is trust. Vague reassurance ("book with confidence") is worth
 * nothing against that; specific, checkable promises are worth a great deal.
 *
 * `TrustMarquee`, `SocialProofStrip` and `WhyOutlyy` were removed with the
 * home page rebuild (frontend review 140, FR-15, FR-22, FR-27, FR-54; build
 * plan 11, B5-1): one "How booking works" band replaces the marquee, the
 * stat strip with no statistics and the icon cards.
 */

/**
 * Compact trust row for the ADP sidebar and the combo and inquiry pages.
 * By mode (FR-14): an instant listing is paid by card on Stripe's page; an
 * inquiry listing is checked with the operator first. Nothing here states a
 * reply time; WhatsApp gives its hours only (D-1).
 */
export function TrustSummary({ className, mode }: { className?: string; mode: FulfilmentMode }) {
  const items =
    mode === "instant"
      ? [
          { icon: Tag, label: "See your total before you pay" },
          { icon: CreditCard, label: "Pay by card on Stripe's payment page" },
          { icon: CalendarCheck2, label: "Cancellation terms on this page" },
          { icon: Smartphone, label: WHATSAPP_HOURS_LINE },
        ]
      : [
          { icon: ShieldCheck, label: "We check your date and price with the operator" },
          { icon: Tag, label: "See the confirmed total before you pay" },
          { icon: CalendarCheck2, label: "Cancellation terms on this page" },
          { icon: Smartphone, label: WHATSAPP_HOURS_LINE },
        ];
  return (
    <ul className={cn("space-y-2", className)}>
      {items.map((i) => (
        <li key={i.label} className="flex items-start gap-2.5 text-sm text-ink-700">
          <i.icon className="mt-0.5 h-4 w-4 shrink-0 text-lagoon-500" aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * The card marks for online payment: instant bookings are paid by card on
 * Stripe's page only (CO-12, FR-14). No wallet, UPI or EMI marks.
 */
export const CARD_METHODS = ["Visa", "Mastercard"] as const;

/** The marks of the methods a surface accepts. No default: each caller names what it really takes (FR-14). */
export function PaymentMethods({ className, methods }: { className?: string; methods: readonly string[] }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {methods.map(
        (m) => (
          <span
            key={m}
            className="rounded border border-ink-200 bg-paper px-2 py-1 text-xs font-semibold text-ink-600"
          >
            {m}
          </span>
        ),
      )}
    </div>
  );
}
