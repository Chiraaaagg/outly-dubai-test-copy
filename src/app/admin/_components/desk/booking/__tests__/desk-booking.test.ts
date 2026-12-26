import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QRCode } from "@/components/desk-imports/qr-code";
import { CLIENT_ASKED_TEXT, REFUND_STARTING_TEXT, type DeskFileView } from "@/server/staffdesk/contracts";
import { DeskBooking } from "../desk-booking";
import { ALL_PHASES, approval, check, linkPayment, NOW, qrPayment, viewOf } from "./_view";

/**
 * The booking screen in every state (plan 2.14, 2.16). The unit project has no DOM, so these are static renders of what the
 * server view says; the rules behind the buttons are in next-step.test.ts. All data is synthetic.
 */

const actions = vi.hoisted(() => new Map<string, ReturnType<typeof vi.fn>>());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/desk" }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, prefetch: _p, ...rest }: { href: string; children?: unknown; prefetch?: unknown } & Record<string, unknown>) => createElement("a", { href, ...rest }, children as never),
  };
});
vi.mock("@/app/admin/_actions/change-requests", () => ({ openChangeRequest: vi.fn(), closeChangeRequest: vi.fn() }));
vi.mock("@/app/admin/_actions/desk-notes", () => ({ addTeamNote: vi.fn() }));
vi.mock("@/app/admin/_actions/desk", () => {
  const names = [
    "approve", "cancelLink", "cancelPayment", "changeTicketEmail", "checkEmailCode", "checkPrice", "colleagues", "createBooking", "deskStatus", "getOffer", "giveTicketMyself", "handOver", "linkCopied", "moveToManual",
    "pickupHotels", "refreshForApproval", "replaceLink", "requestApproval", "resendTicket", "reviewChange", "searchOffers", "sendEmailCode", "sendPaymentLink", "startTimes", "takePayment", "ticketChatOpened",
    "updateClient", "updateDraft", "useEmail", "withdrawApproval",
  ];
  for (const n of names) actions.set(n, vi.fn());
  return Object.fromEntries(actions);
});

// React marks the border between two texts with a comment; the reader never sees it.
const html = (view: DeskFileView, qr: ReactNode = null) => renderToStaticMarkup(h(DeskBooking, { view, serverNow: NOW, qr })).replaceAll("<!-- -->", "");
/** The words on screen, for checks that do not care about markup. */
const text = (view: DeskFileView) =>
  html(view)
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

describe("every phase", () => {
  it.each(ALL_PHASES)("%s: draws, with one heading, one spoken line and the way back", (phase) => {
    const out = html(viewOf(phase));
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out.match(/aria-live="polite" class="sr-only"/g)).toHaveLength(1);
    expect(out).toContain('aria-label="Price and payment"');
    expect(out).toContain('href="/admin/desk"');
    expect(out).toContain(viewOf(phase).status.label.text);
  });

  it("calls no server action while it draws", () => {
    for (const phase of ALL_PHASES) html(viewOf(phase, { can: { approve: true } }));
    for (const [name, fn] of actions) expect(fn, name).not.toHaveBeenCalled();
  });

  it.each(ALL_PHASES)("%s: no kind of client, no staff code, no em dash", (phase) => {
    const out = text(viewOf(phase, { can: { approve: true } }));
    expect(out).not.toMatch(/walk-?in|WhatsApp client|authenticator|\u2014/i);
  });
});

