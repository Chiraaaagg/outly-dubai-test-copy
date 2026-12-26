import { describe, expect, it } from "vitest";
import {
  historyText,
  isWaiting,
  labelOf,
  lastWasLink,
  linkMessage,
  pollAfterMs,
  saleLabel,
  stageOf,
  ticketGiven,
  ticketWaits,
  type DeskCancelFacts,
  type DeskFacts,
  type DeskItemFacts,
  type DeskLabelContext,
  type DeskLinkFacts,
  type DeskOrderFacts,
} from "../desk-labels";

/** Thu 24 Dec 2026, 14:00 in Dubai. All data here is synthetic. */
const NOW = Date.parse("2026-12-24T10:00:00.000Z");
const MIN = 60_000;
const at = (minutes: number) => new Date(NOW + minutes * MIN).toISOString();

const NO_TICKET = { openedAt: null, chatOpenedAt: null, emailedAt: null };
const file = (over: Partial<DeskFacts> = {}): DeskFacts => ({ movedToManual: false, refusal: null, check: null, requestedAt: null, approval: null, link: null, order: null, ticket: NO_TICKET, ...over });
const check = (over: Partial<NonNullable<DeskFacts["check"]>> = {}) => ({ quoteId: "q1", totalMinor: 62_500, totalAedMinor: 62_500, checkedAt: at(-2), expiresAt: at(8), ...over });
const link = (over: Partial<DeskLinkFacts> = {}): DeskLinkFacts => ({ id: "l1", issuedAt: at(-10), expiresAt: at(42), pressedAt: null, closedAt: null, closeReason: null, noSeats: false, ...over });
const item = (over: Partial<DeskItemFacts> = {}): DeskItemFacts => ({ booking: null, flagged: false, confirmedAt: null, wasConfirmed: false, ticketIssued: false, ticketReadyAt: null, cancel: null, ...over });
const order = (over: Partial<DeskOrderFacts> = {}): DeskOrderFacts => ({
  id: "o1",
  quoteId: "q1",
  placedAt: at(-5),
  status: "pending_payment",
  viaLink: false,
  cancelRequested: false,
  pageReady: true,
  payUntil: at(20),
  saga: "session_created",
  sagaFlagged: false,
  captured: false,
  refundStarted: false,
  refundDone: false,
  noRefund: false,
  remedy: null,
  items: [item()],
  changedAt: at(-5),
  ...over,
});
const booked = (over: Partial<DeskItemFacts> = {}) => item({ booking: "confirmed", confirmedAt: at(-1), wasConfirmed: true, ...over });
const ready = (minutes = -1) => booked({ ticketIssued: true, ticketReadyAt: at(minutes) });

function read(f: DeskFacts, over: Partial<DeskLabelContext> = {}) {
  const stage = stageOf(f, NOW);
  const ctx: DeskLabelContext = { manager: false, needsApproval: false, byLink: lastWasLink(f), links: true, stop: null, refusal: f.refusal?.code ?? null, ticket: f.ticket, now: NOW, ...over };
  return { stage, ctx, label: labelOf(stage, ctx) };
}
const text = (f: DeskFacts, over?: Partial<DeskLabelContext>) => read(f, over).label.text;
const paid = (over: Partial<DeskOrderFacts>) => file({ order: order({ status: "paid", saga: "captured", captured: true, ...over }) });

