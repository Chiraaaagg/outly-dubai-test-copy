import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CustomerItemStatus, CustomerOrderStatus } from "@/lib/customer-status";
import { OrderStatusView } from "../order-status-view";

/**
 * The booking status page after batch 2 (review fix 13): what the server
 * render shows for each projection. Synthetic values; no network (effects do
 * not run in a server render).
 */

const DOC_HREF = "/api/tickets/documents/0190a000-0000-7000-8000-00000000d0c1";

function item(over: Partial<CustomerItemStatus> = {}): CustomerItemStatus {
  return {
    orderItemId: "0190a000-0000-7000-8000-0000000000a1",
    title: "Dhow cruise dinner",
    serviceDate: "2030-01-15",
    timeslot: "21:00",
    paxLabel: "1 adult",
    state: "confirmed",
    tickets: { fulfilment: "issued", documents: [] },
    refundUntilUtc: null,
    cancellationTerms: null,
    cancellation: { kind: "none" },
    ...over,
  };
}

const doc = { id: "0190a000-0000-7000-8000-00000000d0c1", kind: "voucher_pdf" as const, version: 1, contentType: "application/pdf", byteSize: 48_000, href: DOC_HREF };

function status(over: Partial<CustomerOrderStatus> = {}): CustomerOrderStatus {
  return {
    reference: "OUT-00000001",
    state: "confirmed",
    tone: "success",
    headline: "Your Dhow cruise dinner is booked.",
    nextStep: "Your voucher is ready to download.",
    rail: "self_serve",
    currency: "AED",
    totalMinor: "22900",
    placedAt: "2030-01-01T10:00:00.000Z",
    updatedAt: "2030-01-01T10:43:00.000Z",
    steps: {
      payment: { status: "done", label: "Payment received", at: "2030-01-01T10:01:00.000Z" },
      booking: { status: "done", label: "Booked with the operator", at: "2030-01-01T10:41:00.000Z" },
      tickets: { status: "done", label: "Voucher ready", at: "2030-01-01T10:43:00.000Z" },
      refund: null,
    },
    deadlines: { refundUntilUtc: null, remedyAtUtc: null, remedyKind: null },
    items: [item({ tickets: { fulfilment: "issued", documents: [doc] } })],
    canDownload: true,
    pollAfterMs: null,
    ...over,
  };
}

const render = (s: CustomerOrderStatus) => renderToStaticMarkup(h(OrderStatusView, { initial: s }));

describe("OrderStatusView: download access", () => {
  it("authorised and ready: a real link to the document in the item's card, offered once", () => {
    const html = render(status());
    // A5: a booked item's file is in its own card; the top block is for items without a card.
    expect(html).not.toContain('data-testid="voucher-actions"');
    expect(html).toContain('data-testid="ticket-card-download"');
    const links = html.match(/<a [^>]*data-slot="download-button"[^>]*>/g) ?? [];
    expect(links).toHaveLength(1);
    expect(links[0]).toContain(`href="${DOC_HREF}"`);
    expect(links[0]).not.toContain("download=");
    // The item list does not repeat the same link.
    expect(html.match(new RegExp(`href="${DOC_HREF}"`, "g"))).toHaveLength(1);
  });

  it("an item without a card (completed) keeps its download in the top block", () => {
    const html = render(status({ state: "completed", items: [item({ state: "completed", tickets: { fulfilment: "issued", documents: [doc] } })] }));
    expect(html).toContain('data-testid="voucher-actions"');
    expect(html).not.toContain('data-testid="ticket-card"');
  });

  it("not authorised (canDownload false): no download link and no document URL, the code unlock instead", () => {
    const html = render(status({ canDownload: false, items: [item({ tickets: { fulfilment: "issued", documents: [] } })] }));
    expect(html).not.toContain('data-testid="voucher-actions"');
    expect(html).not.toContain("/api/tickets/documents/");
    expect(html).toContain("Send me a code");
    expect(html).not.toContain("Text me a code");
  });
});

