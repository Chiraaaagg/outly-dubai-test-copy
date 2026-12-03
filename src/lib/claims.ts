/**
 * Claims register and shared customer statements (frontend review 140,
 * build plan 07 §1.1).
 *
 * Every promise the storefront makes about hours, payment, price or
 * confirmation is either one of the constants below or is backed by a field
 * the page reads. `CLAIMS` records each decision with its source; the
 * banned-phrase test (`src/lib/__tests__/banned-phrases.test.ts`) fails when a
 * removed claim reappears in customer-facing source.
 *
 * Pure constants: no imports, so client, server and tests can all read it.
 */

/** Support hours in short form. Mirrors `siteConfig.supportHours` and `SLA` in `lib/inquiry`. */
export const SUPPORT_HOURS_SHORT = "10am–6pm GST, Mon–Sat";

/** The one reply line for WhatsApp: hours only, never a number of minutes (D-1). */
export const WHATSAPP_HOURS_LINE = "WhatsApp replies 10am–6pm GST, Mon–Sat";

export const FOOTER_STATEMENT = "Dubai tours and tickets, with your date and price checked before you pay.";

/** Signed by the owner in chat on 2 Dec 2026 (plan 07 §6.1, O-1). */
export const PAYMENT_STATEMENT =
  "Tickets you book online are paid by card on Stripe's payment page. For experiences we check first, we confirm your date and total price before you pay anything.";

/** The note under a price, by what the price means. Chosen by `priceDisplayFor().note`. */
export const PRICE_NOTE = {
  instant: "Taxes and fees included.",
  inquiry: "Indicative. We confirm the final price before you pay.",
  onRequest: "Tell us your date and group size. We reply with one total price.",
} as const;

export interface HowBookingStep {
  /** Bold opening words of the step. */
  lead: string;
  /** The rest of the sentence, when there is one. Full text is `lead + " " + rest`. */
  rest?: string;
}

/** Owner's wording, instant-first (owner decisions 2026-12-02, change 1). */
export const HOW_BOOKING_WORKS: readonly HowBookingStep[] = [
  { lead: "Choose a date and guests." },
  {
    lead: "Book and get confirmed straight away.",
    rest: "Most tickets confirm the moment you pay. A few experiences need us to check the price and your place with the operator first; the listing tells you before you start.",
  },
  { lead: "Pay, then get your tickets", rest: "by email and on your booking page." },
];

/* ---------------------------------------------------------------------------
 * Claims register (plan 07 §6.3)
 * ------------------------------------------------------------------------ */

export type ClaimStatus = "kept" | "removed" | "needs_owner";

export interface ClaimEntry {
  id: string;
  text: string;
  status: ClaimStatus;
  /** The field, code path or owner decision the claim rests on. */
  source: string;
  /** ISO date of the decision (or of the draft, while `needs_owner`). */
  decidedOn: string;
}

/**
 * One row per claim in plan 07 §6.3. A `needs_owner` row keeps
 * `claims.test.ts` failing on purpose: the branch cannot merge until the
 * owner signs (O-1, O-2) and the row becomes `kept` or `removed`.
 */
export const CLAIMS: readonly ClaimEntry[] = [
  {
    id: "support-hours",
    text: "Support hours 10am–6pm GST, Mon–Sat",
    status: "kept",
    source: "siteConfig.supportHours; SLA in lib/inquiry",
    decidedOn: "2026-12-02",
  },
  {
    id: "reply-time",
    text: "Reply in 30 minutes / 8 minutes / 2 hours / one working day",
    status: "removed",
    source: "D-1 (fix plan 02 §6, approved at default)",
    decidedOn: "2026-12-02",
  },
  {
    id: "instant-confirmation",
    text: "Instant confirmation",
    status: "kept",
    source: "Owner change 1; shown only where isInstantConfirmation() (fulfilmentMode and confirmation fields); see O-4",
    decidedOn: "2026-12-02",
  },
  {
    id: "free-cancellation",
    text: "Free cancellation",
    status: "kept",
    source: "Field: freeCancellationHours > 0",
    decidedOn: "2026-12-02",
  },
  {
    id: "reference-price-and-urgency-badges",
    text: "Struck price, \"save %\", \"Bestseller\", \"In demand\", \"Selling fast\"",
    status: "removed",
    source: "D-4 (no recorded source; referencePriceFor() returns null until one exists, B-8)",
    decidedOn: "2026-12-02",
  },
  {
    id: "combo-saving",
    text: "Combo saving",
    status: "kept",
    source: "Owner change 3; shown only when comboSavings() computes it from today's part prices",
    decidedOn: "2026-12-02",
  },
  {
    id: "operations-promises",
    text: "\"Verified supplier\", monthly supplier scoring, late-driver full refund, named coordinator, 2-hour concierge quote, 2-hour operator confirmation, same-day GST invoice, \"most trusted\"",
    status: "removed",
    source: "D-2 (fix plan 02 §6, approved at default)",
    decidedOn: "2026-12-02",
  },
  {
    id: "card-held-then-charged",
    text: "Your card is held first, and charged once the operator has reserved your place",
    status: "kept",
    source: "D-3 (closed); code: Stripe manual capture and payment saga",
    decidedOn: "2026-12-02",
  },
  {
    id: "operator-failure-release",
    text: "If the operator cannot confirm, the hold is released or the amount refunded automatically",
    status: "kept",
    source: "Code: Stripe manual capture (stripe-gateway.ts); payment saga releases an uncaptured hold or refunds a captured allocation on a definite supplier failure (saga.ts)",
    decidedOn: "2026-12-02",
  },
  {
    id: "upi-not-at-checkout",
    text: "UPI is not offered at checkout (the /dubai-activities-with-upi page and its links stay)",
    status: "kept",
    source: "Owner confirmed in chat, 2 Dec 2026 (O-3); code: the only gateway is Stripe with allowed_payment_method_types [\"card\"] (src/server/payments)",
    decidedOn: "2026-12-02",
  },
  {
    id: "payment-statement",
    text: PAYMENT_STATEMENT,
    status: "kept",
    source: "Owner signed in chat, 2 Dec 2026 (O-1, O-2)",
    decidedOn: "2026-12-02",
  },
  {
    id: "sister-company-review-count",
    text: "Sister-company review count with its export date",
    status: "kept",
    source: "Stored export (B-30); kept as is, Batch 3 moves it",
    decidedOn: "2026-12-02",
  },
  {
    id: "jain-and-veg-filter",
    text: "Jain and pure vegetarian options you can filter for",
    status: "kept",
    source: "Field: dietary",
    decidedOn: "2026-12-02",
  },
];