describe("before a payment", () => {
  it("draft: Not checked, and a check whose time ended reads the same", () => {
    expect(read(file()).label).toMatchObject({ text: "Not checked", next: "Finish the booking" });
    expect(read(file({ check: check({ expiresAt: at(-1) }) })).label).toMatchObject({ text: "Not checked", next: "Check the price again" });
  });

  it("refused: names the way on for each kind of refusal", () => {
    const refused = (code: NonNullable<DeskFacts["refusal"]>["code"]) => read(file({ refusal: { code, at: at(-1) } })).label;
    expect(refused("no_seats")).toMatchObject({ text: "Cannot be booked here", next: "Change guests, date or time" });
    expect(refused("over_desk_limit").next).toBe("Use the manual form");
    expect(refused("supplier_unavailable").text).toBe("Price not checked");
    expect(refused("wallet_low").next).toBe("Ask operations");
  });

  it("priced: the next step follows the approval limit and the person", () => {
    const f = file({ check: check() });
    expect(read(f).label).toMatchObject({ text: "Price checked", next: "Take payment or send a link" });
    expect(read(f, { needsApproval: true }).label.next).toBe("Send for approval");
    expect(read(f, { needsApproval: true, manager: true }).label.next).toBe("Approve and take payment, or send a link");
  });

  it("names no link while links are switched off", () => {
    const off = { links: false };
    const f = file({ check: check() });
    expect(read(f, off).label.next).toBe("Take payment");
    expect(read(f, { ...off, needsApproval: true, manager: true }).label.next).toBe("Approve and take payment");
    const ended = link({ expiresAt: at(-1) });
    for (const l of [ended, { ...ended, closedAt: at(-1), closeReason: "changed" as const }]) expect(read(file({ link: l }), off).label.next).toMatch(/check the price again/i);
    expect(read(file({ link: ended, check: check({ checkedAt: at(0) }) }), off).label.next).toBe("Take payment");
  });

  it("points someone who may not sell to a person who may", () => {
    const f = file({ check: check() });
    expect(read(f, { stop: "not_pilot_user", needsApproval: true }).label.next).toBe("Hand it over to a colleague who may take payments");
    expect(read(f, { stop: "limits_missing", manager: true }).label.next).toBe("Tell an admin: the Desk limits are not set");
  });

  it("approval requested: first in the list for a manager, a wait for the agent", () => {
    const f = file({ check: check(), requestedAt: at(-1) });
    expect(read(f, { manager: true }).label).toMatchObject({ text: "Needs your approval", rank: 0 });
    expect(text(f)).toBe("Waiting for approval");
  });

  it("approved: only for the approved total and only in time", () => {
    const approval = { approvedAt: at(-1), expiresAt: at(29), totalMinor: 62_500 };
    expect(read(file({ check: check(), approval })).label).toMatchObject({ text: "Approved", next: "Take payment or send the link before 14:29" });
    expect(read(file({ check: check(), approval }), { links: false }).label.next).toBe("Take payment before 14:29");
    expect(text(file({ check: check({ totalMinor: 70_000 }), approval }))).toBe("Price checked");
    expect(text(file({ check: check(), approval: { ...approval, expiresAt: at(-1) } }))).toBe("Price checked");
  });

  it("manual: wins over everything else", () => {
    expect(text(file({ movedToManual: true, check: check(), link: link() }))).toBe("Moved to manual form");
  });
});

describe("waiting for money", () => {
  it("awaiting by QR, by link, and after the client opened the page", () => {
    expect(read(file({ order: order() })).label).toMatchObject({ text: "Awaiting payment", next: "Client pays by QR" });
    expect(read(file({ link: link() })).label.next).toBe("Link open until Thu 24 Dec, 14:42");
    expect(read(file({ link: link({ pressedAt: at(-3) }) })).label.next).toBe("Payment page opened 13:57");
  });

  it("awaiting without an address: says the page could not be opened", () => {
    expect(read(file({ order: order({ pageReady: false }) })).label.next).toBe("Could not open the payment page. Try again.");
  });

  it("link ended: by time or by its row, until the price is checked again", () => {
    const ended = link({ expiresAt: at(-1) });
    expect(text(file({ link: ended }))).toBe("Link ended");
    expect(text(file({ link: { ...ended, closedAt: at(-1), closeReason: "expired" } }))).toBe("Link ended");
    expect(text(file({ link: ended, check: check({ checkedAt: at(0) }) }))).toBe("Price checked");
  });

  it("link changed: a new price, or no seats left", () => {
    const changed = link({ closedAt: at(-1), closeReason: "changed" });
    expect(text(file({ link: changed }))).toBe("Price changed");
    expect(text(file({ link: { ...changed, noSeats: true } }))).toBe("No seats left");
  });

  it("payment ended: closing first, then ended, and the file stays blocked while it closes", () => {
    const closing = order({ cancelRequested: true });
    expect(text(file({ order: closing }))).toBe("Closing the payment page");
    expect(isWaiting(stageOf(file({ order: closing }), NOW), closing)).toBe(true);
    expect(text(file({ order: order({ payUntil: at(-1) }) }))).toBe("Payment time ended");
    expect(text(file({ order: order({ saga: "failed", status: "payment_failed" }) }))).toBe("Payment time ended");
  });
});

