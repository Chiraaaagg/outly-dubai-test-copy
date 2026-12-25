import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Errors } from "@/server/lib/errors";

/** The bookings file: who gets it, what is refused, and what is written down before it leaves. Synthetic data only. */

const h = vi.hoisted(() => ({ requireRequest: vi.fn(), limit: vi.fn(), exportRows: vi.fn(), audit: vi.fn() }));
vi.mock("@/server/services/auth.service", () => ({ authService: { requireRequest: h.requireRequest } }));
vi.mock("@/server/lib/rate-limit", () => ({ enforceRateLimit: h.limit, enforceMemoryRateLimit: vi.fn() }));
vi.mock("@/server/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/server/staffdesk/booking-list.service", () => ({ bookingListService: { exportRows: h.exportRows } }));

const { GET } = await import("../route");

const ME = "00000000-0000-7000-8000-0000000000e1";
const SELLER = "00000000-0000-7000-8000-0000000000c1";
const actor = { type: "admin", id: ME, roles: ["desk_approver"], permissions: new Set(["desk.approve"]) };
const row = {
  orderId: "o", orderItemId: "i", reference: "OUT-000001", source: "desk", soldBy: "Test Agent", travelDate: "2026-12-26", startTime: "15:00", openDated: false, pickup: null,
  clientName: "Test Client", title: "Test activity", option: null, guests: "2 adults", state: { text: "Confirmed", tone: "success" }, phoneLast4: "0177", saleMinor: 45_000, currency: "AED", paidAt: null, operatorReference: null,
};
const get = (query: string) => GET(new NextRequest(`http://localhost/admin/bookings/export?${query}`), { params: Promise.resolve({}) });
const RANGE = "from=2026-12-01&to=2026-12-25";

beforeEach(() => {
  vi.clearAllMocks();
  h.requireRequest.mockResolvedValue({ actor, user: { id: ME } });
  h.limit.mockResolvedValue(undefined);
  h.audit.mockResolvedValue(undefined);
  h.exportRows.mockResolvedValue({ rows: [row], total: 1 });
});

describe("GET /admin/bookings/export", () => {
  it("sends the file under its dates, never to be cached", async () => {
    const res = await get(`${RANGE}&state=booked&source=desk&by=${SELLER}&nopickup=on`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="OUTLYY-bookings-2026-12-01-to-2026-12-25.csv"');
    // The byte mark is in the bytes; `text()` would drop it.
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(h.requireRequest).toHaveBeenCalledWith(expect.anything(), "desk.approve");
    expect(h.exportRows).toHaveBeenCalledWith(actor, expect.objectContaining({ from: "2026-12-01", to: "2026-12-25", state: "booked", source: "desk", soldBy: SELLER, noPickupTime: true }));
    expect(h.audit).toHaveBeenCalledWith(actor, "bookings.exported", { type: "bookings", id: "export" }, {
      after: { filters: { from: "2026-12-01", to: "2026-12-25", state: "booked", source: "desk", soldBy: SELLER, noPickupTime: true, searched: false }, rows: 1 },
    });
  });

  it("answers nobody and an agent with their status as JSON, not with a page", async () => {
    for (const [error, status] of [[Errors.unauthorized(), 401], [Errors.forbidden(), 403]] as const) {
      h.requireRequest.mockRejectedValue(error);
      const res = await get(RANGE);
      expect(res.status).toBe(status);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("location")).toBeNull();
    }
    expect(h.exportRows).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("says that there was a search, never what was typed, and names a file without dates", async () => {
    const res = await get("q=Secret+Client&by=%2B971500000177");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="OUTLYY-bookings-any-date.csv"');
    expect(h.audit.mock.calls[0]![3]).toMatchObject({ after: { filters: { from: null, to: null, soldBy: null, searched: true } } });
    expect(JSON.stringify(h.audit.mock.calls[0]!.slice(1))).not.toMatch(/Secret|971500/);
  });

  it("refuses more than 92 days, a search that is too short, and more than 5,000 rows, with no file and no audit row", async () => {
    for (const query of ["from=2026-01-01&to=2026-12-25", "from=2026-12-25&to=2026-12-01", "q=a"]) expect((await get(query)).status).toBe(422);
    expect(h.exportRows).not.toHaveBeenCalled();
    h.exportRows.mockResolvedValue({ rows: Array(5_000).fill(row), total: 5_001 });
    const res = await get(RANGE);
    expect(res.status).toBe(422);
    expect(await res.text()).toContain("Narrow the dates to download.");
    h.exportRows.mockResolvedValue({ rows: Array(5_000).fill(row), total: 5_000 });
    expect((await get(RANGE)).status).toBe(200);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("counts ten an hour for each person, and reads nothing above that", async () => {
    h.limit.mockRejectedValue(Errors.rateLimited(60));
    expect((await get(RANGE)).status).toBe(429);
    expect(h.limit).toHaveBeenCalledWith({ key: `bookings.export:${ME}`, limit: 10, windowSeconds: 3600 });
    expect(h.exportRows).not.toHaveBeenCalled();
  });

  it("sends no file when the audit row was not written", async () => {
    h.audit.mockRejectedValue(new Error("zz"));
    const res = await get(RANGE);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("Test Client");
  });
});
