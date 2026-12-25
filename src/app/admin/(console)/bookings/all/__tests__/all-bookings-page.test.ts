import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { csvBlocked, readCsvAnswer } from "@/app/admin/_components/bookings/csv-file";
import { Errors } from "@/server/lib/errors";
import type { BookingRow } from "@/server/staffdesk/after-sale-contracts";

/** /admin/bookings/all: who gets which controls, what is read when, and what the page says when there is nothing to show. */

const state = vi.hoisted(() => ({ permissions: ["desk.use"] }));
const service = vi.hoisted(() => ({ scope: vi.fn(), list: vi.fn(), counts: vi.fn(), sellers: vi.fn(), exportRows: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/app/admin/_lib/guard", () => ({
  requirePage: async () => ({ actor: { type: "agent", id: "me", roles: [], permissions: new Set(state.permissions) }, sessionId: "zz-session" }),
}));
vi.mock("@/server/staffdesk/booking-list.service", () => ({ bookingListService: service }));

const { default: Page } = await import("../page");
const page = async (params: Record<string, string> = {}) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));

const SELLER = "00000000-0000-7000-8000-0000000000c1";
const FILE = "/admin/desk/00000000-0000-7000-8000-0000000000f1";
const row = (over: Partial<BookingRow> = {}): BookingRow => ({
  orderId: "o1",
  orderItemId: "i1",
  reference: "OUT-2026-00001",
  href: FILE,
  source: "desk",
  soldBy: "Test Agent",
  travelDate: "2026-12-25",
  startTime: "15:00",
  openDated: false,
  pickup: { hotel: "Test Hotel", time: null },
  pickupTimeMissing: true,
  clientName: "Test Client",
  phoneMasked: "+971 •• ••• 0001",
  title: "Test Desert Safari",
  option: "Shared",
  guests: "2 adults",
  state: { text: "Confirmed", tone: "success" },
  needsPerson: false,
  specialRequest: null,
  teamNote: null,
  ...over,
});
const found = (rows: BookingRow[], total = rows.length, at = 1) => service.list.mockResolvedValue({ rows, total, page: at, pageSize: 25 });
const as = (scope: "all" | "own", ...permissions: string[]) => {
  service.scope.mockReturnValue(scope);
  state.permissions = permissions;
};

beforeEach(() => {
  vi.resetAllMocks();
  as("all", "desk.use", "desk.approve", "orders.view_all");
  found([row()]);
  service.counts.mockResolvedValue({ refundsWaiting: 2, changeRequests: 0, tomorrowWithoutPickupTime: 3 });
  service.sellers.mockResolvedValue([{ id: SELLER, name: "Test Agent" }]);
});

describe("who sees what", () => {
  it("sends someone without a right to the list away before anything is read", async () => {
    service.scope.mockImplementation(() => {
      throw Errors.forbidden("desk.use");
    });
    await expect(page()).rejects.toThrow("redirect:/admin?denied=desk.use");
    expect(service.list).not.toHaveBeenCalled();
  });

  it("an agent gets their own list: no source, seller, counts or file", async () => {
    as("own", "desk.use");
    const html = await page();
    expect(html).toMatch(/<h1[^>]*>My bookings<\/h1>/);
    expect(html).not.toMatch(/name="source"|name="by"|Download CSV|Refunds waiting/);
    expect(service.counts).not.toHaveBeenCalled();
    expect(service.sellers).not.toHaveBeenCalled();
  });

  it("a manager gets every filter, the counts with their links, and the file of the same filters", async () => {
    const html = await page({ q: "Test Client", by: SELLER, page: "2" });
    expect(html).toMatch(/<h1[^>]*>All bookings<\/h1>/);
    expect(html).toMatch(new RegExp(`<option value="${SELLER}" selected="">Test Agent</option>`));
    expect(html).toContain('href="/admin/bookings?queue=refunds"');
    // Zero is said, not linked.
    expect(html).toContain("Change requests: 0");
    expect(html).not.toContain("queue=changes");
    expect(html).toContain('href="/admin/bookings/all?day=tomorrow&amp;nopickup=on"');
    service.counts.mockResolvedValue({ refundsWaiting: 0, changeRequests: 4, tomorrowWithoutPickupTime: 0 });
    expect(await page()).toContain('href="/admin/bookings?queue=changes"');
  });

  it("support sees all without the file, and no link to a queue they cannot open", async () => {
    as("all", "tickets.view");
    const html = await page();
    expect(html).toContain("Refunds waiting: 2");
    expect(html).not.toMatch(/queue=refunds|Download CSV/);
  });
});