describe("Three states: approved, received and booked are never mixed", () => {
  it("authorized: never reads as paid or booked", () => {
    for (const saga of ["authorized", "reserve_pending", "reserved"]) {
      const label = read(file({ order: order({ saga }) })).label;
      expect(label.text).toBe("Card approved, not charged yet");
      expect(`${label.text} ${label.next}`).not.toMatch(/\bpaid\b|received|booked/i);
    }
  });

  it("captured: money received, not booked yet", () => {
    const label = read(paid({ saga: "confirm_pending", items: [item({ booking: "confirming" })] })).label;
    expect(label.text).toBe("Payment received");
    expect(label.text).not.toMatch(/booked/i);
  });

  it("confirmed: only a confirmed item with a full charge reads as booked", () => {
    expect(text(paid({ status: "confirmed", saga: "fulfilled", items: [booked()] }))).toBe("Booked, ticket pending");
    expect(read(paid({ status: "confirmed", saga: "fulfilled", items: [booked({ confirmedAt: at(-6) })] })).label.next).toBe("Over 5 minutes. Call operations");
    expect(text(paid({ captured: false, saga: "fulfilled", items: [booked()] }))).toBe("Payment stopped");
  });

  it("confirmed in part: says how many", () => {
    expect(text(paid({ saga: "fulfilled", items: [booked(), item({ booking: "rejected" })] }))).toBe("1 of 2 booked, ticket pending");
  });
});

describe("Pending is never booked and never free to book again", () => {
  it("external wait: up to 30 minutes, then a call to operations", () => {
    const f = (flagged: boolean) => read(paid({ status: "supplier_pending", saga: "confirm_pending", items: [item({ booking: "awaiting_external", flagged })] })).label;
    expect(f(false)).toMatchObject({ text: "Waiting for the operator", next: "Wait up to 30 minutes. Do not book again" });
    expect(f(true).next).toContain("do not book again");
  });

  it.each(["outcome_unknown", "not_found_unresolved", "manual_review", "cancel_unverified", "cancel_refused"])("attention: %s, whatever the money did", (booking) => {
    for (const saga of ["captured", "confirm_pending", "refund_pending", "released", "refunded", "fulfilled"]) {
      // `cancel_refused` here is a hold that was never confirmed; a confirmed booking stands (see "an open cancellation").
      const { stage, label } = read(paid({ saga, items: [item({ booking })] }));
      expect(stage.phase).toBe("attention");
      expect(label.text).toBe("Outcome unknown");
      expect(label.next).toContain("Do not book again");
    }
  });

  it("attention: a stopped payment, first in the list for a manager", () => {
    const f = file({ order: order({ saga: "attention" }) });
    expect(read(f, { manager: true }).label).toMatchObject({ text: "Payment stopped", tone: "danger", rank: 0 });
    expect(read(f).label.next).toBe("Call a manager. Do not book again");
    // Closed by an admin: the booking can go on.
    expect(stageOf(file({ order: order({ saga: "attention", status: "cancelled" }), check: check({ quoteId: "q2" }) }), NOW).phase).toBe("priced");
  });

  it("a multi-item sale with one item unclear is not booked", () => {
    expect(text(paid({ saga: "confirm_pending", items: [booked(), item({ booking: "outcome_unknown" })] }))).toBe("Outcome unknown");
  });
});

