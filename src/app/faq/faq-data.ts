import { SUPPORT_HOURS_SHORT } from "@/lib/claims";
import type { Faq } from "@/lib/types";

/**
 * FAQ content (frontend review 140, Batch 7, package B7-4; preview P26;
 * owner decision D-15: keep only answers that are true today).
 *
 * Five groups with plain headings. Each answer opens with the answer. Every
 * statement rests on the product as it is:
 *  - card payment on Stripe's hosted page, card data never reaches OUTLYY,
 *    card only (`src/server/payments/stripe/stripe-gateway.ts`);
 *  - prices include taxes and fees for instant tickets (`PRICE_NOTE.instant`);
 *  - an inquiry price is confirmed before payment, then paid through the
 *    payment link our team sends (`inquiry.service.ts`, `PRICE_NOTE.inquiry`);
 *  - pickup areas are listed on each experience (`pickupZones`);
 *  - support hours only, never a reply time (`SUPPORT_HOURS_SHORT`, D-1).
 *
 * Removed (D-15 and FR-18): the offline voucher answer, the tax collected at
 * source answer, the UPI failed-payment question (checkout takes cards only),
 * the deposit question and the gate-price question (non-answers that the code
 * cannot settle), and the unbacked claims about pickup zones, supplements
 * and vegetarian counters.
 *
 * Group ids are the old section ids, so links such as `/faq#inquiry`
 * (`IndicativePriceNote`) and `/faq#pickup` keep landing on the right group.
 * The page and its FAQPage JSON-LD are both built from `FAQ_GROUPS`, so the
 * two counts always match (`__tests__/faq-page.test.ts`).
 */

export interface FaqGroup {
  id: string;
  title: string;
  faqs: Faq[];
}

/** Prefix of every question id; the accordion builds `${FAQ_ID_PREFIX}-<slug of the question>`. */
export const FAQ_ID_PREFIX = "faq";

export const FAQ_GROUPS: readonly FaqGroup[] = [
  {
    id: "inquiry",
    title: "Booking and confirmation",
    faqs: [
      {
        q: "Why do some listings ask me to enquire?",
        a: "Because the operator has to check your date and price first. We confirm both with you before you pay. Listings you can book straight away go to checkout instead.",
      },
      {
        q: "How fast will I hear back?",
        a: `Within our hours, ${SUPPORT_HOURS_SHORT}. Our team replies on WhatsApp.`,
      },
      {
        q: "Does the price change?",
        a: "It can, until we confirm it. An inquiry price is an estimate until we check your date and options with the operator. If the total changes, we tell you why before you decide whether to pay.",
      },
      {
        q: "How quickly do I get my voucher?",
        a: "As soon as the operator confirms your place. Most tickets confirm the moment you pay; your tickets then come by email and on your booking page.",
      },
      {
        q: "What happens while the operator checks my date?",
        a: "For a ticket you paid for online, your card is held, not charged, until the operator confirms. If they can't confirm, the hold is released or the amount refunded automatically, and we tell you so you can choose another date or experience. For an inquiry, you pay nothing until we've confirmed.",
      },
    ],
  },
  {
    id: "payments",
    title: "Prices and paying",
    faqs: [
      {
        q: "Is the price I see really the price I pay?",
        a: "Yes for tickets you book online: prices include taxes and fees, and checkout shows the full total for your guests, options and extras before you pay. For an inquiry, we confirm the final amount before you pay.",
      },
      {
        q: "Which payment methods do you accept?",
        a: "Cards. Online checkout is Stripe's card payment page. For an inquiry, the payment link we send you shows how you can pay.",
      },
      {
        q: "Do you store my card details?",
        a: "No. Card details are entered on Stripe's page and never reach OUTLYY.",
      },
      {
        q: "How do I pay for an inquiry?",
        a: "With the payment link our team sends you, once we've confirmed the price and you decide to go ahead.",
      },
      {
        q: "Do you show prices in AED?",
        a: "Yes. Choose AED in the currency menu to see prices in dirhams. Check the payment currency before you pay.",
      },
    ],
  },
  {
    id: "pickup",
    title: "On the day",
    faqs: [
      {
        q: "How does hotel pickup work?",
        a: "When pickup is included, you give us your hotel or building name when you book. Your confirmation shows the meeting point, pickup time and instructions.",
      },
      {
        q: "Is my hotel covered?",
        a: "It depends on the experience. Each experience with pickup lists the areas it covers on its page, under \"Pickup areas covered\".",
      },
      {
        q: "What if the driver doesn't turn up?",
        a: "Use the contact details in your booking instructions. Have your booking reference and pickup location ready.",
      },
      {
        q: "Can you arrange a wheelchair-accessible vehicle?",
        a: "Ask us before you book. We check the vehicle and the venue access for your group.",
      },
    ],
  },
  {
    id: "cancellations",
    title: "Changes and cancellations",
    faqs: [
      {
        q: "How do I cancel?",
        a: "From your booking. Open Find your booking with your reference and the phone number or email you booked with; it shows the cancellation options and terms for your booking.",
      },
      {
        q: "Can I change the date instead?",
        a: "Sometimes. Ask us: a change depends on the operator's terms, availability and any fee.",
      },
      {
        q: "How long do refunds take?",
        a: "It depends on your bank or card provider. When a refund is due, it goes back to your original payment method.",
      },
    ],
  },
  {
    id: "food",
    title: "Food and dietary needs",
    faqs: [
      {
        q: "Is Jain food genuinely available?",
        a: "On some experiences. Look for a Jain meal option on the experience, and share your requirements when you enquire so we can confirm what the kitchen offers and how much notice it needs.",
      },
      {
        q: "Is 'vegetarian available' the same everywhere?",
        a: "No. It varies from one experience to another. Tell us your requirements when you enquire and we check them with the operator.",
      },
      {
        q: "What if my dietary requirement isn't met on the day?",
        a: "Use the contact details on your voucher while you're there. Tell us what was agreed and what was served.",
      },
    ],
  },
];

/** Every question on the page, in page order. */
export function allFaqs(groups: readonly FaqGroup[] = FAQ_GROUPS): Faq[] {
  return groups.flatMap((g) => g.faqs);
}

/** FAQPage structured data for exactly the questions the page renders. */
export function faqPageJsonLd(groups: readonly FaqGroup[] = FAQ_GROUPS) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: allFaqs(groups).map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}