describe("before payment", () => {
  it("draft: says what is missing", () => {
    const out = text(viewOf("draft", { missing: ["date", "start time"] }));
    expect(out).toContain("Not checked yet.");
    expect(out).toContain("Still needed: date, start time.");
    expect(out).not.toContain("Take payment");
  });

  it("the website hotel is a hint only while the pickup is open", () => {
    const lines = [{ ...viewOf("draft").lines[0], pickupRequired: true }];
    expect(text(viewOf("draft", { lines, websiteHotel: "Example Creek Hotel" }))).toContain("Client wrote: Example Creek Hotel");
    const chosen = viewOf("draft", { lines, websiteHotel: "Example Creek Hotel" });
    chosen.draft.lines[0].pickup = { hotelRef: "1", hotelName: "Example Marina Hotel" };
    expect(text(chosen)).not.toContain("Client wrote");
  });

  it("refused: the reason, no price, and the manual form when allowed", () => {
    const out = text(viewOf("refused"));
    expect(out).toContain("Over the Desk limit. Use the manual form.");
    expect(out).toContain("Move to manual form");
    expect(text(viewOf("refused", { can: { moveToManual: false } }))).not.toContain("Move to manual form");
  });

  it("priced: total, terms, seats and both ways to pay", () => {
    const out = text(viewOf("priced"));
    expect(text(viewOf("priced", { can: { moveToManual: false } }))).not.toContain("Client cannot pay by card");
    for (const words of ["AED 625.00", "Price held 8:00", "Checked 13:58. 14 seats left. VAT included.", "Free cancellation until", "Within policy", "Take payment by QR", "Send payment link", "Client's email code", "Give the ticket myself", "Client cannot pay by card"]) expect(out).toContain(words);
  });

  it("priced: the old and the new total when the price moved", () => {
    const out = text(viewOf("priced", { previousTotalMinor: 60_000 }));
    expect(out).toContain("The price changed");
    expect(out).toContain("AED 600.00");
  });

  it("an ended check offers only a new check", () => {
    const out = text(viewOf("priced", { check: check({ expiresAt: new Date(NOW - 1000).toISOString() }) }));
    expect(out).toContain("Check ended");
    expect(out).toContain("Check price again");
    expect(out).not.toContain("Take payment");
    expect(out).not.toContain("Client's email code");
  });

  it("delivery: nothing asked without an email, and by staff after one press", () => {
    const client = { ...viewOf("priced").client, email: null };
    expect(text(viewOf("priced", { client }))).toContain("No email, so you give the ticket: print it or send it in the chat. Add an email under Client to send it there.");
    const mine = text(viewOf("priced", { delivery: { choice: "by_staff", emailChecked: false, codeSentAt: null } }));
    expect(mine).toContain("You give the ticket yourself.");
    expect(mine).not.toContain("Client's email code");
    expect(text(viewOf("priced", { delivery: { choice: "email", emailChecked: true, codeSentAt: null } }))).toContain("Address checked.");
  });

  it("someone who may not sell reads why once, and gets no way to pay and no code to ask for", () => {
    const none = { takePayment: false, sendLink: false };
    const out = text(viewOf("priced", { sellStop: "not_pilot_user", needsApproval: true, can: none }));
    expect(out.match(/You are not on the list of people who may take payments yet\./g)).toHaveLength(1);
    expect(out).toContain("hand it over to a colleague who is");
    expect(out).not.toMatch(/Take payment|Send payment link|Send for approval|manager's approval|Client's email code/);
    expect(text(viewOf("approved", { sellStop: "limits_missing", can: none }))).toMatch(/The approval ends at 14:59\..*The Desk limits are not set\. Tell an admin\./);
    expect(text(viewOf("priced"))).not.toContain("may take payments yet");
  });

  it("costs show only to people who may see them", () => {
    const cost = { netAedMinor: 41_234, marginBps: 2_110, floorBps: 1_500 };
    expect(text(viewOf("priced", { cost, can: { seeCosts: true } }))).toMatch(/Supplier cost.*AED 412\.34.*21\.1%/);
    // Even a view that carried them by mistake.
    expect(text(viewOf("priced", { cost }))).not.toMatch(/Supplier cost|412\.34|21\.1%/);
  });
});