describe("not booked", () => {
  const released = (over: Partial<DeskOrderFacts> = {}) => file({ order: order({ saga: "released", status: "payment_failed", items: [item({ booking: "rejected" })], ...over }) });

  it("released: card not charged, with the reason when it is known", () => {
    expect(text(released())).toBe("Not booked, card not charged");
    expect(text(released({ remedy: "late_payment" }))).toBe("Paid too late");
    expect(text(released({ remedy: "desk_reserve_attention", items: [item({ booking: "cancelled", flagged: true })] }))).toBe("Not booked, card not charged");
    expect(read(released({ cancelRequested: true })).label.next).toContain("just before the cancel");
  });

  it("refunding, then refunded", () => {
    const back = { items: [item({ booking: "rejected" })] };
    expect(text(paid({ ...back, saga: "refund_pending", refundStarted: true }))).toBe("Not booked, refund started");
    expect(text(paid({ ...back, saga: "captured" }))).toBe("Not booked, refund starting");
    expect(text(paid({ ...back, saga: "refunded", status: "refunded", refundStarted: true }))).toBe("Not booked, refunded");
  });

  it("cancelled while it waited for an external supplier: never booked, although `confirmedAt` is set", () => {
    // The saga is `fulfilled` only after a confirmed booking, so the label does not need `confirmedAt`.
    const waited = { items: [item({ booking: "cancelled", confirmedAt: at(-3) })], refundStarted: true };
    expect(text(paid({ ...waited, saga: "confirm_pending" }))).toBe("Not booked, refund started");
    expect(text(paid({ ...waited, saga: "refund_pending" }))).toBe("Not booked, refund started");
    expect(text(paid({ ...waited, saga: "refunded", status: "refunded" }))).toBe("Not booked, refunded");
  });

  it("cancelled after it was booked", () => {
    const f = (over: Partial<DeskOrderFacts>) => text(paid({ saga: "fulfilled", items: [item({ booking: "cancelled" })], ...over }));
    expect(f({})).toBe("Cancelled, no refund yet");
    expect(f({ refundStarted: true })).toBe("Cancelled, refund started");
    expect(f({ refundStarted: true, status: "refunded" })).toBe("Cancelled, refunded");
    // The order keeps the status it was sold with; the refund itself says that it arrived.
    expect(f({ refundStarted: true, refundDone: true })).toBe("Cancelled, refunded");
    expect(f({ items: [item({ booking: "cancelling" })] })).toBe("Cancelling with TravelDesk");
    // TravelDesk returned nothing: over, and nobody has to act. A refund made by hand since then wins.
    const over = paid({ saga: "fulfilled", status: "confirmed", items: [item({ booking: "cancelled" })], noRefund: true });
    expect(read(over).label).toEqual({ text: "Cancelled, no refund", tone: "neutral", next: "TravelDesk returned nothing. Done", rank: 9 });
    expect(isWaiting(read(over).stage, over.order)).toBe(false);
    expect(f({ noRefund: true, refundDone: true, refundStarted: true })).toBe("Cancelled, refunded");
  });
});

describe("ticket ready", () => {
  const f = (ticket: Partial<DeskFacts["ticket"]> = {}, over: Partial<DeskOrderFacts> = {}, minutes = -1): DeskFacts => ({
    ...paid({ status: "confirmed", saga: "fulfilled", items: [ready(minutes)], ...over }),
    ticket: { ...NO_TICKET, ...ticket },
  });

  it("the next step is the same however the client paid", () => {
    for (const ticket of [{}, { openedAt: at(0) }]) {
      const byLink = read({ ...f(ticket, { viaLink: true }), link: link({ closedAt: at(-2), closeReason: "spent" }) });
      expect(byLink.ctx.byLink).toBe(true);
      expect(byLink.label).toEqual(read(f(ticket)).label);
    }
    expect(read(f()).label).toMatchObject({ text: "Ticket ready", next: "Give the ticket: print it or send it in the chat" });
    expect(read(f({ openedAt: at(0) })).label.next).toBe("Check that the client has it");
  });

  it("says opened, chat opened or emailed, never given or sent by chat", () => {
    expect(text(f({ openedAt: at(0) }))).toBe("Ticket opened");
    expect(text(f({ chatOpenedAt: at(0) }))).toBe("Ticket ready, chat opened");
    expect(text(f({ emailedAt: at(0) }))).toBe("Ticket emailed");
    // The chat was opened for the payment message, before there was a ticket.
    expect(text(f({ chatOpenedAt: at(-30) }))).toBe("Ticket ready");
  });

  it("unopened for 15 minutes: first in the list for managers", () => {
    expect(read(f({}, {}, -16), { manager: true }).label.rank).toBe(0);
    expect(read(f({}, {}, -14), { manager: true }).label.rank).toBe(1);
    const waits = read(f());
    expect(ticketWaits(waits.stage, waits.ctx)).toBe(true);
  });
});