describe("OrderStatusView: honest unlock (A1)", () => {
  const lockedStatus = (unlockChannels?: ("email" | "phone")[]) =>
    status({ canDownload: false, unlockChannels, items: [item({ tickets: { fulfilment: "issued", documents: [] } })] });

  it("an order verified by email: the code goes to the email, and the page says so", () => {
    const html = render(lockedStatus(["email"]));
    expect(html).toContain("Send me a code");
    expect(html).toContain("We&#x27;ll email a 6-digit code to the address you booked with.");
    expect(html).not.toMatch(/text a 6-digit code|phone number you booked with/);
  });

  it("an order verified by phone, while texts work: the page names the phone", () => {
    expect(render(lockedStatus(["phone"]))).toContain("We&#x27;ll text a 6-digit code to the phone number you booked with.");
  });

  it("no channel can deliver a code now: no code button, the emailed link and support instead", () => {
    const html = render(lockedStatus([]));
    expect(html).not.toContain("Send me a code");
    expect(html).toContain("open this booking from the link in the email we sent you");
    expect(html).toContain("Message us on WhatsApp");
  });

  it("an older projection without the field: email only, never a phone code", () => {
    const html = render(lockedStatus(undefined));
    expect(html).toContain("We&#x27;ll email a 6-digit code");
    expect(html).not.toContain("text a 6-digit code");
  });

  it("the card says the file is ready but locked, and points to the unlock", () => {
    const html = render(lockedStatus(["email"]));
    expect(html).toContain("Your voucher is ready. Confirm it&#x27;s you above to download it.");
  });
});

describe("OrderStatusView: while the operator is asked to cancel", () => {
  const HEADLINE = "We are cancelling your booking with the operator.";
  const cancelling = (over: Partial<CustomerItemStatus> = {}) => item({ state: "cancellation_processing", tickets: { fulfilment: "issued", documents: [] }, ...over });
  const page = (over: Partial<CustomerOrderStatus> = {}) =>
    render(status({ state: "cancellation_processing", tone: "progress", headline: HEADLINE, nextStep: "This page updates by itself.", canDownload: false, unlockChannels: ["email"], items: [cancelling()], ...over }));
  const PRIMARY = "bg-sun-500";

  it("the cancellation leads; the voucher that is still valid opens from its own item, as a side action", () => {
    const html = page();
    expect(html).toContain(HEADLINE);
    expect(html).toContain("Your voucher stays valid until the operator confirms the cancellation. To open it, confirm it&#x27;s you.");
    expect(html).not.toContain("Your voucher is ready");
    expect(html.match(/Send me a code/g)).toHaveLength(1);
    expect(html.indexOf("Send me a code")).toBeGreaterThan(html.indexOf("What you booked"));
    expect(html).not.toContain(PRIMARY);
  });

  it("a viewer who may download: a plain link in the item, no download key and no ticket email on top", () => {
    const html = page({
      canDownload: true,
      items: [cancelling({ tickets: { fulfilment: "issued", documents: [doc] } })],
      delivery: { channel: "email", state: "sent", recipientMasked: "j•••@example.com", at: null, canResend: true, resendAvailableAt: null },
    });
    expect(html).not.toContain('data-testid="voucher-actions"');
    expect(html).not.toContain('data-testid="ticket-delivery"');
    expect(html.match(new RegExp(`href="${DOC_HREF}"`, "g"))).toHaveLength(1);
    expect(html).toContain("Your voucher stays valid until the operator confirms the cancellation.");
  });

  it("no voucher to open once the operator may have cancelled", () => {
    const html = page({ items: [cancelling({ tickets: { fulfilment: "not_applicable", documents: [] } })] });
    expect(html).not.toMatch(/Send me a code|stays valid/);
    expect(html).toContain("We&#x27;re checking your cancellation with the operator.");
  });

  it("the operator has cancelled it already: the item reads cancelled, not in progress", () => {
    const html = page({
      headline: "Your booking is cancelled.",
      items: [
        cancelling({
          tickets: { fulfilment: "not_applicable", documents: [] },
          cancellation: { kind: "requested", status: "requested", requestKind: "supported", requestedAt: "2030-01-02T10:00:00.000Z", updatedAt: "2030-01-02T10:00:00.000Z", cancelled: true },
        }),
      ],
    });
    expect(html).toContain("Our team is checking if a refund is due.");
    expect(html).not.toMatch(/Cancellation in progress|checking your cancellation with the operator|We are cancelling/);
  });

  it("another booked activity keeps the main button, and the code is offered once", () => {
    const html = page({ items: [cancelling(), item({ orderItemId: "0190a000-0000-7000-8000-0000000000a2", title: "Museum" })] });
    expect(html.match(/Send me a code/g)).toHaveLength(1);
    expect(html.indexOf("Send me a code")).toBeLessThan(html.indexOf("What you booked"));
    expect(html).toContain(PRIMARY);
  });

  it("refused: the voucher leads again", () => {
    const html = render(status({ canDownload: false, unlockChannels: ["email"], items: [item()] }));
    expect(html).toContain("Your voucher is ready. To keep it private, confirm it&#x27;s you.");
    expect(html.indexOf("Send me a code")).toBeLessThan(html.indexOf("What you booked"));
    expect(html).toContain(PRIMARY);
  });

  it("the headline can take the focus", () => {
    expect(page()).toMatch(/<h1[^>]*tabindex="-1"/i);
  });
});