describe("approval", () => {
  it("the agent waits and can go on with the next client", () => {
    const out = text(viewOf("approval_requested", { needsApproval: true }));
    expect(out).toContain("Waiting for approval");
    expect(out).toContain("You can start the next client.");
    expect(out).not.toMatch(/Take payment|Approve /);
  });

  it("the manager sees the check start by itself and every change side by side", () => {
    const out = html(
      viewOf("approval_requested", {
        needsApproval: true,
        can: { approve: true },
        approval: approval({ changes: [{ field: "total", from: "AED 2,600.00", to: "AED 2,700.00" }, { field: "slot", from: "15:00", to: "15:30" }] }),
      }),
    );
    expect(out).toContain("Checking again");
    expect(out).toContain("The price changed after it was sent");
    expect(out).toContain("I have reviewed the change");
    expect(out).toContain("15:30");
  });

  it("approved: who, when and until when", () => {
    expect(text(viewOf("approved", { needsApproval: true }))).toContain("Approved by Test Manager, 13:59. Take payment or send the link before 14:59.");
    expect(text(viewOf("approved", { needsApproval: true, can: { sendLink: false } }))).toContain("13:59. Take payment before 14:59.");
  });

  it("a manager's own sale: approved by either way to pay, and no amount is named", () => {
    const own = (sendLink: boolean) => text(viewOf("priced", { needsApproval: true, can: { approve: true, sendLink } }));
    expect(own(true)).toContain("You approve it by taking the payment or sending the link.");
    expect(own(false)).toContain("You approve it by taking the payment.");
    expect(own(true)).not.toMatch(/2,500/);
  });
});

describe("way back from an approval", () => {
  it("shows each button only to the people who may press it", () => {
    expect(text(viewOf("approval_requested"))).toContain("Take back request");
    expect(text(viewOf("approval_requested", { can: { approve: true } }))).toContain("Take back request");
    expect(text(viewOf("approved"))).not.toMatch(/Withdraw approval|Take back request/);
    expect(text(viewOf("approved", { can: { approve: true } }))).toContain("Withdraw approval");
    expect(text(viewOf("awaiting", { can: { approve: true } }))).not.toMatch(/Withdraw approval|Take back request/);
  });
});

describe("payment", () => {
  it("the QR is drawn from the node the server passes, and the address is never a link", () => {
    const out = html(viewOf("awaiting"), h(QRCode, { value: "https://pay.example.test/session", "aria-label": "Payment QR code for Test Client, AED 625.00" }));
    expect(out).toContain('aria-label="Payment QR code for Test Client, AED 625.00"');
    expect(out).toContain("Read this to the client");
    expect(out).toContain("Client cannot pay by card");
    expect(out).not.toContain("pay.example.test");
  });

  it("the words read to the client end once, with and without partial refund steps", () => {
    const refundSteps = { v: 1 as const, basis: "slot_start" as const, startUtc: "2026-12-28T10:00:00.000Z", steps: [{ percent: 75, moreThanHours: 48, untilUtc: "2026-12-26T10:00:00.000Z" }] };
    expect(text(viewOf("awaiting", { check: check({ refundSteps }) }))).toContain("p to 75% back until Sat 26 Dec, 14:00. No refund after.");
    expect(text(viewOf("awaiting", { check: check({ refundSteps }) }))).not.toContain("after..");
    expect(text(viewOf("awaiting", { check: check() }))).toContain("Free cancellation until Thu 24 Dec, 14:00.");
  });

  it("no page to scan: says so and offers the same press again", () => {
    const out = text(viewOf("awaiting", { payment: qrPayment({ url: null }), can: { takePayment: true } }));
    expect(out).toContain("The payment page did not open.");
    expect(out).toContain("Try again");
    expect(out).not.toContain("Read this to the client");
  });

  it("a link: copy, chat, and two quiet ways to end it while it is live", () => {
    const live = { payment: linkPayment(), linkFirst: true, linkMessage: "Hi Test, here's the payment link." };
    const out = text(viewOf("awaiting", { ...live, can: { sendLink: true } }));
    for (const words of ["Hi Test, here's the payment link.", "Copy message", "WhatsApp chat", "Cancel link", "Replace link", "Total, paid in AED"]) expect(out).toContain(words);
    expect(out).not.toMatch(/Cancel this payment|Take payment|needs an approval/);
    expect(text(viewOf("awaiting", live))).not.toContain("Replace link");
    expect(text(viewOf("awaiting", { ...live, needsApproval: true, can: { sendLink: true } }))).toContain("Replacing closes this link. The new one needs an approval first.");
  });

  it("ended and changed links", () => {
    expect(text(viewOf("link_ended"))).toMatch(/The link has ended.*Replace link.*Check price again.*the client can also pay by QR/);
    expect(text(viewOf("link_changed"))).toMatch(/The price changed before the client paid.*AED 625\.00.*AED 650\.00.*Check price for a new link/);
    const gone = text(viewOf("link_changed", { linkChange: { fromMinor: 62_500, toMinor: null }, label: { text: "No seats left", next: "Tell the client, choose another time" } }));
    expect(gone).toContain("No seats left");
    expect(gone).toContain("Change the date, time or guests");
  });

  it("while a payment page is being closed there is nothing to press", () => {
    const out = text(viewOf("payment_ended", { can: { edit: false, moveToManual: false }, label: { text: "Closing the payment page", next: "Wait. Do not take other money yet" } }));
    expect(out).toContain("Wait. Do not take other money yet.");
    expect(out).not.toMatch(/Check price|Take payment|cannot pay by card/);
    expect(text(viewOf("payment_ended"))).toMatch(/The payment time has ended.*Check price again.*Client cannot pay by card/);
  });
});