/* ---------------------------------------------------------------------------
 * Banned phrases (plan 07 §1.6)
 * ------------------------------------------------------------------------ */

export interface BannedPhrase {
  id: string;
  pattern: RegExp;
  why: string;
}

/**
 * Phrases that must not appear in customer-facing source. "Instant
 * confirmation" is not here: it is gated by `isInstantConfirmation` and
 * checked separately by the banned-phrase test.
 */
export const BANNED_PHRASES: readonly BannedPhrase[] = [
  { id: "reply-minutes", pattern: /reply (in|within) (about |~)?\d+ ?min/i, why: "Reply-time figure (D-1): only the hours are promised." },
  { id: "thirty-minute-promise", pattern: /30[- ]minute (reply|promise)/i, why: "Reply-time figure (D-1)." },
  { id: "eight-minutes", pattern: /about eight minutes/i, why: "Reply-time figure (D-1)." },
  { id: "within-two-hours", pattern: /within two hours/i, why: "Reply-time figure (D-1, D-2)." },
  { id: "in-2h", pattern: /in 2h\b/i, why: "Reply-time figure (D-1, D-2)." },
  { id: "one-working-day", pattern: /one working day/i, why: "Reply-time figure (D-1)." },
  {
    id: "thirty-minutes",
    pattern: /\b30[- ]?min(ute)?s?\b/i,
    why: "Reply-time figure (D-1): \"about 30 minutes\", \"~30 min\". Any other 30-minute figure is allow-listed with its reason.",
  },
  { id: "most-trusted", pattern: /most trusted/i, why: "Unsupported superlative (D-2)." },
  { id: "verified-supplier", pattern: /verified supplier/i, why: "No verification process behind it (D-2)." },
  { id: "score-monthly", pattern: /score them monthly/i, why: "No supplier scoring process behind it (D-2)." },
  { id: "named-person", pattern: /named (person|coordinator)/i, why: "No named assignee unless the server returns one (D-2, FR-8)." },
  { id: "most-families", pattern: /most families/i, why: "Behavioural claim with no data (owner change 3)." },
  { id: "people-book-most", pattern: /people book most/i, why: "Booking counts are zero (B-9)." },
  { id: "usually-add", pattern: /usually add/i, why: "Behavioural claim with no data (owner change 3)." },
  { id: "frequently-booked-together", pattern: /frequently booked together/i, why: "Behavioural claim with no data (owner change 3)." },
  { id: "popular-right-now", pattern: /popular right now/i, why: "No popularity data (FR-15)." },
  { id: "most-searched", pattern: /most searched/i, why: "No search data (FR-15)." },
  { id: "nothing-added-at-checkout", pattern: /nothing added at checkout/i, why: "Contradicts the confirm-first price (FR-1, FR-14)." },
  { id: "bestseller", pattern: /\bbestseller\b/i, why: "No booking data behind it (D-4)." },
  { id: "in-demand", pattern: /in demand/i, why: "No booking data behind it (D-4)." },
  { id: "selling-fast", pattern: /selling fast/i, why: "No booking data behind it (D-4)." },
  { id: "margin-tier", pattern: /margin tier/i, why: "Internal ranking detail, not for customers (FR-4)." },
  { id: "printed-on-voucher", pattern: /printed on your voucher/i, why: "Not implemented (FR-4)." },
  { id: "razorpay", pattern: /razorpay/i, why: "Payment is by card on Stripe (FR-14, O-3)." },
  { id: "upi-primary", pattern: /UPI is the primary/i, why: "Payment is by card on Stripe (FR-14, O-3)." },
  { id: "no-payment-on-site", pattern: /do not take payment on this website/i, why: "Contradicts online checkout (FR-14, O-1)." },
  { id: "real-availability", pattern: /real availability/i, why: "Search does not read dates (FR-3)." },
  { id: "refund-in-full", pattern: /refund the booking in full/i, why: "Late-driver refund not confirmed (D-2)." },
  { id: "same-day-gst", pattern: /same-day GST/i, why: "Same-day GST invoice not confirmed (D-2)." },
  { id: "rayna", pattern: /rayna/i, why: "Supplier name must not reach customers (FR-11)." },
  { id: "message-received", pattern: /message received/i, why: "Success that nothing backs (FR-7)." },
  { id: "price-lock", pattern: /price lock/i, why: "No price lock exists." },
  { id: "nothing-charged", pattern: /nothing has been charged/i, why: "Unknowable on a generic error (FR-16)." },
  { id: "save-percent", pattern: /save \d+ ?%/i, why: "Reference price without a source (D-4)." },
  { id: "you-save", pattern: /you save/i, why: "Only a computed combo saving may say this (owner change 3)." },
  {
    id: "coordinator",
    pattern: /\bcoordinators?\b|coordinated by one/i,
    why: "Named-coordinator promise without the word \"named\" (D-2, FR-8): say \"message us\" or \"we brief\".",
  },
  {
    id: "within-minutes",
    pattern: /within (a few )?minutes/i,
    why: "Delivery-time figure nothing measures (FR-9): say \"once the operator confirms\".",
  },
  { id: "review-form", pattern: /review form/i, why: "The review form is withdrawn (/reviews/* is a 404)." },
  { id: "in-writing-on-voucher", pattern: /in writing on your voucher/i, why: "Voucher wording is not template-controlled (FR-4)." },
  {
    id: "saving-figure",
    pattern: /\bsaves (you )?(about |around |up to )?(₹|AED)/i,
    why: "Saving figure with no computed source (owner change 3, D-4); only comboSavings() may show one.",
  },
  {
    id: "beats-separate",
    pattern: /beats? (booking|buying) (each|them|it) (piece )?separately/i,
    why: "Unsourced saving claim against separate tickets (owner change 3).",
  },
  {
    id: "walk-up-higher",
    pattern: /(walk-up|gate|counter) price[^.]{0,30}\bis higher/i,
    why: "Comparative price with no source (D-4, B-8).",
  },
  { id: "most-common-booking", pattern: /most common (OUTLYY )?booking/i, why: "Behavioural claim; booking counts are zero (B-9)." },
  { id: "ninety-seconds", pattern: /ninety seconds|\b90 seconds\b/i, why: "Time figure nothing measures." },
  {
    id: "kitchen-confirmed",
    pattern: /confirmed (it )?with their kitchen/i,
    why: "Verification claim with no process behind it (D-2): filters narrow to listings tagged for the need.",
  },
];