describe("the list", () => {
  it("shows a row as a table row and as a card, with its states in words", async () => {
    found([row({ needsPerson: true, specialRequest: "Vegetarian", teamNote: "Call\nfirst" })]);
    const html = await page();
    expect(html.match(/OUT-2026-00001/g)).toHaveLength(2);
    expect(html).toContain(`href="${FILE}"`);
    for (const text of ["Needs a person", "No pickup time yet", "Client: Vegetarian", "Team: Call first", "Sold by Test Agent", "15:00", "Print this list", "1 booking found"]) expect(html).toContain(text);
    expect(html).not.toMatch(/[–—]/);
  });

  it("prints and shows notes for one day only, and links nothing this person cannot open", async () => {
    found([row({ href: null })]);
    const html = await page({ day: "any" });
    expect(html).not.toMatch(/Print this list|>Note</);
    expect(html).toContain("OUT-2026-00001");
    expect(html).not.toContain(FILE);
  });

  it("keeps the filters in the page links, and says when there is more than it shows", async () => {
    found([row()], 1_200, 2);
    const html = await page({ q: "Test Client", state: "booked", page: "2" });
    expect(html).toContain('href="/admin/bookings/all?q=Test+Client&amp;state=booked&amp;page=3"');
    expect(html).toContain("Showing the first 1,000. Narrow the dates or search.");
    expect(html).toContain("Showing every date for this search.");
  });

  it("reads no list for dates or a search it cannot use, and ties the reason to the field", async () => {
    const dates = await page({ from: "2026-12-25", to: "2026-12-01" });
    expect(dates).toContain("The To date is before the From date.");
    expect(dates).toMatch(/aria-invalid="true" aria-describedby="f-dates-error"/);
    const short = await page({ q: "a" });
    expect(short).toContain("Type at least 2 characters.");
    expect(short).toContain('aria-describedby="f-q-error"');
    expect(short).toContain('id="f-q-error"');
    expect(service.list).not.toHaveBeenCalled();
    expect(dates + short).not.toMatch(/Nobody travels|No booking/);
  });

  it("says why it is empty", async () => {
    found([]);
    expect(await page()).toContain("Nobody travels today");
    expect(await page({ day: "tomorrow" })).toContain("Nobody travels tomorrow");
    expect(await page({ state: "failed" })).toContain("No booking matches these filters");
    expect(await page({ q: "Test Client" })).toContain("No booking matches");
    as("own", "desk.use");
    expect(await page({ q: "Test Client" })).toContain("No booking of yours matches");
    // A filter an agent does not have is not blamed.
    expect(await page({ source: "website" })).toContain("Nobody travels today");
  });

  it("a failed read keeps the filters, and too many searches are not called a failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    service.list.mockRejectedValue(new Error("zz"));
    service.counts.mockRejectedValue(new Error("zz"));
    service.sellers.mockRejectedValue(new Error("zz"));
    const html = await page({ q: "Test Client" });
    expect(html).toContain("The bookings did not load");
    expect(html).toContain('value="Test Client"');
    service.list.mockRejectedValue(Errors.rateLimited(30));
    const busy = await page({ q: "Test Client" });
    expect(busy).toContain("Too many searches in one minute.");
    expect(busy).not.toContain("The bookings did not load");
  });
});

describe("Download CSV", () => {
  it("is offered only when a file can be made, and says why not", async () => {
    expect(csvBlocked(0, true)).toBe("Nothing to download for these filters.");
    expect(csvBlocked(5_001, true)).toBe("Narrow the dates to download.");
    expect(csvBlocked(10, false)).toBe("Narrow the dates to download.");
    expect(csvBlocked(5_000, true)).toBeNull();
    expect(await page()).not.toContain("csv-why");
    found([]);
    expect(await page()).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="csv-why"|<button[^>]*aria-describedby="csv-why"[^>]*disabled=""/);
  });

  const csv = { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="OUTLYY-bookings-2026-12-25.csv"' };
  it("saves only a real file, under the name the server gave", async () => {
    const answer = await readCsvAnswer(new Response("a,b", { headers: csv }));
    expect(answer).toMatchObject({ name: "OUTLYY-bookings-2026-12-25.csv" });
    expect("file" in answer && (await answer.file.text())).toBe("a,b");
  });

  it("tells the person what to do for every other answer", async () => {
    const problem = async (res: Response) => ((await readCsvAnswer(res)) as { problem?: string }).problem;
    const json = (status: number, message: string) => Response.json({ error: { code: "zz", message } }, { status });
    expect(await problem(json(422, "Narrow the dates to download."))).toBe("Narrow the dates to download.");
    expect(await problem(new Response("zz", { status: 422 }))).toBe("The file was not made. Try again.");
    expect(await problem(json(429, "zz"))).toBe("Too many downloads. Try again later.");
    expect(await problem(json(401, "zz"))).toBe("Sign in again to download the file.");
    const login = new Response("<html>", { headers: csv });
    Object.defineProperty(login, "redirected", { value: true });
    expect(await problem(login)).toBe("Sign in again to download the file.");
    for (const res of [json(403, "zz"), json(500, "zz"), new Response("<html>", { headers: { "content-type": "text/html" } })]) expect(await problem(res)).toBe("The file was not made. Try again.");
  });
});
