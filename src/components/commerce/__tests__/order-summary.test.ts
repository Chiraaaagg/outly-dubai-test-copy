import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrderSummary, type ServerQuote } from "../order-summary";
import type { RefundSteps } from "@/lib/refund-steps";
import { freeCancellationCopy, TICKET_NON_REFUNDABLE_STATEMENT } from "@/lib/utils";

/**
 * The checkout order summary shows each line's exact refund deadline when a
 * server quote is present (CR-B2-6 / B2 recheck): the quote's own words, the
 * exact deadline in Dubai time (CO-01), inside a machine-readable <time>. Synthetic figures.
 */

const UNTIL = "2026-11-03T20:00:00.000Z";

function quote(lines: Array<{ index: number; freeCancellationUntilUtc: string | null; refundSteps?: RefundSteps }>): ServerQuote {
  return {
    ok: true,
    quoteId: "0190a000-0000-7000-8000-0000000000f1",
    currency: "AED",
    totalMinor: "56000",
    expiresAt: "2026-11-01T08:10:00.000Z",
    lines: lines.map((l) => ({
      index: l.index,
      productId: "0190a000-0000-7000-8000-000000000001",
      variantId: "shared",
      serviceDate: "2026-11-05",
      slotRef: "17@18:00",
      units: { adult: 2 },
      addonIds: [],
      chargedMinor: "56000",
      discountAllocMinor: "0",
      taxAllocMinor: "0",
      freeCancellationUntilUtc: l.freeCancellationUntilUtc,
      freeCancellationCopy: freeCancellationCopy(l.freeCancellationUntilUtc, l.refundSteps ?? null),
      nonRefundableAfterConfirm: l.freeCancellationUntilUtc === null && !l.refundSteps,
      ...(l.refundSteps ? { refundSteps: l.refundSteps } : {}),
    })),
  };
}

function render(over: Partial<ComponentProps<typeof OrderSummary>> = {}): string {
  const money = { inr: 14_000, aed: 560 };
  return renderToStaticMarkup(
    createElement(OrderSummary, {
      itemCount: 1,
      subtotal: money,
      discount: { inr: 0, aed: 0 },
      couponCode: null,
      total: money,
      deposit: { now: money, later: { inr: 0, aed: 0 } },
      payDeposit: false,
      payCurrency: "AED",
      quote: null,
      lineTitle: (i) => ["Synthetic desert safari", "Synthetic dhow cruise"][i] ?? "Activity",
      ...over,
    }),
  );
}

describe("OrderSummary: refund deadline at checkout", () => {
  it("without a quote it shows no refund section", () => {
    const html = render();
    expect(html).toContain("Order summary");
    expect(html).not.toContain("Cancellation and refund");
  });

  it("with a quote it shows each line's exact deadline, in Dubai time, with the instant as datetime", () => {
    const html = render({ itemCount: 2, quote: quote([{ index: 0, freeCancellationUntilUtc: UNTIL }, { index: 1, freeCancellationUntilUtc: null }]) });
    expect(html).toContain('<section aria-labelledby="order-summary-refund"');
    expect(html).toContain('<h3 id="order-summary-refund"');
    expect(html).toContain("Synthetic desert safari");
    expect(html).toContain(`<time dateTime="${UNTIL}">Free cancellation until Wed 4 Nov 2026, 00:00 Dubai time. After that, the booking is non-refundable.</time>`);
    expect(html).toContain("Synthetic dhow cruise");
    expect(html).toContain("This booking is non-refundable once confirmed.");
  });

  it("partial refund steps (doc 32): the server's sentence, and no empty or invented datetime without a free window", () => {
    const refundSteps: RefundSteps = {
      v: 1,
      basis: "slot_start",
      startUtc: "2026-11-05T20:00:00.000Z",
      steps: [{ percent: 75, moreThanHours: 24, untilUtc: "2026-11-04T20:00:00.000Z" }],
    };
    const html = render({ itemCount: 2, quote: quote([{ index: 0, freeCancellationUntilUtc: UNTIL, refundSteps }, { index: 1, freeCancellationUntilUtc: null, refundSteps }]) });
    expect(html).toContain(`<time dateTime="${UNTIL}">Free cancellation until Wed 4 Nov 2026, 00:00 Dubai time. Then up to 75% back until Thu 5 Nov 2026, 00:00. After that, no refund.</time>`);
    expect(html).toContain("If you cancel, you get up to 75% back until Thu 5 Nov 2026, 00:00, Dubai time. After that, no refund.");
    expect(html.match(/<time /g)).toHaveLength(1);
    expect(html).not.toContain("non-refundable");
  });

  it("with a quote it promises the card charge only: instant checkout takes cards, not UPI (doc 22 §32.11)", () => {
    const html = render({ quote: quote([{ index: 0, freeCancellationUntilUtc: UNTIL }]) });
    expect(html).toContain("This is the exact amount your card will be charged.");
    expect(html).not.toMatch(/\bUPI\b|\bnetbanking\b|\bEMI\b/i);
  });
});

describe("OrderSummary: open-dated ticket line at checkout review (doc 29 Batch 5)", () => {
  it("states non-refundable once issued and the validity, from the quote's own words", () => {
    const q = quote([{ index: 0, freeCancellationUntilUtc: null }]);
    q.lines[0] = { ...q.lines[0], slotRef: null, freeCancellationCopy: TICKET_NON_REFUNDABLE_STATEMENT, openDatedTicket: true, ticketValidUntil: "2027-07-16", ticketValidityCopy: "Ticket valid until Friday, 16 July 2027." };
    const html = render({ quote: q });
    expect(html).toContain(TICKET_NON_REFUNDABLE_STATEMENT);
    expect(html).toContain('<time dateTime="2027-07-16">Ticket valid until Friday, 16 July 2027.</time>');
  });
});
