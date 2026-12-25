import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeskSaleRow } from "@/server/staffdesk/contracts";

/** Sales to review: one table, one filter, one button. Cost and margin only when the service sent them. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/desk/sales" }));
vi.mock("@/app/admin/_actions/desk", () => ({ markReviewed: vi.fn() }));

const { SalesReview, soldText } = await import("../sales-review");

const sale = (over: Partial<DeskSaleRow> = {}): DeskSaleRow => ({
  orderId: "00000000-0000-7000-8000-0000000000b1",
  fileId: "00000000-0000-7000-8000-0000000000a1",
  reference: "OUT-000001",
  paidAt: "2026-12-23T10:00:00.000Z",
  soldBy: "Test Agent",
  approvedBy: null,
  kind: "direct",
  clientName: "Test Client",
  activity: "Test activity",
  totalMinor: 123_450,
  currency: "AED",
  state: { text: "Booking confirmed", tone: "success", next: "Done", rank: 9 },
  ticketGiven: "Email",
  split: false,
  cost: null,
  reviewed: null,
  ...over,
});
const render = (rows: DeskSaleRow[], reviewed = false) => renderToStaticMarkup(h(SalesReview, { sales: { ok: true, data: rows }, tab: reviewed ? "reviewed" : "open", filters: null }));

describe("SalesReview", () => {
  it("shows the sale in Dubai time with a named review button and a link to the booking", () => {
    const html = render([sale()]);
    expect(html).toContain("Wed 23 Dec, 14:00");
    expect(html).toContain("1,234.50");
    expect(html).toContain('href="/admin/desk/00000000-0000-7000-8000-0000000000a1"');
    expect(html).toMatch(/Mark reviewed<span class="sr-only">: Test Client, OUT-000001<\/span>/);
    // The note is asked for only when somebody wants to write one.
    expect(html).toMatch(/Add a note<span class="sr-only">: Test Client, OUT-000001<\/span>/);
    expect(html).not.toContain("<textarea");
  });

  it("has no margin column without a cost, and shows it with one", () => {
    expect(render([sale()])).not.toMatch(/Margin|Cost/);
    const html = render([sale({ cost: { netAedMinor: 90_000, marginBps: 1820, floorBps: 1500 } })]);
    expect(html).toContain("Margin");
    expect(html).toContain("18.2%");
    expect(html).toContain("900.00");
  });

  it("marks split sales and says who approved", () => {
    expect(render([sale()])).not.toContain("approval limit");
    expect(render([sale({ split: true })])).toContain("Sales to this phone that day reach the approval limit");
    expect(soldText(sale())).toBe("Sold by Test Agent");
    expect(soldText(sale({ kind: "approved", approvedBy: "Test Manager" }))).toBe("Sold by Test Agent, approved by Test Manager");
    expect(soldText(sale({ kind: "self_approved", approvedBy: "Test Agent" }))).toBe("Sold by Test Agent, approved their own sale");
  });

  it("the filter marks the list on screen, and a reviewed sale has no button", () => {
    const html = render([sale({ reviewed: { by: "Test Manager", at: "2026-12-23T11:00:00.000Z", note: "Checked with the client" } })], true);
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*>Reviewed<\/a>/);
    expect(html).toContain("Test Manager, Wed 23 Dec, 15:00");
    expect(html).toContain("Checked with the client");
    expect(html).not.toMatch(/Mark reviewed|Add a note/);
  });

  it("has an empty state for each list and an error state with a retry", () => {
    expect(render([])).toContain("Nothing to review.");
    expect(render([], true)).toContain("No reviewed sales yet.");
    const html = renderToStaticMarkup(h(SalesReview, { sales: { ok: false, code: "error", message: "Something went wrong" }, tab: "open", filters: "the filters" }));
    expect(html).toContain("The sales did not load");
    expect(html).toContain("Something went wrong.");
    expect(html).toContain("Try again");
    expect(html).toContain("the filters");
  });

  it("the third tab shows its own content and no list of sales", () => {
    const html = renderToStaticMarkup(h(SalesReview, { sales: null, tab: "agents", filters: null, children: "the agents" }));
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*>By agent<\/a>/);
    expect(html).toContain("the agents");
    expect(html).not.toMatch(/<table|Nothing to review/);
  });
});
