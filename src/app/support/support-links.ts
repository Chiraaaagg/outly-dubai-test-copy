import type { LinkListItem } from "@/components/ui/link-list";

/**
 * The five problems people come here with (preview P24). FAQ links name a
 * question id (`faq-<slug of the question>`, built by the FAQ accordion) or
 * a group id; `__tests__/support-page.test.ts` checks each one exists.
 */
export const SUPPORT_PROBLEMS: readonly LinkListItem[] = [
  { label: "My driver hasn't arrived", href: "/faq#faq-what-if-the-driver-doesn-t-turn-up" },
  { label: "Change or cancel a booking", href: "/faq#cancellations" },
  { label: "A payment problem", href: "/faq#payments" },
  { label: "Meals or dietary needs weren't met", href: "/faq#faq-what-if-my-dietary-requirement-isn-t-met-on-the-day" },
  { label: "I need a GST invoice", href: "/contact" },
];
