import { describe, expect, it } from "vitest";
import { waLink } from "@/app/admin/_components/inquiry/format";
import { AFTER_TICKET_LINE_DEFAULT } from "@/lib/ticket-lines";
import { renderPaymentReceived, type PaymentReceivedContext } from "@/server/notifications/templates";
import { DESK_ALERT_AFTER_MS, DESK_INCIDENT_TITLES } from "@/server/services/ops-alert.kinds";
import { ticketChatText } from "../desk-delivery.service";

/** Words of the Desk's ticket chat, payment email and alerts (doc 31 §2.8, §2.13, §2.20; doc 34 §3.6). No database, synthetic values. */

const safari = { title: "Specimen Desert Safari", serviceDate: new Date("2026-12-25T00:00:00Z"), timeslot: "4711@15:00", validUntil: null };
const text = (items: Parameters<typeof ticketChatText>[0]["items"], leadName = "Sara Specimen", sellingLine = "") => ticketChatText({ leadName, reference: "OUT-000000", items, sellingLine });
const CHANGE = "\n\nNeed to change anything? Message us here.";

describe("ticket chat text", () => {
  it("a timed activity: first name, activity, date, time and reference", () => {
    expect(text([safari])).toBe(`Hi Sara, here's your ticket for Specimen Desert Safari on Fri 25 Dec at 3:00 pm. Show the PDF when you arrive. Booking reference OUT-000000.${CHANGE}`);
  });

  it("midnight and noon read as a clock does", () => {
    expect(text([{ ...safari, timeslot: "4711@00:15" }])).toContain("at 12:15 am.");
    expect(text([{ ...safari, timeslot: "4711@12:00" }])).toContain("at 12:00 pm.");
  });

  it("an open-dated ticket gives its last day in place of the time", () => {
    expect(text([{ ...safari, timeslot: null, validUntil: "2027-01-30" }])).toBe(
      `Hi Sara, here's your ticket for Specimen Desert Safari on Fri 25 Dec. It's valid until 30 Jan 2027. Show the PDF when you arrive. Booking reference OUT-000000.${CHANGE}`,
    );
  });

  it("several activities in one message", () => {
    const t = text([safari, { title: "Specimen Tower", serviceDate: new Date("2026-12-26T00:00:00Z"), timeslot: null, validUntil: "2027-01-30" }]);
    expect(t).toContain("here are your tickets for Specimen Desert Safari on Fri 25 Dec at 3:00 pm and Specimen Tower on Sat 26 Dec. Specimen Tower is valid until 30 Jan 2027.");
  });

  it("ends with who to ask for a change, then the selling line; an empty one adds nothing", () => {
    expect(text([safari], undefined, AFTER_TICKET_LINE_DEFAULT).endsWith(`Booking reference OUT-000000.${CHANGE} Planning more in Dubai? Tell us and we'll sort it.`)).toBe(true);
    expect(text([safari]).endsWith(CHANGE)).toBe(true);
  });

  it("holds no link, price or em dash, and nothing it cannot say plainly", () => {
    const t = text([{ ...safari, timeslot: "Evening / AED 100 https://supplier.example/x" }], undefined, AFTER_TICKET_LINE_DEFAULT);
    expect(t).not.toMatch(/https?:|wa\.me|AED|INR|₹|—|supplier/);
    expect(text([safari], "  ")).toMatch(/^Hi, here's/);
  });

  it("travels in the chat address whole", () => {
    const t = text([safari], undefined, AFTER_TICKET_LINE_DEFAULT);
    const url = new URL(waLink(["+971", "4", "0001234"].join(""), t));
    expect(url.origin + url.pathname).toBe("https://wa.me/97140001234");
    expect(url.searchParams.get("text")).toBe(t);
  });
});

describe("payment email of a Desk order that is not booked yet", () => {
  const ctx: PaymentReceivedContext = { firstName: "Sara", orderReference: "OUT-000000", amountLabel: "AED 420.00", paidOnLabel: "24 Dec 2026", methodLabel: "card", items: [{ title: "Specimen Desert Safari", dateLabel: "25 Dec 2026" }] };

  it("says the booking is being made, and still that it is not the ticket", () => {
    const r = renderPaymentReceived({ ...ctx, notBookedYet: true });
    for (const part of [r.text, r.html!]) {
      expect(part).toMatch(/booking it with the operator now/);
      expect(part).toContain("This email is not your entry ticket.");
      expect(part).toContain("Please do not pay again.");
    }
  });

  it("every other order keeps its wording", () => {
    const r = renderPaymentReceived(ctx);
    expect(r.text).toContain("Your voucher or tickets come in a separate email once the operator confirms.");
    expect(r).toEqual(renderPaymentReceived({ ...ctx, notBookedYet: false }));
  });
});

describe("Desk alert kinds", () => {
  it("titles name no client group and no figure, and each timed kind has its limit", () => {
    for (const title of Object.values(DESK_INCIDENT_TITLES)) expect(title).not.toMatch(/walk-?in|whatsapp|AED|INR|\bcost\b|margin|—/i);
    expect(DESK_ALERT_AFTER_MS.desk_payment_unsettled).toBe(3_600_000);
    expect(DESK_ALERT_AFTER_MS.desk_ticket_unopened).toBe(900_000);
    expect(Object.keys(DESK_INCIDENT_TITLES)).toEqual(expect.arrayContaining(Object.keys(DESK_ALERT_AFTER_MS)));
  });
});