describe("an open cancellation (doc 32)", () => {
  const waiting = (over: Partial<DeskCancelFacts> = {}): DeskCancelFacts => ({ kind: "waiting", manual: false, checking: false, late: false, percent: null, refundMinor: null, upTo: false, free: null, at: at(-1), ...over });
  const sale = (i: DeskItemFacts) => paid({ saga: "fulfilled", status: "confirmed", items: [i] });

  it("is told as one instead of the ticket, and says who acts next", () => {
    const label = (cancel: DeskCancelFacts) => read(sale({ ...ready(-20), cancel }), { manager: true }).label;
    expect(label(waiting({ manual: true, percent: 75 }))).toMatchObject({ text: "Cancellation waiting", next: "Operations asks TravelDesk to cancel it. Wait for the answer" });
    // A full one that was sent and did not show: it may be cancelled already.
    expect(label(waiting({ manual: true, checking: true, percent: 100 }))).toMatchObject({ text: "Cancellation being checked", next: "Do not use the ticket. Operations checks with TravelDesk if it is cancelled" });
    // A client who asked in time: also 100%, but nothing was sent yet.
    expect(label(waiting({ manual: true, percent: 100 }))).toMatchObject({ text: "Cancellation waiting", next: "Operations asks TravelDesk to cancel it. Wait for the answer" });
    expect(label(waiting())).toMatchObject({ text: "Cancellation waiting", next: "TravelDesk answers next. Wait" });
    expect(label(waiting({ late: true }))).toMatchObject({ tone: "warning", next: "TravelDesk has not answered. Call operations" });
  });

  it("keeps refreshing, counts in no badge as a ticket to give, and reads the same before the ticket came", () => {
    for (const i of [ready(-20), booked()]) {
      const f = sale({ ...i, cancel: waiting() });
      const { stage, ctx, label } = read(f, { manager: true });
      expect(stage).toMatchObject({ phase: "cancel_waiting", at: at(-1) });
      expect(isWaiting(stage, f.order)).toBe(true);
      expect(ticketWaits(stage, ctx)).toBe(false);
      expect(label.rank).not.toBe(0);
    }
  });

  it("covers every state of our own cancellation, and nothing after TravelDesk cancelled it", () => {
    for (const booking of ["cancelling", "cancel_unverified", "outcome_unknown"]) expect(text(sale(item({ booking, cancel: waiting() }))), booking).toBe("Cancellation waiting");
    expect(text(sale(item({ booking: "cancelled", cancel: waiting() })))).toBe("Cancelled, refund starting");
    expect(text(sale(item({ booking: "manual_review", cancel: waiting() })))).toBe("Outcome unknown");
  });

  it("cancelled at TravelDesk by hand while the request is open: the next step is what is left", () => {
    const next = (cancel: Partial<DeskCancelFacts>) => {
      const { stage, label } = read(sale(item({ booking: "cancelled", cancel: waiting({ manual: true, ...cancel }) })));
      expect(stage.phase).toBe("attention");
      expect(label).toMatchObject({ text: "Cancelled, no refund yet", tone: "warning", rank: 1 });
      return label.next;
    };
    expect(next({ percent: 75, refundMinor: 25_200, upTo: true })).toBe("Ask operations to record what TravelDesk returns");
    expect(next({ percent: 40, refundMinor: 13_440 })).toBe("The refund starts by itself. Wait");
    expect(next({ percent: 0, refundMinor: 0 })).toBe("No refund is due. The request closes by itself");
    // The most it can be cannot be read, so there is nothing to record against.
    expect(next({ percent: null, upTo: true })).toBe("Ask operations about the refund");
  });

  it("cancelled through the API: the refund opens by itself, and operations are named only when it does not", () => {
    const cancelled = (cancel: DeskCancelFacts | null, over: Partial<DeskOrderFacts> = {}) => paid({ saga: "fulfilled", status: "confirmed", items: [item({ booking: "cancelled", cancel })], ...over });
    const f = cancelled(waiting());
    const { stage, label } = read(f);
    expect(stage).toMatchObject({ phase: "not_booked_refunding", twist: "refund_starting" });
    expect(label).toEqual({ text: "Cancelled, refund starting", tone: "info", next: "The refund starts by itself. Wait", rank: 3 });
    expect(isWaiting(stage, f.order)).toBe(true);
    expect(text(cancelled(waiting(), { refundStarted: true }))).toBe("Cancelled, refund started");
    // Flagged for our team, or no open request that starts one (also after `refund_failed`).
    for (const cancel of [waiting({ late: true }), null]) expect(read(cancelled(cancel)).label).toMatchObject({ text: "Cancelled, no refund yet", next: "Ask operations about the refund" });
  });

  it("TravelDesk refused it: the booking and its ticket stand, and the label says why", () => {
    for (const cancel of [null, waiting()]) {
      for (const [i, phase, next] of [
        [ready(-20), "ticket_ready", "Tell the client they can still use the ticket. Print it or send it in the chat"],
        [booked(), "confirmed", "Tell the client. The ticket is not here yet"],
      ] as const) {
        const f = sale({ ...i, booking: "cancel_refused", cancel });
        expect(stageOf(f, NOW)).toMatchObject({ phase, twist: "cancel_refused" });
        expect(read(f, { manager: true }).label).toEqual({ text: "Cancellation refused, booking stands", tone: "warning", next, rank: 1 });
        expect(saleLabel(f.order!, NO_TICKET, NOW).text).toBe("Cancellation refused, booking stands");
      }
    }
    // Then the client asked our team: that is the open question now, and the ticket stays.
    const asked = read(sale({ ...ready(), booking: "cancel_refused", cancel: waiting({ kind: "asked" }) }));
    expect(asked.stage).toMatchObject({ phase: "ticket_ready", twist: "client_asked" });
  });

  it("a hold TravelDesk would not take back was never booked: no ticket, although a time of confirmation is stored", () => {
    const { stage, ctx, label } = read(sale(item({ booking: "cancel_refused", confirmedAt: at(-60) })));
    expect(stage).toMatchObject({ phase: "attention", twist: null });
    expect(label.text).toBe("Outcome unknown");
    expect(ticketWaits(stage, ctx)).toBe(false);
  });

  it("a refusal proves nothing without the full charge, or beside an unclear item", () => {
    const refused = ready();
    refused.booking = "cancel_refused";
    expect(text(paid({ saga: "fulfilled", captured: false, items: [refused] }))).toBe("Outcome unknown");
    expect(text(paid({ saga: "fulfilled", items: [refused, item({ booking: "cancel_unverified" })] }))).toBe("Outcome unknown");
  });

  it("once our team notes the refusal of a manual one, the booking reads as before", () => {
    expect(text(sale(ready()))).toBe("Ticket ready");
    expect(text(sale(booked()))).toBe("Booked, ticket pending");
  });

  it("a client's request to our team: the booking and its ticket stand, and the screen keeps refreshing", () => {
    for (const [i, phase] of [[ready(-20), "ticket_ready"], [booked(), "confirmed"]] as const) {
      const f = sale({ ...i, cancel: waiting({ kind: "asked" }) });
      const { stage, label } = read(f);
      expect(stage.phase).toBe(phase);
      expect(label).toMatchObject({ text: "Client asked to cancel", next: "Operations answers the client. The booking stands until then" });
      expect(isWaiting(stage, f.order)).toBe(true);
    }
  });

  it("a client who asked in the free time: when it ends in Dubai time, then that it has ended", () => {
    const next = (free: DeskCancelFacts["free"], over: Partial<DeskItemFacts> = {}) =>
      [ready(-20), booked()].map((i) => {
        const { stage, label } = read(sale({ ...i, cancel: waiting({ kind: "asked", free }), ...over }));
        expect(stage.twist).toBe("client_asked");
        expect(label).toMatchObject({ text: "Client asked to cancel", tone: "warning", rank: 1 });
        return label.next;
      });
    const both = (text: string) => [text, text];
    const open = both("Free cancellation ends Thu 24 Dec, 14:01. Ask operations to cancel it before then. The booking stands until it is cancelled");
    const ended = both("Free cancellation has ended, but the client asked in time. Call operations now. The booking stands until they cancel it");
    const plain = both("Operations answers the client. The booking stands until then");
    expect(next({ until: at(1), start: at(600) })).toEqual(open);
    expect(next({ until: at(0), start: at(600) })).toEqual(ended);
    expect(next({ until: at(-300), start: at(1) })).toEqual(ended);
    // Too late to act: the activity started, or TravelDesk already refused.
    expect(next({ until: at(-300), start: at(0) })).toEqual(plain);
    expect(next({ until: at(1), start: at(600) }, { booking: "cancel_refused" })).toEqual(plain);
    expect(next(null)).toEqual(plain);
  });

  it("the free time is named only while the client's request waits", () => {
    const free = { until: at(1), start: at(600) };
    expect(read(sale({ ...ready(-20), cancel: waiting({ free }) })).label.next).toBe("TravelDesk answers next. Wait");
    expect(read(sale(ready(-20))).label.next).not.toContain("Free cancellation");
  });
});

