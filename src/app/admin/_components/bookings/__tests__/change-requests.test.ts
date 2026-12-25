import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChangeQueueRow, ChangeRequestView, ChangeSlot } from "@/server/staffdesk/after-sale-contracts";
import { ChangeRequestBlock } from "../../desk/booking/change-request";
import { AnswerForm, ChangePanel } from "../change-panel";
import { ChangeQueue } from "../change-queue";
import { failText } from "../change-text";

/** The change request screens (doc 34 section 3.3). Static renders, synthetic data. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) => createElement("a", { href, ...rest }, children as never) };
});
vi.mock("@/app/admin/_actions/change-requests", () => ({ openChangeRequest: vi.fn(), closeChangeRequest: vi.fn() }));

const html = (el: ReactElement) => renderToStaticMarkup(el).replaceAll("<!-- -->", "");
const words = (el: ReactElement) => html(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&quot;", '"');

const NOW = Date.parse("2026-12-25T10:00:00.000Z");
const request = (over: Partial<ChangeRequestView> = {}): ChangeRequestView => ({
  id: "r1",
  orderItemId: "i1",
  kind: "date",
  details: "Wants to go one day later",
  wantedDate: "2026-12-28",
  askedBy: "Test Agent",
  mine: false,
  askedAt: "2026-12-25T06:00:00.000Z",
  answerBy: "2026-12-25T11:00:00.000Z",
  closed: null,
  ...over,
});
const closed = (over: Partial<NonNullable<ChangeRequestView["closed"]>> = {}) =>
  request({ id: "r0", closed: { outcome: "refused", by: "Test Manager", mine: false, at: "2026-12-24T11:00:00.000Z", reason: "No seats on that day", newReference: null, ...over } });
const slot = (over: Partial<ChangeSlot> = {}): ChangeSlot => ({ orderItemId: "i1", what: "Test Tour, Sun 27 Dec", open: null, last: null, canAsk: false, canAnswer: false, cancelledSince: false, answerHref: null, ...over });

describe("on the booked file", () => {
  const block = (over: Partial<ChangeSlot>) => h(ChangeRequestBlock, { slot: slot(over) });

  it("offers the request and promises nothing", () => {
    const out = words(block({ canAsk: true }));
    expect(out).toContain("Promise nothing until a manager answers.");
    expect(out).toContain("Client asks for a change");
  });

  it("draws nothing when there is nothing to say or do", () => expect(html(block({}))).toBe(""));

  it("an open request: who, until when, and no second request", () => {
    const out = words(block({ open: request() }));
    expect(out).toMatch(/Change asked.*Recorded by Test Agent at .*10:00\. A manager answers by .*15:00\./);
    expect(out).not.toMatch(/Client asks for a change|Close request/);
    expect(words(block({ open: request({ mine: true }) }))).toContain("Recorded by you");
  });

  it("shows the reason to tell the client, and the new booking", () => {
    expect(words(block({ last: closed(), canAsk: true }))).toMatch(/Change request closed: .*Tell the client: "No seats on that day".*Closed by Test Manager.*Client asks for a change/);
    expect(words(block({ last: closed({ outcome: "rebooked", reason: null, newReference: "OUT-TEST-2" }) }))).toContain("New booking: OUT-TEST-2");
  });

  it("a manager answers on the booking page, or here when that page is closed to them", () => {
    const there = block({ open: request(), canAnswer: true, answerHref: "/admin/bookings/OUT-TEST-1#change-i1" });
    expect(html(there)).toContain('href="/admin/bookings/OUT-TEST-1#change-i1"');
    expect(words(there)).not.toContain("Close request");
    const here = words(block({ open: request(), canAnswer: true }));
    expect(here).toContain("Wants to go one day later");
    expect(here).toContain("Close request");
    expect(here).not.toContain("the buttons on this page");
  });
});

describe("on the booking page", () => {
  const panel = (over: Partial<ChangeSlot>, now = NOW) => h(ChangePanel, { slot: slot(over), serverNow: now });

  it("is nothing without an open request", () => expect(html(panel({ last: closed() }))).toBe(""));

  it("shows the request and the form, and says what closing does not do", () => {
    const out = words(panel({ open: request(), canAnswer: true }));
    expect(out).toMatch(/Change request Test Tour, Sun 27 Dec/);
    expect(out).toContain("It does not cancel, rebook or refund anything. Do that first with the buttons on this page.");
    expect(out).not.toContain("Late");
  });

  it("marks a late one, and a booking cancelled since", () => {
    const out = words(panel({ open: request(), canAnswer: true, cancelledSince: true }, Date.parse("2026-12-25T11:00:01.000Z")));
    expect(out).toContain("Late");
    expect(out).toContain("This booking was cancelled since");
  });

  it("gives no form to a person who may not close it", () => {
    const out = words(panel({ open: request() }));
    expect(out).toContain("A manager or operations closes this.");
    expect(out).not.toContain("Close request");
  });

  it("does not offer a change at the operator", () => {
    const out = html(h(AnswerForm, { request: request(), onClosed: () => {} }));
    expect(out.match(/role="radio"/g)).toHaveLength(3);
    expect(out).not.toContain('value="changed"');
  });
});

describe("the queue", () => {
  const row = (over: Partial<ChangeQueueRow> = {}): ChangeQueueRow => ({ request: request(), reference: "OUT-TEST-1", href: "/admin/bookings/OUT-TEST-1", clientName: "Test Client", phoneMasked: "+971 •• ••• 0001", title: "Test Tour", travelDate: "2026-12-27", cancelledSince: false, ...over });
  const queue = (rows: ChangeQueueRow[], total = rows.length) => h(ChangeQueue, { list: { rows, total, page: 1, pageSize: 25 }, serverNow: NOW, hrefFor: (p: number) => `/admin/bookings?queue=changes&page=${p}` });

  it("says when nothing waits", () => expect(words(queue([]))).toContain("No change requests waiting."));

  it("shows each request once in the table and once as a card", () => {
    const out = html(queue([row()]));
    expect(out.match(/<tr/g)).toHaveLength(2);
    expect(out.match(/<li/g)).toHaveLength(1);
    expect(out.match(/href="\/admin\/bookings\/OUT-TEST-1"/g)).toHaveLength(2);
    expect(out).not.toContain("page=2");
    expect(html(queue([row()], 26))).toContain("page=2");
  });

  it("marks a late request, and links nothing it cannot open", () => {
    const out = html(queue([row({ href: null, request: request({ answerBy: "2026-12-25T09:59:00.000Z" }) })]));
    expect(out.match(/>Late</g)).toHaveLength(2);
    expect(out).not.toContain("<a ");
  });
});

it("says why a save failed when that helps", () => {
  const refusal = (code: string, fields?: Record<string, string>) => ({ ok: false as const, code, message: "Someone closed it", fields });
  expect(failText(refusal("unreachable"), "The request was not closed.")).toBe("The request was not closed. Try again.");
  expect(failText(refusal("error"), "The request was not closed.")).toBe("The request was not closed. Try again.");
  expect(failText(refusal("CONFLICT"), "The request was not closed.")).toBe("The request was not closed. Someone closed it.");
  expect(failText(refusal("VALIDATION_FAILED", { reason: "Write the reason." }), "The request was not closed.")).toBe("The request was not closed. Write the reason.");
});
