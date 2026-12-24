import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeskLead, DeskListRow } from "@/server/staffdesk/contracts";

/**
 * The one entry screen of the Desk (plan 2.14 with the owner's ruling of 23 Dec
 * 2026: one Desk, one form, one list). Static render; the server actions are
 * replaced and never called.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/desk" }));
vi.mock("@/app/admin/_actions/desk", () => ({ createBooking: vi.fn(), openLead: vi.fn(), leadForPhone: vi.fn(), searchLeads: vi.fn(), deskList: vi.fn() }));

const { DeskHome } = await import("../desk-home");
const { changeText, somethingWaits } = await import("../booking-list");
const { clientErrors, LeadOffer, serverErrors } = await import("../new-booking");
const { phoneProblem } = await import("../client-phone");
const { searchStatus } = await import("../lead-search");
const { reach, refusalText } = await import("../reach");

const ME = "00000000-0000-7000-8000-000000000001";
const OTHER = "00000000-0000-7000-8000-000000000002";

const label = (text: string, tone: DeskListRow["label"]["tone"], rank: number) => ({ text, tone, next: "Next step", rank });
const row = (over: Partial<DeskListRow> = {}): DeskListRow => ({
  id: "00000000-0000-7000-8000-0000000000a1",
  clientName: "Test Client",
  ownerId: ME,
  ownerName: "Test Agent",
  handedOverBy: null,
  activity: "Test activity",
  when: "Fri 25 Dec, 15:00",
  label: label("Not checked", "neutral", 6),
  waiting: false,
  createdAt: "2026-12-23T08:00:00.000Z",
  ...over,
});

type Props = Parameters<typeof DeskHome>[0];
const render = (over: Partial<Props> = {}) => renderToStaticMarkup(h(DeskHome, { list: { ok: true, data: [] }, loadedAt: 0, me: ME, manager: false, sellStop: null, ...over }));

describe("Desk home", () => {
  it("is one page with one form and one list, and asks nothing about where the client came from", () => {
    const html = render();
    expect(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe("Desk");
    expect(html).toContain("Book an activity for a client.");
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html.match(/type="submit"/g)).toHaveLength(1);
    expect(html).not.toMatch(/role="tab|walk-?in|whatsapp/i);
  });

  it("labels name, phone and an optional email, in that order, with the lead search beside the form", () => {
    const html = render();
    const at = ["client-name", "client-phone", "client-email"].map((id) => {
      expect(html, id).toMatch(new RegExp(`<label[^>]*for="${id}"`));
      return html.search(new RegExp(`<input[^>]*id="${id}"`));
    });
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toMatch(/>Email<span[^>]*> \(optional\)<\/span>/);
    expect(html.match(/\(optional\)/g)).toHaveLength(1);
    expect(html).toMatch(/<input[^>]*aria-label="Find existing lead"/);
    expect(html).toMatch(/<input[^>]*id="client-email"[^>]*aria-describedby="client-email-use"|<input[^>]*aria-describedby="client-email-use"[^>]*id="client-email"/);
    expect(html).toMatch(/id="client-email-use"[^>]*>Needed to email the ticket</);
  });

  it("one line about the client's details under the button, with nothing to tick", () => {
    const html = render();
    expect(html.indexOf('id="client-privacy"')).toBeGreaterThan(html.indexOf("Start booking"));
    expect(html).toContain("By starting, you confirm the client has been told how we use their details.");
    expect(html).not.toContain('type="checkbox"');
  });

  it("tells someone who may not take payments before they start, and leaves the form usable", () => {
    expect(render()).not.toContain("take payments yet");
    const html = render({ sellStop: "not_pilot_user" });
    expect(html.match(/You are not on the list of people who may take payments yet\./g)).toHaveLength(1);
    expect(html.indexOf("take payments yet")).toBeLessThan(html.indexOf("<form"));
    expect(html).toContain("Start booking");
    expect(render({ sellStop: "limits_missing" })).toContain("The Desk limits are not set. Tell an admin.");
  });

  it("an agent sees their own list and no link to the sales; a manager sees every open booking and one link", () => {
    const agent = render();
    expect(agent).toContain("My bookings");
    expect(agent).not.toContain("/admin/desk/sales");
    const manager = render({ manager: true });
    expect(manager).toContain("All open bookings");
    expect(manager.match(/href="\/admin\/desk\/sales"/g)).toHaveLength(1);
  });

  it("keeps the order of the service, what needs a person first, and links each client to the booking", () => {
    const rows = [
      row({ id: "b", clientName: "First", label: label("Ticket ready", "success", 1) }),
      row({ id: "a", clientName: "Later", label: label("Awaiting payment", "info", 4) }),
    ];
    const html = render({ list: { ok: true, data: rows } });
    expect(html.indexOf('href="/admin/desk/b"')).toBeGreaterThan(0);
    expect(html.indexOf('href="/admin/desk/b"')).toBeLessThan(html.indexOf('href="/admin/desk/a"'));
    expect(html).toContain("Ticket ready");
  });

  it("says who has a booking only when it is not simply mine", () => {
    expect(render({ list: { ok: true, data: [row()] } })).not.toMatch(/With |Handed over/);
    expect(render({ list: { ok: true, data: [row({ handedOverBy: "Colleague One" })] } })).toContain("Handed over by Colleague One");
    expect(render({ manager: true, list: { ok: true, data: [row({ ownerId: OTHER, ownerName: "Colleague Two" })] } })).toContain("With Colleague Two");
  });

  it("has an empty state, and a failed list leaves the form usable with a way to try again", () => {
    expect(render()).toContain("No bookings yet. Start one above.");
    const html = render({ list: { ok: false, code: "error", message: "Something went wrong at our end", recovery: "Try again in a moment." } });
    expect(html).toContain("Something went wrong at our end. Try again in a moment.");
    expect(html).toMatch(/<\/svg> Try again/);
    expect(html).toMatch(/<input[^>]*id="client-name"/);
    expect(html).not.toContain("<table");
  });

  it("keeps the live regions mounted and empty until there is something to say", () => {
    const html = render();
    expect(html).toMatch(/<p role="status" class="sr-only"><\/p>/);
    expect(html).toMatch(/<div role="status"><\/div>/);
  });
});

describe("the list between refreshes", () => {
  it("refreshes on a timer only while a booking waits", () => {
    expect(somethingWaits([])).toBe(false);
    expect(somethingWaits([row(), row({ label: label("Ticket ready", "success", 1) })])).toBe(false);
    expect(somethingWaits([row(), row({ label: label("Awaiting payment", "info", 4), waiting: true })])).toBe(true);
  });

  it("announces a changed state once, and says nothing when nothing changed", () => {
    const before = [row({ id: "a" }), row({ id: "b" })];
    expect(changeText(before, before)).toBe("");
    const one = [row({ id: "a", clientName: "Client A", label: label("Ticket ready", "success", 1) }), before[1]];
    expect(changeText(before, one)).toBe("Client A: Ticket ready.");
    expect(changeText([], before)).toBe("2 bookings changed.");
  });
});

describe("the client's details", () => {
  const ok = { name: "Test Client", phone: "+971500000177", email: "" };

  it("accepts a name and a full phone, with or without an email", () => {
    expect(clientErrors(ok)).toEqual({});
    expect(clientErrors({ ...ok, email: "client@example.test" })).toEqual({});
  });

  it("names what is missing or wrong in plain words", () => {
    expect(clientErrors({ name: " ", phone: "", email: "nope" })).toEqual({
      name: "Type the client's name.",
      phone: "Type the client's phone number.",
      email: "Check the address, or leave it empty.",
    });
    expect(clientErrors({ ...ok, name: "أحمد" }).name).toBe("Write the name in English letters, as on the passport.");
    expect(phoneProblem("+971")).toBe("Type the client's phone number.");
    expect(phoneProblem("+97150000")).toMatch(/UAE mobile numbers have 9 digits/);
  });

  it("puts the server's field errors under this form's fields", () => {
    expect(serverErrors({ phoneE164: "Enter the full number", other: "x" })).toEqual({ phone: "Enter the full number" });
    expect(serverErrors(undefined)).toEqual({});
  });
});

describe("existing leads", () => {
  const lead: DeskLead = { id: "l", reference: "INQ-000001", name: "Test Lead", phoneMasked: "+971 •• ••• 0177", note: "Asked about a test activity", deskFile: false };
  const offer = (over: Partial<DeskLead> = {}) => renderToStaticMarkup(h(LeadOffer, { lead: { ...lead, ...over }, opening: false, starting: false, onOpen: () => {} }));

  it("offers the open lead of a typed phone as a plain button that cannot submit the form", () => {
    const html = offer();
    expect(html).toContain("This phone has an open lead");
    expect(html).toContain("Test Lead");
    expect(html).toMatch(/<button type="button"[^>]*>.*Use it/);
    expect(offer({ deskFile: true })).toContain("Open it");
    expect(offer({ deskFile: true, sold: false })).toContain("Open it");
  });

  it("a finished sale: another booking from the typed details first, the old one as a plain link", () => {
    const html = offer({ deskFile: true, sold: true });
    expect(html).toContain("This phone already has a finished booking");
    expect(html).toMatch(/<button[^>]*form="new-booking"[^>]*>.*Start another booking for this client/);
    expect(html).toMatch(/<a[^>]*href="\/admin\/desk\/l"[^>]*>Open the old one/);
    expect(html).not.toContain("Open it");
    expect(render()).toContain('<form id="new-booking"');
  });

  it("says what the search is doing", () => {
    expect(searchStatus("rao", true, 0, null)).toBe("Searching");
    expect(searchStatus("rao", false, 2, null)).toBe("2 found");
    expect(searchStatus("rao", false, 0, null)).toBe('No lead matches "rao". Start a new booking instead.');
    expect(searchStatus("rao", false, 0, "Could not reach the Desk.")).toBe("Could not reach the Desk.");
  });
});

describe("reach", () => {
  it("turns a request that never arrived into an answer with a next step", async () => {
    const r = await reach<number>(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(refusalText(r)).toBe("Could not reach the Desk. Check the connection and try again.");
    expect(await reach(async () => ({ ok: true as const, data: 3 }))).toEqual({ ok: true, data: 3 });
  });
});
