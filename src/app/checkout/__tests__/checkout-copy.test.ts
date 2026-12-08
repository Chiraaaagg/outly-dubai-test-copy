import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Customer copy while verification codes may go by email (doc 29 §7.3 Batch
 * 0; owner decisions §8.4 rows 9 and 10). The checkout page is a large client
 * component with no render harness, so its copy is pinned on the source.
 * Wording that promises a text message is untrue when the code goes by
 * email; the pickup hint must not invite an empty hotel, which the supplier
 * quote refuses.
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

const FILES = [
  "src/app/checkout/page.tsx",
  "src/components/commerce/order-status/order-status-view.tsx",
  "src/components/commerce/order-status/recovery-form.tsx",
  "src/components/checkout/otp-verification-card.tsx",
];

describe("checkout verification copy is channel-neutral", () => {
  it.each(FILES)("%s promises no text message", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/We text|we text|Text me a code|sent by SMS|Verify number/);
  });

  it("the pay button reads Confirm and pay (conflict C1, approved)", () => {
    const src = read("src/app/checkout/page.tsx");
    // The amount renders through <PriceText> (Dirham sign on screen, "AED" for screen readers).
    expect(src).toContain("Confirm and pay <PriceText text={charge} />");
    expect(src).toContain('{payDeposit ? " deposit" : null}');
  });

  it("the pickup hint no longer suggests leaving the hotel empty", () => {
    const src = read("src/app/checkout/page.tsx");
    expect(src).not.toContain("Leave it and tell us later");
    expect(src).toContain('label="Hotel for pickup"');
  });

  it("the hotel is chosen from the operator's list, not typed (Batch 3)", () => {
    const src = read("src/app/checkout/page.tsx");
    expect(src).toContain("<PickupHotelFields");
    expect(src).not.toMatch(/setTraveller\(\(t\) => \(\{ \.\.\.t, hotel: v \}\)\)/);
    expect(src).not.toContain("traveller.hotel");
  });
});

/**
 * Pay-button labels follow the real step, and "What happens next" promises no
 * time (frontend review 140, FR-9, FR-16; build plan 07 B1-5). The
 * held-then-charged sentence is accurate (manual capture, captured once the
 * operator has reserved) and stays word for word.
 */
describe("checkout labels and next steps say only what is happening", () => {
  const src = read("src/app/checkout/page.tsx");
  const flat = src.replace(/\s+/g, " ");

  it("has one label per step: price check, code request, hand-off to Stripe", () => {
    expect(src).toContain('"Checking the price…"');
    expect(src).toContain('"Sending your code…"');
    expect(src).toContain('"Opening Stripe’s payment page…"');
    expect(src).toContain('setPayment("sending_code");');
  });

  it("drops the old hand-off label and the time promises", () => {
    expect(src).not.toContain("Opening the secure payment page…");
    expect(src).not.toContain("Checking the price with the operator…");
    expect(flat).not.toMatch(/a few seconds/);
    expect(flat).not.toMatch(/usually within a few minutes/);
    expect(flat).not.toMatch(/full amount back automatically/);
    expect(flat).not.toMatch(/Re-checking availability with the operator before charging you/);
  });

  it("shows the status line only in the real hand-off", () => {
    expect(flat).toContain('{payment === "processing" && ( <p className="text-center text-xs text-ink-600" role="status"> Opening Stripe’s payment page. Don’t close this page. </p> )}');
  });

  it("keeps the held-then-charged sentence word for word", () => {
    expect(flat).toContain("You pay on Stripe. Your card is held first, and charged once the operator has reserved your place.");
    // The card may already be captured when the operator fails: the saga releases the hold or refunds (D-3, saga.ts).
    expect(flat).toContain("If they can&apos;t, the hold is released or the amount refunded automatically.");
    expect(flat).not.toMatch(/you are not charged/);
  });

  it('says "Nothing has been charged" only behind nothingCharged (no payment page outstanding, no earlier booking)', () => {
    expect(src).toContain('const nothingCharged = !outstanding && leftPayment?.state !== "moved_on";');
    const uses = [...flat.matchAll(/Nothing has been charged/g)].map((m) => flat.slice(Math.max(0, (m.index ?? 0) - 40), m.index));
    expect(uses.length).toBeGreaterThan(0);
    for (const before of uses) expect(before).toMatch(/nothingCharged/);
  });

    it("numbers the steps with the list, not hand-typed digits", () => {
    expect(flat).toMatch(/<ol className="list-decimal[^"]*">/);
    expect(src).not.toMatch(/<span className="font-bold text-ink-900">[123]\.<\/span>/);
  });

  it("the layout description no longer claims all-in pricing", () => {
    const layout = read("src/app/checkout/layout.tsx");
    expect(layout).not.toMatch(/all-in/i);
    expect(layout).not.toMatch(/nothing added/i);
  });
});