describe("OrderStatusView: confirmation card", () => {
  it("a confirmed single item with a start time shows it, with the meeting-point line once the voucher is listed", () => {
    const html = render(status());
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).toContain("Show the voucher PDF at the meeting point");
    expect(html).not.toContain("jetty");
    expect(html).not.toContain("Barcode for value");
  });

  it("booked but the voucher not listed: a plain row, never the ticket shape (B4-1, FR-42)", () => {
    const html = render(
      status({ state: "confirmed_ticket_pending", items: [item({ state: "confirmed_ticket_pending", tickets: { fulfilment: "ticket_pending", documents: [] } })] }),
    );
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).not.toContain('data-testid="ticket-card"');
    expect(html).toContain('data-testid="booked-row"');
    expect(html).toContain("Booked. Your voucher is being prepared.");
    expect(html).not.toContain("Show the voucher PDF");
    expect(html).not.toContain('data-testid="not-your-ticket"');
  });

  it("tickets issued but no file listed yet: still the plain row; the card comes with the file", () => {
    const pending = render(status({ items: [item({ tickets: { fulfilment: "issued", documents: [] } })] }));
    expect(pending).not.toContain('data-testid="ticket-card"');
    expect(pending).toContain('data-testid="booked-row"');
    const ready = render(status());
    expect(ready).toContain('data-testid="ticket-card"');
    expect(ready).not.toContain('data-testid="booked-row"');
  });

  it.each(["awaiting_payment", "payment_processing", "booking_processing", "needs_attention", "refunded"] as const)("not shown while %s", (state) => {
    const html = render(status({ state, items: [item({ state, tickets: { fulfilment: "not_applicable", documents: [] } })] }));
    expect(html).not.toContain('data-testid="booking-confirmation"');
  });

  it("without a start time: the date-only card, never 00:00", () => {
    const html = render(status({ items: [item({ timeslot: null, tickets: { fulfilment: "issued", documents: [doc] } })] }));
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).toContain('data-variant="date_only"');
    const card = html.slice(html.indexOf('data-testid="ticket-card"'), html.indexOf("items-heading"));
    expect(card).not.toContain("00:00");
    expect(card).not.toContain("When (Dubai time)");
  });

  it("a free-text time (an agent's '21:00 sailing') falls back to the date, with the time as given", () => {
    const html = render(status({ items: [item({ timeslot: "21:00 sailing", tickets: { fulfilment: "issued", documents: [doc] } })] }));
    expect(html).toContain('data-variant="date_only"');
    expect(html).toContain("21:00 sailing");
  });

  it("names a known pickup in the card instead of 'where to go is on your voucher'", () => {
    const html = render(status({ items: [item({ pickup: { time: "16:30", hotel: "Synthetic Marina Hotel" }, tickets: { fulfilment: "issued", documents: [doc] } })] }));
    const card = html.slice(html.indexOf('data-testid="ticket-card"'), html.indexOf("items-heading"));
    expect(card).toContain("Pickup at");
    expect(card).toContain("16:30");
    expect(card).toContain("Synthetic Marina Hotel");
    expect(card).toContain("Have the voucher PDF ready at pickup.");
    expect(card).not.toContain("Where to go is on your voucher.");
  });

  it("a single-item order shows its total on the card", () => {
    expect(render(status())).toContain(">Paid</p>");
  });
});

