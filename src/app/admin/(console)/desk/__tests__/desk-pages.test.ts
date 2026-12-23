import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Desk pages: the permission each one asks for, the switched-off page, and what is read when. */

const state = vi.hoisted(() => ({ on: true, permissions: ["desk.use"] }));
const requirePage = vi.hoisted(() => vi.fn());
const deskList = vi.hoisted(() => vi.fn());
const deskSales = vi.hoisted(() => vi.fn());
const deskSellStop = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/desk" }));
vi.mock("@/app/admin/_lib/guard", () => ({ requirePage }));
vi.mock("@/server/lib/env", () => ({ env: () => ({ STAFF_DESK_ENABLED: state.on }) }));
vi.mock("@/app/admin/_actions/desk", () => ({ deskList, deskSales, deskSellStop, createBooking: vi.fn(), openLead: vi.fn(), leadForPhone: vi.fn(), searchLeads: vi.fn(), markReviewed: vi.fn() }));

const { default: DeskPage } = await import("../page");
const { default: DeskSalesPage } = await import("../sales/page");
const sales = async (show?: string) => renderToStaticMarkup(await DeskSalesPage({ searchParams: Promise.resolve({ show }) }));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { on: true, permissions: ["desk.use"] });
  requirePage.mockImplementation(async () => ({ actor: { type: "agent", id: "me", roles: [], permissions: new Set(state.permissions) } }));
  deskList.mockResolvedValue({ ok: true, data: [] });
  deskSales.mockResolvedValue({ ok: true, data: [] });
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
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: false });
    await sales("anything");
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: false });
    await sales("reviewed");
    expect(deskSales).toHaveBeenLastCalledWith({ reviewed: true });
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
