import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PayLinkState, PayLinkSummary, PayLinkView } from "@/lib/pay-link";
import { EmailCode } from "../email-code";
import { payAnnouncement, PayReturned } from "../pay-client";
import { isPayLinkView } from "../pay-state";
import { PayView, type PayViewProps } from "../pay-view";

/** Every state of the payment page, as the client reads it. Synthetic booking. */

const SUMMARY: PayLinkSummary = {
  activity: "Evening desert safari",
  option: "Shared 4x4",
  when: "Fri 25 Dec, 15:00",
  guests: "2 adults, 1 child",
  lines: [
    { label: "Adults, 2", amountMinor: 30_000 },
    { label: "Children, 1", amountMinor: 10_000 },
  ],
  totalMinor: 40_000,
  currency: "AED",
  cancellation: "Free cancellation until Thu 24 Dec, 15:00.",
  strict: false,
  payBefore: "2026-12-24T14:00:00.000Z",
  lastDay: null,
  seller: "Synthetic Tours LLC",
};

const view = (state: PayLinkState, over: Partial<PayLinkView> = {}): PayLinkView => ({ state, summary: SUMMARY, reference: "OUT-10000017", email: null, ...over });

function render(v: PayLinkView, over: Partial<PayViewProps> = {}): string {
  return renderToStaticMarkup(h(PayView, { view: v, returned: null, busy: false, notice: null, onPay: () => {}, ...over }));
}
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