describe("OrderStatusView: tracker", () => {
  it("single item, booked: neutral row names with the state in words", () => {
    const html = render(status());
    expect(html).toMatch(/>Payment<\/p>/);
    expect(html).toMatch(/>Booking with the operator<\/p>/);
    expect(html).toMatch(/>Voucher<\/p>/);
    expect(html).not.toContain('data-testid="booking-progress"');
    // The headline is visible in the server render (no opacity 0 from the entrance).
    expect(html).not.toMatch(/style="opacity:0/);
  });

  it("an open-dated tickets order names its row Tickets (A7)", () => {
    const html = render(
      status({ items: [item({ timeslot: null, ticket: { validUntil: null, validityCopy: null, nonRefundableCopy: "Non-refundable.", types: [] }, tickets: { fulfilment: "issued", documents: [{ ...doc, kind: "tickets_pdf" }] } })] }),
    );
    expect(html).toMatch(/>Tickets<\/p>/);
    expect(html).toMatch(/<h4[^>]*>Tickets<\/h4>/);
    expect(html).not.toMatch(/>Voucher<\/(p|h4)>/);
  });

  it("several items: one row per activity with its own state, including a partial outcome", () => {
    const html = render(
      status({
        state: "partially_fulfilled",
        headline: "Part of your order is booked.",
        items: [
          item({ orderItemId: "a", title: "Dhow cruise dinner", state: "confirmed", tickets: { fulfilment: "issued", documents: [] } }),
          item({ orderItemId: "b", title: "Desert safari", state: "refund_processing", tickets: { fulfilment: "not_applicable", documents: [] } }),
        ],
      }),
    );
    expect(html).toContain("Your activities</h2>");
    expect(html).toContain("2 activities");
    expect(html).toMatch(/>Dhow cruise dinner<\/p><p[^>]*>[^<]+<\/p>/);
    expect(html).toMatch(/>Desert safari<\/p><p[^>]*>[^<]+<\/p>/);
    // A5 and B4-1: the booked item gets a plain row while its voucher is not listed; the refunding one gets nothing.
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).not.toContain('data-testid="ticket-card"');
    expect(html.match(/data-testid="booked-row"/g)).toHaveLength(1);
    expect(html).toContain('data-item-id="a"');
    expect(html).not.toContain('data-item-id="b"');
  });

  it("an unreadable total does not throw", () => {
    expect(() => render(status({ totalMinor: "not-a-number" }))).not.toThrow();
  });
});

describe("OrderStatusView: unreadable amount (follow-up C)", () => {
  it("hides the price instead of printing 0.00; the card stays, without its Paid cell", () => {
    const html = render(status({ totalMinor: "not-a-number" }));
    // Tags dropped: the amount shows the Dirham sign, with "AED" as screen-reader text.
    expect(html.replace(/<[^>]+>/g, "")).not.toContain("AED 0.00");
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).not.toContain(">Paid</p>");
  });
});

