import { describe, expect, it } from "vitest";
import { bookingsHref, isDayView, readBookingQuery } from "../booking-list-query";

const TODAY = "2026-12-25";
const read = (params: string | Record<string, string | string[] | undefined>) => readBookingQuery(typeof params === "string" ? new URLSearchParams(params) : params, TODAY);

describe("the address of All bookings", () => {
  it("opens on today, and knows tomorrow and any date", () => {
    expect(read("").filters).toEqual({ q: "", from: TODAY, to: TODAY, state: "all", source: "all", soldBy: null, noPickupTime: false, page: 1 });
    expect(read("day=tomorrow").span).toMatchObject({ from: "2026-12-26", to: "2026-12-26", preset: "tomorrow" });
    expect(read("day=any").filters).toMatchObject({ from: null, to: null });
    expect(isDayView(read("").span)).toBe(true);
    expect(isDayView(read("day=any").span)).toBe(false);
  });

  it("searches every date unless a day was chosen by hand", () => {
    expect(read("q=Test").span).toMatchObject({ from: null, preset: "any", ignored: true });
    expect(read("q=Test&day=any").span.ignored).toBe(false);
    expect(read("q=Test&day=today").span).toMatchObject({ from: TODAY, ignored: false });
  });

  it("lets typed dates replace the preset, and opens 92 days beside a single one", () => {
    expect(read("day=today&from=2026-12-01&to=2026-12-03").span).toMatchObject({ from: "2026-12-01", to: "2026-12-03", preset: null, problem: null });
    expect(read("from=2026-12-01").span).toMatchObject({ from: "2026-12-01", to: "2027-03-02" });
    expect(read("to=2026-12-31").span).toMatchObject({ from: "2026-10-01", to: "2026-12-31" });
  });

  it("asks nothing for dates that cannot be or a search of one letter", () => {
    expect(read("from=2026-12-25&to=2026-12-01")).toMatchObject({ filters: null, span: { problem: "The To date is before the From date." } });
    expect(read("from=2026-10-01&to=2026-12-31").filters).not.toBeNull();
    expect(read("from=2026-09-30&to=2026-12-31")).toMatchObject({ filters: null, span: { problem: "Pick 92 days or fewer." } });
    expect(read("q=+a+")).toMatchObject({ filters: null, tooShort: true });
    expect(read("q=ab")).toMatchObject({ filters: { q: "ab" }, tooShort: false });
  });

  it("reads anything it does not know as not chosen", () => {
    expect(read("day=never&from=2026-02-31&to=tomorrow&state=x&source=y&nopickup=yes&page=-3").filters).toEqual(read("").filters);
    for (const page of ["1.5", "abc", "1e99", "0"]) expect(read(`page=${page}`).filters!.page).toBe(1);
    expect(read({ q: ["first", "second"], state: undefined }).filters).toMatchObject({ q: "first", state: "all" });
    expect(read({ q: "x".repeat(500) }).filters!.q).toHaveLength(120);
  });

  it("writes back the address it read", () => {
    const address = "/admin/bookings/all?q=Test+Client&from=2026-12-01&to=2026-12-03&state=booked&source=desk&by=abc&nopickup=on&page=2";
    expect(bookingsHref(read(address.split("?")[1]!).query)).toBe(address);
    expect(bookingsHref(read("").query)).toBe("/admin/bookings/all");
    expect(bookingsHref({ day: "tomorrow", noPickup: true })).toBe("/admin/bookings/all?day=tomorrow&nopickup=on");
    expect(bookingsHref({ state: "done" }, "/admin/bookings/export")).toBe("/admin/bookings/export?state=done");
  });
});