describe("open", () => {
  const html = render(view("open"));

  it("shows what is paid for, the total, the terms and the time limit before the button", () => {
    const t = text(html);
    for (const part of ["Evening desert safari", "Shared 4x4", "Fri 25 Dec, 15:00", "2 adults, 1 child", "Synthetic Tours LLC", "Free cancellation until", "Pay before Thu 24 Dec, 18:00, Dubai time.", "about 10 minutes to pay"]) {
      expect(t).toContain(part);
      expect(t.indexOf(part)).toBeLessThan(t.indexOf("Continue to payment"));
    }
    expect(t).toMatch(/Total, VAT included AED\s+400\.00/);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it("opens the terms in a new tab, so the page is not left", () => {
    const links = html.match(/<a [^>]*>/g) ?? [];
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toMatch(/target="_blank" rel="noopener noreferrer"/);
  });

  it("warns in words when it cannot be cancelled", () => {
    expect(text(html)).not.toContain("Please check the date and time before you pay.");
    const strict = text(render(view("open", { summary: { ...SUMMARY, strict: true, cancellation: "Can't be cancelled after payment." } })));
    expect(strict).toContain("Can't be cancelled after payment. Please check the date and time before you pay.");
  });

  it("shows the server's total when the rows don't add up to it", () => {
    const t = text(render(view("open", { summary: { ...SUMMARY, totalMinor: 39_000 } })));
    expect(t).toMatch(/Total, VAT included AED\s+390\.00/);
    expect(t).not.toContain("Adults, 2");
  });

  it("shuts the button while the press is on its way", () => {
    const busy = render(view("open"), { busy: true });
    expect(busy).toMatch(/<button[^>]*aria-busy="true"[^>]*disabled=""/);
    expect(text(busy)).toContain("Checking price and seats");
  });

  it("announces why no payment started and keeps the button", () => {
    const html = render(view("open"), { notice: "Please try again in a minute." });
    expect(html).toMatch(/role="alert"[\s\S]*Please try again in a minute\./);
    expect(text(html)).toContain("Continue to payment");
  });
});

describe("paying", () => {
  it("lets the client go back to the open payment page", () => {
    const t = text(render(view("paying"), { returned: "cancel" }));
    expect(t).toContain("Your payment page is still open");
    expect(t).toContain("Continue to payment");
  });

  it("offers no second payment right after a success return", () => {
    const html = render(view("paying"), { returned: "success" });
    expect(text(html)).toContain("Checking your payment");
    expect(text(html)).toContain("You don't need to pay again.");
    expect(html).not.toContain("<button");
  });
});

describe("after paying", () => {
  it.each([
    ["paid", "Finishing your booking", "Payment approved : done", "Booking confirmed : in progress", "Ticket ready : not yet"],
    ["booked", "You're booked", "Booking confirmed : done", "Ticket ready : in progress", "We'll send your ticket in our WhatsApp chat."],
    ["ticket_ready", "You're booked", "Booking confirmed : done", "Ticket ready : done", "Your ticket is ready."],
  ] as const)("%s says each step in words, with no way to pay again", (state, ...parts) => {
    const html = render(view(state));
    const t = text(html);
    for (const part of parts) expect(t).toContain(part);
    expect(t).toContain("OUT-10000017");
    expect(t).toContain("You can close this page. You don't need to pay again.");
    expect(html).not.toContain("<button");
  });
});

describe("states that end the link", () => {
  it.each([
    ["not_booked_released", "Your card wasn't charged; the hold will drop off."],
    ["not_booked_refunded", "We've started your full refund."],
    ["cancelled_refunding", "We've started your refund."],
    ["ended", "This link has ended"],
    ["replaced", "Use the latest one in our chat."],
    ["changed", "We'll send you a new link. Nothing was charged."],
    ["unavailable", "This link doesn't work"],
  ] as const)("%s", (state, part) => {
    const summary = state.startsWith("not_booked") || state === "cancelled_refunding" ? SUMMARY : null;
    const html = render(view(state, { summary, reference: null }));
    expect(text(html)).toContain(part);
    expect(html).not.toContain("<button");
    expect(html.match(/<h1/g)).toHaveLength(1);
  });
});

it("a booking that was cancelled is not told that it was never confirmed, nor that all of the money comes back", () => {
  const t = text(render(view("cancelled_refunding", { summary: SUMMARY })));
  expect(t).toContain("Your booking is cancelled");
  expect(t).not.toMatch(/full|couldn't confirm|[\u2013\u2014]/i);
  expect(t).toContain("OUT-10000017");
  expect(isPayLinkView(view("cancelled_refunding", { summary: SUMMARY }))).toBe(true);
});

it("a cancellation in progress is neither booked nor cancelled, and promises no full refund", () => {
  const html = render(view("cancelling", { summary: SUMMARY }));
  const t = text(html);
  expect(t).toContain("Your cancellation is in progress");
  expect(t).toContain("The operator has to confirm it first. If a refund is due, it starts after that.");
  expect(t).not.toMatch(/You're booked|is cancelled|ticket|full|[\u2013\u2014]/i);
  expect(html).not.toContain("<button");
  expect(isPayLinkView(view("cancelling", { summary: SUMMARY }))).toBe(true);
});

it("a cancellation that is being checked says so, and not to use the ticket", () => {
  const html = render(view("cancel_checking", { summary: SUMMARY }));
  const t = text(html);
  expect(t).toContain("We're checking your cancellation");
  expect(t).toContain("If you have a ticket, please don't use it.");
  expect(t).not.toMatch(/You're booked|is cancelled|in progress|full|[\u2013\u2014]/i);
  expect(html).not.toContain("<button");
  expect(isPayLinkView(view("cancel_checking", { summary: SUMMARY }))).toBe(true);
});

it("cancelled with a share recorded: the client gets that back, with no amount and no promise of all of it", () => {
  const html = render(view("cancelled_returning", { summary: SUMMARY }));
  const t = text(html);
  expect(t).toContain("Your booking is cancelled");
  expect(t).toContain("You get back what the operator returns to us. If you have a ticket, please don't use it.");
  expect(t).not.toMatch(/checking|You're booked|started your|TravelDesk|[\u2013\u2014]/i);
  expect(html).not.toContain("<button");
  expect(isPayLinkView(view("cancelled_returning", { summary: SUMMARY }))).toBe(true);
});

it("cancelled with nothing returned: says there is no refund, and not to use the ticket", () => {
  const html = render(view("cancelled_no_refund", { summary: SUMMARY }));
  const t = text(html);
  expect(t).toContain("Your booking is cancelled");
  expect(t).toContain("The operator returned nothing to us, so no refund is due for this booking. If you have a ticket, please don't use it.");
  expect(t).not.toMatch(/You're booked|started your|your refund|TravelDesk|[\u2013\u2014]/i);
  expect(html).not.toContain("<button");
  expect(isPayLinkView(view("cancelled_no_refund", { summary: SUMMARY }))).toBe(true);
});

it("after a refused cancellation the client reads that the booking stands, on the page and aloud", () => {
  for (const state of ["booked", "ticket_ready"] as const) {
    const refused = view(state, { cancelRefused: true });
    for (const words of [text(render(refused)), payAnnouncement({ kind: "view", view: refused }, null)]) {
      expect(words, state).toContain("You're booked");
      expect(words, state).toContain("The operator did not accept the cancellation, so your booking stands.");
    }
    expect(text(render(view(state))), state).not.toContain("cancellation");
  }
});

describe("back without the link", () => {
  it("says what happens if the client paid", () => {
    expect(text(renderToStaticMarkup(h(PayReturned)))).toContain("If you've paid, we're booking it now. Your ticket comes in our WhatsApp chat.");
  });
});

describe("announcements", () => {
  it("states that change by themselves are read out, the pay page is not", () => {
    expect(payAnnouncement({ kind: "loading" }, null)).toBe("Loading your booking");
    expect(payAnnouncement({ kind: "view", view: view("open") }, null)).toBe("");
    expect(payAnnouncement({ kind: "view", view: view("paying") }, "success")).toMatch(/^Checking your payment\./);
    expect(payAnnouncement({ kind: "view", view: view("booked") }, null)).toMatch(/^You're booked\./);
    expect(payAnnouncement({ kind: "returned" }, "success")).toContain("If you've paid");
  });
});

describe("email code", () => {
  const code = (checked: boolean) =>
    renderToStaticMarkup(
      h(EmailCode, { email: { masked: "a***@example.test", checked }, onSend: async () => ({ ok: true as const }), onCheck: async () => ({ ok: true as const }), onChecked: () => {} }),
    );

  it("is optional, shows the masked address and stands below the pay button", () => {
    const t = text(code(false));
    expect(t).toContain("Email code (optional)");
    expect(t).toContain("a***@example.test");
    expect(t).toContain("Email me a code");
    const page = text(render(view("open"), { email: h("p", null, "EMAIL PART") }));
    expect(page.indexOf("EMAIL PART")).toBeGreaterThan(page.indexOf("Continue to payment"));
  });

  it("asks for nothing once the address is checked", () => {
    const html = code(true);
    expect(html).not.toContain("<input");
    expect(html).toContain('role="status"');
    expect(text(html)).toContain("Email checked. We'll also send your ticket to");
  });
});