describe("OrderStatusView: open-dated tickets (doc 29 Batch 5)", () => {
  const ticketDoc = { ...doc, kind: "tickets_pdf" as const };
  const ticket = {
    validUntil: "2030-07-16",
    validityCopy: "Ticket valid until Tuesday, 16 July 2030.",
    nonRefundableCopy: "These tickets are non-refundable once issued.",
    types: [
      { label: "Park A (adult)", count: 2 },
      { label: "Park B (adult)", count: 2 },
    ],
  };
  const ticketItem = (over: Partial<CustomerItemStatus> = {}) =>
    item({
      title: "Synthetic attraction",
      timeslot: null,
      paxLabel: "2 adults",
      cancellationTerms: ticket.nonRefundableCopy,
      cancellation: { kind: "not_eligible", reason: "tickets_issued", exceptionAllowed: true },
      ticket,
      tickets: { fulfilment: "issued", documents: [ticketDoc] },
      ...over,
    });

  it("the ticket card shows the visit date without a time, the validity, each ticket type, non-refundable once issued and the secure download", () => {
    const html = render(status({ items: [ticketItem()] }));
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).toContain("Visit date");
    expect(html).not.toContain("When (Dubai time)");
    expect(html).toContain("Ticket valid until Tuesday, 16 July 2030.");
    expect(html).toContain("Park A (adult) × 2");
    expect(html).toContain("Park B (adult) × 2");
    expect((html.match(/These tickets are non-refundable once issued\./g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('data-testid="ticket-card-download"');
    expect(html).toContain("Download tickets");
    // The download goes through the access-checked document route only.
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h.includes("/api/tickets/"));
    expect(new Set(hrefs)).toEqual(new Set([DOC_HREF]));
  });

  it("not authorised: no ticket card, no download and no document URL; the code unlock instead", () => {
    const html = render(status({ canDownload: false, items: [ticketItem({ tickets: { fulfilment: "issued", documents: [] } })] }));
    expect(html).toContain('data-testid="booking-confirmation"');
    expect(html).not.toContain('data-testid="ticket-card"');
    expect(html).toContain("Booked. Your tickets are ready. Confirm it&#x27;s you above to download them.");
    expect(html).not.toContain('data-testid="ticket-card-download"');
    expect(html).not.toContain("/api/tickets/documents/");
    expect(html).toContain("These tickets are non-refundable once issued.");
  });

  it("a voucher booking keeps the voucher card and label", () => {
    const html = render(status());
    expect(html).toContain("Download voucher");
    expect(html).not.toContain("Visit date");
    expect(html).not.toContain("non-refundable once issued");
  });
});

describe("OrderStatusView: an external supplier's booking (doc 29 Batch 6)", () => {
  const statement = "This operator confirms bookings through their own system, so confirmation can take a few minutes after you pay.";

  it("shows the item's confirmation statement while waiting, with no download before the operator confirms", () => {
    const html = render(
      status({
        state: "booking_processing",
        tone: "progress",
        headline: "Payment received. We're booking your Dhow cruise dinner with the operator.",
        nextStep: "This operator confirms through their own system, so it can take a few minutes. This page updates by itself.",
        steps: {
          payment: { status: "done", label: "Payment received", at: "2030-01-01T10:01:00.000Z" },
          booking: { status: "in_progress", label: "Confirming with the operator", at: null },
          tickets: { status: "not_started", label: "Follows the operator's confirmation", at: null },
          refund: null,
        },
        items: [item({ state: "booking_processing", tickets: { fulfilment: "not_applicable", documents: [] }, externalConfirmation: statement })],
        pollAfterMs: 5_000,
      }),
    );
    expect(html).toContain('data-testid="external-confirmation"');
    expect(html).toContain(statement);
    expect(html).not.toContain("/api/tickets/documents/");
  });

  it("keeps the statement once booked, and shows none for an item without it", () => {
    expect(render(status({ items: [item({ tickets: { fulfilment: "issued", documents: [doc] }, externalConfirmation: statement })] }))).toContain(statement);
    expect(render(status())).not.toContain('data-testid="external-confirmation"');
  });
});

describe("OrderStatusView: a released external hold (owner decision d)", () => {
  it("offers the existing 'Send it to our team' inquiry route, only when the projection names it", () => {
    const html = render(status({ state: "payment_released", tone: "neutral", inquiryHref: "/inquiry?from=booking&reason=external_hold", items: [item({ state: "payment_released", tickets: { fulfilment: "not_applicable", documents: [] } })] }));
    expect(html).toContain('data-testid="send-to-team"');
    expect(html).toContain('href="/inquiry?from=booking&amp;reason=external_hold"');
    expect(html).toContain("Send it to our team");
    expect(render(status())).not.toContain('data-testid="send-to-team"');
  });
});

describe("OrderStatusView: honesty items (B4-1, owner decision 5)", () => {
  const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("says 'updated' once, in the tracker line under the reference", () => {
    const html = render(status());
    expect(text(html).match(/updated/gi)).toHaveLength(1);
    expect(text(html)).toContain("Reference OUT-00000001 · updated 14:43 Dubai time");
    expect(html).not.toContain("Last updated");
  });

  it("the download key names the file type and size from byteSize, under 'This page is not your voucher'", () => {
    const html = render(status());
    const link = html.match(/<a [^>]*data-slot="download-button"[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(text(link)).toContain("Download voucher (PDF, 47 KB)");
    expect(html).toContain("This page is not your voucher. Download the PDF.");
    // The size is said once, inside the key.
    expect(text(html).match(/47 KB/g)).toHaveLength(1);
  });

  it("no size when byteSize is unknown", () => {
    const html = render(status({ items: [item({ tickets: { fulfilment: "issued", documents: [{ ...doc, byteSize: null }] } })] }));
    const link = html.match(/<a [^>]*data-slot="download-button"[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(text(link)).toContain("Download voucher (PDF)");
    expect(link).not.toMatch(/KB|MB|bytes/);
  });

  it("a tickets order says ticket", () => {
    const html = render(
      status({ items: [item({ timeslot: null, ticket: { validUntil: null, validityCopy: null, nonRefundableCopy: "Non-refundable.", types: [] }, tickets: { fulfilment: "issued", documents: [{ ...doc, kind: "tickets_pdf" }] } })] }),
    );
    expect(html).toContain("This page is not your ticket. Download the PDF.");
  });

  it("the top block (an item without a card) has the same line and the size in the key", () => {
    const html = render(status({ state: "completed", items: [item({ state: "completed", tickets: { fulfilment: "issued", documents: [doc] } })] }));
    const block = html.slice(html.indexOf('data-testid="voucher-actions"'));
    expect(block).toContain("This page is not your voucher. Download the PDF.");
    expect(text(block)).toContain("Download voucher (PDF, 47 KB)");
  });

  it("a done step carries its time in the progress summary; a step not done carries none", () => {
    const done = text(render(status()));
    expect(done).toContain("Payment Done, 14:01 Dubai time");
    expect(done).toContain("Booking with the operator Done, 14:41 Dubai time");
    expect(done).toContain("Voucher Done, 14:43 Dubai time");
    // While the voucher is being prepared the milestones show (A6): times on the done rows only.
    const pending = render(
      status({
        state: "confirmed_ticket_pending",
        steps: {
          payment: { status: "done", label: "Payment received", at: "2030-01-01T10:01:00.000Z" },
          booking: { status: "done", label: "Booked with the operator", at: "2030-01-01T10:41:00.000Z" },
          tickets: { status: "in_progress", label: "Voucher being prepared", at: "2030-01-01T10:42:00.000Z" },
          refund: null,
        },
        items: [item({ state: "confirmed_ticket_pending", tickets: { fulfilment: "ticket_pending", documents: [] } })],
      }),
    );
    expect(pending).toContain('data-milestone="tickets" data-state="current"');
    expect(text(pending)).toContain("14:01 Dubai time");
    expect(text(pending)).toContain("14:41 Dubai time");
    expect(text(pending)).not.toContain("14:42");
  });

  it("keeps one h1 and one live region in every state", () => {
    for (const s of [
      status(),
      status({ state: "confirmed_ticket_pending", items: [item({ state: "confirmed_ticket_pending", tickets: { fulfilment: "ticket_pending", documents: [] } })] }),
      status({ canDownload: false, items: [item({ tickets: { fulfilment: "issued", documents: [] } })] }),
    ]) {
      const html = render(s);
      expect(html.match(/<h1/g)).toHaveLength(1);
      expect(html.match(/aria-live=/g)).toHaveLength(1);
    }
  });

  it("keeps the brand mark as the thumbnail: the projection carries no operator photo (B-22)", () => {
    const html = render(status());
    expect(html).toContain('src="/brand/outlyy-mark.svg"');
  });
});
