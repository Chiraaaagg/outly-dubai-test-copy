import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Desk pages: the permission each one asks for, the switched-off page, and what is read when. */

const state = vi.hoisted(() => ({ on: true, permissions: ["desk.use"] }));
const requirePage = vi.hoisted(() => vi.fn());
const deskList = vi.hoisted(() => vi.fn());
const deskSales = vi.hoisted(() => vi.fn());
const deskSellStop = vi.hoisted(() => vi.fn());
const summary = vi.hoisted(() => ({ byAgent: vi.fn(), sellers: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/desk" }));
vi.mock("@/app/admin/_lib/guard", () => ({ requirePage }));
vi.mock("@/server/lib/env", () => ({ env: () => ({ STAFF_DESK_ENABLED: state.on }) }));
vi.mock("@/app/admin/_actions/desk", () => ({ deskList, deskSales, deskSellStop, createBooking: vi.fn(), openLead: vi.fn(), leadForPhone: vi.fn(), searchLeads: vi.fn(), markReviewed: vi.fn() }));
vi.mock("@/server/staffdesk/desk-sales-summary.service", () => ({ deskSalesSummaryService: summary }));

const { default: DeskPage } = await import("../page");
const { default: DeskSalesPage } = await import("../sales/page");
const sales = async (show?: string, more: Record<string, string> = {}) => renderToStaticMarkup(await DeskSalesPage({ searchParams: Promise.resolve({ show, ...more }) }));

const SELLER = "00000000-0000-7000-8000-0000000000c1";
const plain = { range: null, soldBy: null, page: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { on: true, permissions: ["desk.use"] });
  requirePage.mockImplementation(async () => ({ actor: { type: "agent", id: "me", roles: [], permissions: new Set(state.permissions) }, sessionId: "zz-session" }));
  deskList.mockResolvedValue({ ok: true, data: [] });
  deskSales.mockResolvedValue({ ok: true, data: { rows: [], total: 0, page: 1, pageSize: 25 } });
  summary.sellers.mockResolvedValue([{ id: SELLER, name: "Test Agent" }]);
  summary.byAgent.mockResolvedValue({ rows: [], all: {} });
  deskSellStop.mockResolvedValue({ ok: true, data: null });
});

describe("/admin/desk", () => {
  it("asks for desk.use and shows the manager's link only with desk.approve", async () => {
    const agent = renderToStaticMarkup(await DeskPage());
    expect(requirePage).toHaveBeenCalledWith("desk.use");
    expect(agent).toContain("New booking");
    expect(agent).not.toContain("Sales to review");
    state.permissions = ["desk.use", "desk.approve"];
    expect(renderToStaticMarkup(await DeskPage())).toContain("Sales to review");
  });

  it("says at once when this person may not take payments, and a failed read of that changes nothing", async () => {
    deskSellStop.mockResolvedValue({ ok: true, data: "not_pilot_user" });
    expect(renderToStaticMarkup(await DeskPage())).toContain("You are not on the list of people who may take payments yet.");
    deskSellStop.mockResolvedValue({ ok: false, code: "error", message: "Something went wrong" });
    const html = renderToStaticMarkup(await DeskPage());
    expect(html).toContain("Start booking");
    expect(html).not.toMatch(/take payments yet|Something went wrong/);
  });

  it("reads nothing and draws no form for someone the guard sends away", async () => {
    requirePage.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(DeskPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(deskList).not.toHaveBeenCalled();
  });
});

describe("/admin/desk/sales", () => {
  it("asks for desk.approve, and shows sales not reviewed unless asked otherwise", async () => {
    await sales();
    expect(requirePage).toHaveBeenCalledWith("desk.approve");
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: false, ...plain });
    await sales("anything");
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: false, ...plain });
    await sales("reviewed");
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: true, ...plain });
  });

  it("passes the dates, the seller and the page on, and keeps them in the page links", async () => {
    deskSales.mockResolvedValue({ ok: true, data: { rows: [], total: 60, page: 2, pageSize: 25 } });
    const html = await sales(undefined, { from: "2026-12-01", to: "2026-12-25", by: SELLER, page: "2" });
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: false, range: { from: "2026-12-01", to: "2026-12-25" }, soldBy: SELLER, page: 2 });
    expect(html).toContain(`href="/admin/desk/sales?from=2026-12-01&amp;to=2026-12-25&amp;by=${SELLER}&amp;page=3"`);
    expect(html).toMatch(new RegExp(`<option value="${SELLER}" selected="">Test Agent</option>`));
  });

  it("reads nothing while the dates are wrong, and says what is wrong", async () => {
    for (const show of [undefined, "agents"]) {
      const html = await sales(show, { from: "2026-12-25", to: "2026-12-01" });
      expect(html).toContain("The To date is before the From date.");
      expect(html).toMatch(/aria-invalid="true" aria-describedby="s-dates-error"/);
      expect(html).not.toMatch(/Nothing to review|No Desk sales/);
    }
    expect(deskSales).not.toHaveBeenCalled();
    expect(summary.byAgent).not.toHaveBeenCalled();
  });

  it("by agent opens on this month in Dubai, and an error keeps the filters", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T21:00:00Z") });
    try {
      expect(await sales("agents")).toContain("No Desk sales in these dates.");
      expect(summary.byAgent).toHaveBeenLastCalledWith(expect.objectContaining({ id: "me" }), { from: "2026-12-01", to: "2026-12-25" });
    } finally {
      vi.useRealTimers();
    }
    expect(deskSales).not.toHaveBeenCalled();
    summary.byAgent.mockRejectedValue(new Error("zz"));
    const html = await sales("agents");
    expect(html).toContain("The sales did not load");
    expect(html).toContain('name="from"');
  });
});

describe("with STAFF_DESK_ENABLED off", () => {
  it("both pages say so, offer a way on this person can open, and read nothing", async () => {
    state.on = false;
    for (const html of [renderToStaticMarkup(await DeskPage()), await sales()]) {
      expect(html).not.toMatch(/inquiries/i);
      expect(html).toContain('href="/admin"');
    }
    state.permissions = ["desk.use", "inquiries.view_own"];
    for (const html of [renderToStaticMarkup(await DeskPage()), await sales()]) {
      expect(html).toMatch(/<h1[^>]*>The Desk is switched off<\/h1>/);
      expect(html).toContain('href="/admin/inquiries"');
      expect(html).not.toContain("<form");
    }
    expect(deskList).not.toHaveBeenCalled();
    expect(deskSales).not.toHaveBeenCalled();
    expect(deskSellStop).not.toHaveBeenCalled();
  });
});