/**
 * Checkout composition (frontend review 140, Batch 4 B4-4; FR-9, FR-15,
 * FR-27, FR-41; owner decisions D-10 and D-11). Presentation only, pinned on
 * the source like the blocks above: the handlers, calls and labels the e2e
 * specs find are pinned elsewhere and unchanged.
 */
describe("checkout composition (B4-4)", () => {
  const src = read("src/app/checkout/page.tsx");
  const flat = src.replace(/\s+/g, " ");

  it("the Stepper shows only the three steps taken here (D-10)", () => {
    expect(src).toContain('const STEP_TITLES = ["Your details", "Confirm your number", "Pay on Stripe"] as const;');
    expect(src).not.toMatch(/"Activity", "Your details"/);
    expect(src).not.toMatch(/"Booked"\]/);
    expect(src).toContain("value={stepperValue(step, payment, codeAccepted)}");
    // Review & pay is "Confirm your number" until the code for the quote on screen is accepted or the payment page
    // is being opened (review J S3: a failed or timed-out payment after an accepted code stays on "Pay on Stripe").
    expect(flat).toContain('if (step === 1) return 0; return payment === "processing" || codeAccepted ? 2 : 1;');
    expect(src).toContain('label="Booking progress"');
  });

  it("the promo is a text disclosure with a neutral placeholder (D-11)", () => {
    expect(src).not.toContain("For example FIRSTTRIP");
    expect(src).toContain('placeholder="Enter your code"');
    expect(src).toContain('"Have a promo code?"');
  });

  it('"What happens next" is an ordered list on Review & pay only, above the terms', () => {
    const reviewAt = src.indexOf("{step === 2 && (");
    const nextAt = src.indexOf('<h2 id="next-heading"');
    const termsAt = src.indexOf('id="terms"');
    expect(reviewAt).toBeGreaterThan(0);
    expect(nextAt).toBeGreaterThan(reviewAt);
    expect(nextAt).toBeLessThan(termsAt);
    expect(src.match(/<h2 id="next-heading"/g)).toHaveLength(1);
    expect(flat).toMatch(/<section aria-labelledby="next-heading"[^>]*> <h2 id="next-heading"[^>]*> What happens next <\/h2> <ol className="list-decimal/);
  });

  it("the operator-confirm alert is not on the details step", () => {
    const alertAt = src.indexOf('title="One of these needs the operator to confirm"');
    expect(alertAt).toBeGreaterThan(src.indexOf("{step === 2 && ("));
    expect(alertAt).toBeLessThan(src.indexOf('id="terms"'));
  });

  it('"Total to pay" is printed once at desktop width: the pay block row is phones only', () => {
    expect(flat).toContain('<div className="flex items-baseline justify-between gap-3 px-1 lg:hidden"> <span className="font-bold text-ink-900">Total to pay</span>');
  });

  it("the lock note asks for the code only until the code for the quote on screen was accepted", () => {
    expect(src).toContain("const codeAccepted = live !== null && codeAcceptedFor === live.quoteId;");
    // Review J S3: every place that drops the verification, and a new code being sent, clears the display state,
    // so the lock note and the Stepper agree with the real verification.
    expect(src.match(/verification\.current = null;\s*setCodeAcceptedFor\(null\);/g)).toHaveLength(src.match(/verification\.current = null;/g)!.length);
    expect(flat).toContain('setPayment("sending_code"); // A new code is on its way: the lock note and the Stepper ask for it again (review J S3, display only). setCodeAcceptedFor(null);');
    expect(flat).toContain('} else if (r.refused === "verification_required") { verification.current = null; setCodeAcceptedFor(null);');
    expect(flat).toContain("setOtp(null); setCodeAcceptedFor(otp.quote.quoteId); await startPayment(otp.quote, v.verificationId);");
    expect(flat).toMatch(/\{codeAccepted \? \( <span> Pay by card on Stripe’s payment page in \{payCurrency\}\. You’ll return here after payment\. <\/span> \) : \( <span> First, enter the 6-digit verification code\./);
  });

  it("the phone summary bar reads the total and the number of activities", () => {
    expect(src).toContain('data-testid="checkout-summary-bar"');
    expect(flat).toContain('{cart.length} {cart.length === 1 ? "activity" : "activities"}');
    expect(flat).not.toContain('<span className="font-semibold text-ink-900">Your trip</span>');
  });
});