describe("after payment", () => {
  it("a card that is only approved is not a payment", () => {
    const out = text(viewOf("authorized"));
    expect(out).toContain("Not confirmed yet");
    expect(out).toContain("Card approved, not charged yet. Reserving with TravelDesk.");
    expect(out).toContain("Payment received , not yet");
    expect(out).toContain("OUT-TEST-1, not confirmed yet");
  });

  it("captured and external wait: wait, and what to tell the client", () => {
    expect(text(viewOf("captured"))).toMatch(/Payment received , done.*Wait\. Do not book again and do not send another link\./);
    expect(text(viewOf("external_wait"))).toContain("Waiting for the operator, up to 30 minutes.");
  });

  it("confirmed: booked, and the server says when the ticket is late", () => {
    expect(text(viewOf("confirmed"))).toMatch(/Booked.*The ticket is being prepared\./);
    expect(text(viewOf("confirmed", { label: { tone: "warning", next: "Over 5 minutes. Call operations" } }))).toContain("Over 5 minutes. Call operations");
  });

  it("ticket: print, download from the real route, chat, and the number to read back", () => {
    const out = html(viewOf("ticket_ready"));
    expect(out).toContain("Print ticket");
    expect(out).toMatch(/href="\/api\/tickets\/documents\/tic"[^>]*download|download[^>]*href="\/api\/tickets\/documents\/tic"/);
    expect(out).toContain('href="https://wa.me/971500000177?text=Hi"');
    expect(out).toContain("+971500000177");
    expect(out).not.toContain("not confirmed yet");
  });

  it("the address can be added or corrected while the ticket is pending, but not before the charge", () => {
    for (const phase of ["captured", "external_wait", "confirmed", "ticket_ready"] as const) expect(text(viewOf(phase)), phase).toContain("Change email");
    expect(text(viewOf("captured", { client: { ...viewOf("captured").client, email: null } }))).toContain("Email the ticket");
    expect(text(viewOf("authorized"))).not.toMatch(/Change email|Email the ticket/);
    expect(text(viewOf("captured", { can: { changeEmail: false } }))).not.toContain("Change email");
  });

  it("a booked sale leads to a new booking for the same client", () => {
    for (const phase of ["confirmed", "ticket_ready"] as const) expect(text(viewOf(phase)), phase).toContain("Start another booking for this client");
    expect(html(viewOf("confirmed", { client: { ...viewOf("confirmed").client, phoneFull: null } }))).toMatch(/<a[^>]*href="\/admin\/desk"[^>]*>.*New booking/);
    for (const phase of ["captured", "external_wait", "attention", "priced"] as const) expect(text(viewOf(phase)), phase).not.toContain("Start another booking");
  });

  it("not booked: never reads as booked, and says what happened to the money", () => {
    expect(text(viewOf("not_booked_released"))).toContain("Your card wasn't charged; the hold will drop off.");
    const refunding = text(viewOf("not_booked_refunding", { payment: qrPayment({ url: null, refundMinor: 62_500 }) }));
    expect(refunding).toMatch(/Refund: AED 625\.00/);
    expect(refunding).not.toContain("Check price again");
    expect(text(viewOf("not_booked_refunding", { label: { text: "Cancelled, refund started" } }))).not.toContain("We couldn't confirm it");
    expect(text(viewOf("not_booked_refunded"))).toContain("Not booked, refunded");
  });

  it("cancelled a moment ago: the refund starts by itself, with true words for the client and no call to operations", () => {
    const out = text(viewOf("not_booked_refunding", { label: { text: REFUND_STARTING_TEXT, tone: "info", next: "The refund starts by itself. Wait" } }));
    expect(out).toContain("The refund starts by itself. Wait.");
    expect(out).toContain("Your booking is cancelled. We're starting your refund.");
    expect(out).not.toMatch(/Ask operations|couldn't confirm|Refund:|Print ticket/);
  });

  it("the refund is the money going back, never the payment, and no number when it is not known", () => {
    for (const payment of [qrPayment({ url: null, refundMinor: 46_875 }), linkPayment({ url: null, refundMinor: 46_875 })]) {
      const partial = text(viewOf("not_booked_refunding", { payment, label: { text: "Cancelled, refund started" } }));
      expect(partial).toMatch(/Refund: AED 468\.75/);
      expect(partial).not.toMatch(/Refund: AED 625/);
    }
    expect(text(viewOf("not_booked_refunding"))).not.toContain("Refund:");
    expect(text(viewOf("not_booked_refunded"))).not.toContain("Refund:");
  });

  it("a waiting cancellation: who acts next and what goes back, with no ticket to print", () => {
    const out = html(viewOf("cancel_waiting", { cancelByHand: true, promisedRefund: { percent: 75, refundMinor: 25_200, currency: "AED", upTo: true }, bookingHref: "/admin/bookings/OUT-TEST-1" }));
    const said = text(viewOf("cancel_waiting", { cancelByHand: true, promisedRefund: { percent: 75, refundMinor: 25_200, currency: "AED", upTo: true } }));
    expect(said).toContain("Operations asks TravelDesk to cancel it. Wait for the answer.");
    expect(said).toMatch(/The client gets what TravelDesk returns, at most 75% ?, AED 252\.00/);
    // Nothing promised as a sure refund, not even in the words for the client.
    expect(said).toContain("You get back what they return to us, once they confirm it.");
    expect(said).not.toContain("Your refund starts");
    expect(said).not.toMatch(/Print ticket|Ticket ready|Check price|not confirmed yet|Open the booking page|[\u2013\u2014]/);
    expect(out).toMatch(/href="\/admin\/bookings\/OUT-TEST-1"[^>]*>Open the booking page/);
    // An ordinary one, or an amount nobody can tell: no number.
    expect(text(viewOf("cancel_waiting"))).not.toContain("at most");
    // Recorded: that share, no longer the most.
    const recorded = text(viewOf("cancel_waiting", { cancelByHand: true, promisedRefund: { percent: 40, refundMinor: 13_440, currency: "AED", upTo: false } }));
    expect(recorded).toMatch(/TravelDesk returns 40% ?, AED 134\.40/);
    expect(recorded).not.toContain("at most");
    // Recorded as nothing: no word of money, for staff or for the client.
    const nothing = text(viewOf("cancel_waiting", { cancelByHand: true, promisedRefund: { percent: 0, refundMinor: 0, currency: "AED", upTo: false } }));
    expect(nothing).toContain("TravelDesk returns nothing, so the client gets no refund.");
    expect(nothing).toContain("They return nothing to us, so there is no refund.");
    expect(nothing).not.toMatch(/You get back|Your refund starts|AED 0/);
    // By hand with a percent nobody can read: still no refund that starts by itself. An ordinary one keeps its words.
    expect(text(viewOf("cancel_waiting", { cancelByHand: true }))).toContain("You get back what they return to us, once they confirm it.");
    expect(text(viewOf("cancel_waiting", { cancelByHand: true }))).not.toContain("Your refund starts");
    expect(text(viewOf("cancel_waiting"))).toContain("Your refund starts once they confirm it.");
  });

  it("cancelled by hand at TravelDesk already: the client is told that it is cancelled, and only what is known about the refund", () => {
    const label = { text: "Cancelled, no refund yet", tone: "warning", next: "Ask operations to record what TravelDesk returns" } as const;
    const said = (promisedRefund: { percent: number; refundMinor: number; currency: "AED"; upTo: boolean } | null) => text(viewOf("attention", { label, cancelByHand: true, promisedRefund }));
    const unknown = said({ percent: 75, refundMinor: 25_200, currency: "AED", upTo: true });
    expect(unknown).toContain("Ask operations to record what TravelDesk returns.");
    expect(unknown).toMatch(/at most 75% ?, AED 252\.00/);
    expect(unknown).toContain("Your booking is cancelled. Our team is checking if a refund is due.");
    expect(said(null)).toContain("Your booking is cancelled. Our team is checking if a refund is due.");
    const some = said({ percent: 40, refundMinor: 13_440, currency: "AED", upTo: false });
    expect(some).toMatch(/TravelDesk returns 40% ?, AED 134\.40/);
    expect(some).toContain("Your booking is cancelled. You get back what the operator returns to us.");
    const nothing = said({ percent: 0, refundMinor: 0, currency: "AED", upTo: false });
    expect(nothing).toContain("TravelDesk returns nothing, so the client gets no refund.");
    expect(nothing).toContain("Your booking is cancelled. The operator returns nothing to us, so there is no refund.");
    for (const out of [unknown, some, nothing]) expect(out).not.toMatch(/cancelling your booking|once they confirm|[\u2013\u2014]/);
    // Not made by hand: no ready words, as before.
    expect(text(viewOf("attention", { label }))).not.toContain("You can tell the client");
  });

  it("a client who asked to cancel: said above the ticket, which stays", () => {
    const out = text(viewOf("ticket_ready", { label: { text: "Client asked to cancel", tone: "warning", next: "Operations answers the client. The booking stands until then" } }));
    expect(out).toContain("Operations answers the client. The booking stands until then");
    expect(out).toContain("Print ticket");
  });

  it("a client who asked to cancel is not told that the ticket is on its way; everybody else still is", () => {
    const words = "You're booked. Your ticket is on its way.";
    const asked = text(viewOf("confirmed", { label: { text: CLIENT_ASKED_TEXT, tone: "warning", next: "Free cancellation ends Fri 25 Dec, 19:23. Ask operations to cancel it before then" } }));
    expect(asked).toContain("Free cancellation ends Fri 25 Dec, 19:23.");
    expect(asked).toContain("You can start the next client.");
    expect(asked).not.toMatch(/You can tell the client|on its way/);
    for (const label of [{}, { text: "Booked, ticket pending", tone: "warning" }, { text: "Cancellation refused, booking stands", tone: "warning" }] as const) expect(text(viewOf("confirmed", { label }))).toContain(words);
  });

  it("only a booking still on its way to a confirmation reads as not confirmed yet", () => {
    const marked = ALL_PHASES.filter((phase) => text(viewOf(phase)).includes("OUT-TEST-1, not confirmed yet"));
    expect(marked).toEqual(["awaiting", "authorized", "captured", "external_wait"]);
    expect(text(viewOf("not_booked_refunding", { label: { text: "Cancelled, refund started" } }))).toContain("OUT-TEST-1");
  });

  it("attention stops everything", () => {
    const out = text(viewOf("attention"));
    expect(out).toContain("Do not book again and do not take another payment.");
    expect(out).not.toMatch(/Take payment|Send payment link|Check price|Open the booking page/);
    expect(html(viewOf("attention", { bookingHref: "/admin/bookings/OUT-TEST-1" }))).toMatch(/href="\/admin\/bookings\/OUT-TEST-1"[^>]*>Open the booking page/);
  });

  it("a request that is still open after the booking was cancelled can be closed on the file", () => {
    const open = { id: "c1", orderItemId: "i1", kind: "date" as const, details: "Please move it to Sunday", wantedDate: "2026-12-27", askedBy: "Test Agent", mine: false, askedAt: "2026-12-25T06:00:00.000Z", answerBy: "2026-12-25T10:00:00.000Z", closed: null };
    const change = { orderItemId: "i1", what: "Example Desert Drive, Sat 26 Dec", open, last: null, canAsk: false, canAnswer: true, cancelledSince: true, answerHref: null };
    for (const phase of ["confirmed", "cancel_waiting", "not_booked_refunding", "not_booked_refunded", "attention"] as const) {
      const out = text(viewOf(phase, { change }));
      expect(out, phase).toContain("Change asked");
      expect(out, phase).toContain("Please move it to Sunday");
      expect(text(viewOf(phase)), phase).not.toContain("Change asked");
    }
  });

  it("a refused cancellation: the booking stands and the ticket is still handed over, and nobody is sent to a page with nothing to do", () => {
    const label = { text: "Cancellation refused, booking stands", tone: "warning", next: "Tell the client they can still use the ticket. Print it or send it in the chat" } as const;
    const out = text(viewOf("ticket_ready", { label, bookingHref: "/admin/bookings/OUT-TEST-1" }));
    expect(out).toContain("Cancellation refused, booking stands");
    expect(out).toContain("Tell the client they can still use the ticket. Print it or send it in the chat");
    expect(out).toContain("Print ticket");
    expect(out).not.toMatch(/checking your booking|can't be opened|Open the booking page/);
    // Its ticket is still on the way.
    const early = text(viewOf("confirmed", { label: { ...label, next: "Tell the client. The ticket is not here yet" } }));
    expect(early).toMatch(/Cancellation refused, booking stands.*The ticket is not here yet/);
    expect(early).not.toContain("Open the booking page");
  });

  it("manual: points to the form", () => {
    expect(html(viewOf("manual"))).toContain(`href="/admin/inquiries/${viewOf("manual").id}"`);
  });
});

describe("what a person may do", () => {
  it("no Change buttons once the booking is locked", () => {
    expect(html(viewOf("priced"))).toContain('<span class="sr-only"> client</span>');
    expect(html(viewOf("awaiting"))).not.toContain('<span class="sr-only"> client</span>');
  });

  it("hand over only when allowed", () => {
    expect(text(viewOf("captured"))).toContain("Hand over to a colleague");
    expect(text(viewOf("captured", { can: { handOver: false } }))).not.toContain("Hand over to a colleague");
  });
});

describe("source rules", () => {
  const dir = join(process.cwd(), "src/app/admin/_components/desk/booking");
  const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f));

  it("the QR encoder and the server never reach the browser part", () => {
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const source = readFileSync(join(dir, f), "utf8");
      expect(source, f).not.toMatch(/desk-imports\/qr-code|from "qrcode"|requireFreshTotp|totp/i);
      // From the server only the shared vocabulary, which holds no server code.
      for (const m of source.matchAll(/from "@\/server\/([^"]+)"/g)) expect(["staffdesk/contracts", "staffdesk/after-sale-contracts"], f).toContain(m[1]);
    }
    expect(readFileSync(join(process.cwd(), "src/components/desk-imports/qr-code.tsx"), "utf8")).toContain('import "server-only";');
  });
});