export interface BannedAllow {
  /** Repository-relative path, e.g. "src/lib/data/legal.ts". */
  file: string;
  /** A `BANNED_PHRASES` id. */
  id: string;
  reason: string;
}

/**
 * Honest uses of a banned phrase. Every row must still match something: the
 * banned-phrase test fails on a stale row.
 */
export const BANNED_ALLOW: readonly BannedAllow[] = [
  {
    file: "src/lib/data/legal.ts",
    id: "thirty-minutes",
    reason:
      "Cookie policy: outlyy_sid lasts 30 minutes (a cookie lifetime, not a reply time).",
  },
  {
    file: "src/lib/data/collections.ts",
    id: "thirty-minutes",
    reason: "Travel times to attractions (\"30 minutes by taxi from Downtown\"), not a reply time.",
  },
  {
    file: "src/app/checkout/page.tsx",
    id: "nothing-charged",
    reason:
      "Shown only when nothingCharged holds: no payment page for this cart may still be paid (paymentOutstanding) and the trip has no earlier booking (not moved_on). Both lines are about a step before any card is held (the cart going to our team, the price check failing), so in that state nothing has been charged.",
  },
  {
    file: "src/app/combos/[slug]/page.tsx",
    id: "you-save",
    reason: "Renders the combo saving computed by comboSavings() from today's part prices, only when state is \"saving\" (owner change 3).",
  },
  {
    file: "src/components/commerce/combo-booking.tsx",
    id: "you-save",
    reason: "Renders the combo saving computed by comboSavings() from today's part prices, only when state is \"saving\" (owner change 3).",
  },
];