describe("a sale on its own", () => {
  it("reads its own state whatever its file did later", () => {
    expect(saleLabel(order({ saga: "released", items: [item({ booking: "rejected" })] }), NO_TICKET, NOW).text).toBe("Not booked, card not charged");
    expect(saleLabel(order({ saga: "attention", status: "cancelled" }), NO_TICKET, NOW).text).toBe("Closed, not booked");
    expect(saleLabel(order({ saga: "failed", status: "payment_failed" }), NO_TICKET, NOW).text).toBe("Closed, not booked");
  });
  it("names how the ticket was given", () => {
    expect([NO_TICKET, { ...NO_TICKET, openedAt: at(0) }, { ...NO_TICKET, chatOpenedAt: at(0) }, { ...NO_TICKET, emailedAt: at(0) }].map(ticketGiven)).toEqual(["Not yet", "Opened by staff", "WhatsApp chat", "Email"]);
  });
});

describe("words and pace", () => {
  it("the link message in the approved wording", () => {
    expect(
      linkMessage({ clientName: "Yusuf Example", activity: "Evening Desert Safari", serviceDate: "2026-12-25", start: "15:00", guests: "2 adults, 1 child", totalMinor: 62_500, currency: "AED", expiresAt: at(42) }),
    ).toBe(
      "Hi Yusuf, here's the payment link for Evening Desert Safari on Fri 25 Dec at 3:00 pm, 2 adults, 1 child. The total is AED 625. You can pay until Thu 2:42 pm Dubai time. Seats aren't held until you pay.",
    );
  });

  it("history: plain words, the selling price only, and unknown actions still readable", () => {
    expect(historyText("desk.price_checked", { quotes: [{ currency: "AED", totalMinor: 62_500 }] })).toBe("Checked price and seats: AED 625");
    expect(historyText("desk.sale_approved", { currency: "AED", totalMinor: 260_000, selfApproved: true })).toBe("Approved their own sale: AED 2,600");
    expect(historyText("desk.moved_to_manual", { reason: "x", netAedMinor: 1 })).toBe("Moved to the manual form");
    // Asked for and done are two rows, and a started refund never reads as money returned.
    expect(historyText("desk.payment_cancel_requested", { orderId: "o1" })).toBe("Asked to cancel the payment");
    expect(historyText("desk.payment_cancelled", { orderId: "o1" })).toBe("Payment cancelled");
    expect(historyText("desk.cancel_requested", { orderId: "o1" })).toBe("Cancellation requested");
    expect(historyText("desk.cancel_requested", null)).toBe("Cancellation requested");
    expect(historyText("desk.cancel_requested", { orderId: "o1", via: "staff" })).toBe("Cancellation requested");
    for (const via of ["customer", "guest"]) expect(historyText("desk.cancel_requested", { orderId: "o1", via })).toBe("Client asked to cancel online");
    expect(historyText("desk.cancel_exception_requested", { orderId: "o1" })).toBe("Asked our team to cancel");
    expect(historyText("desk.refund_opened", { orderId: "o1" })).toBe("Refund started");
    expect(historyText("desk.cancel_handed_to_staff", { orderId: "o1" })).toBe("TravelDesk did not cancel it online. Our team asks them to cancel it by hand");
    expect(historyText("desk.cancelled_after_end", { orderId: "o1" })).toBe("TravelDesk cancelled it after the request was ended. Our team has to record what TravelDesk returns");
    // The percent is on the booking page only.
    expect(historyText("desk.supplier_return_recorded", { returnedPercent: "40" })).toBe("Recorded what TravelDesk returns");
    expect(historyText("desk.cancel_closed_no_refund", { orderId: "o1" })).toBe("TravelDesk returned nothing, so there is no refund");
    expect(historyText("desk.something_new", null)).toBe("Something new");
  });

  it("polls every 5, 15 and 30 seconds, and stops when nothing can change", () => {
    expect([0, 2, 9, 10].map((m) => pollAfterMs(NOW - m * MIN, NOW))).toEqual([5_000, 15_000, 15_000, 30_000]);
    expect(isWaiting(stageOf(file({ check: check() }), NOW), null)).toBe(false);
    expect(isWaiting(stageOf(file({ link: link() }), NOW), null)).toBe(true);
  });
});
