import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Calendar,
  calendarDayLabel,
  calendarKeyTarget,
  canShowNextMonth,
  canShowPreviousMonth,
  dayMonthLabel,
  inRange,
  keyToUtc,
  longDateLabel,
  monthCells,
  monthTitle,
  shiftDays,
  shiftMonths,
  shortDateLabel,
} from "../calendar";
import { DatePickerSheet } from "@/components/commerce/pickers";
import { dubaiToday } from "@/lib/utils";

/**
 * The calendar (owner pick 14, keep as built; frontend review 140, package
 * B3-1, FR-35): Dubai date, no availability claims, days named in full,
 * keyboard grid, previous month disabled at the current month, chosen day
 * above the grid.
 */

const noop = () => {};
const render = (props: Partial<Parameters<typeof Calendar>[0]> = {}) =>
  renderToStaticMarkup(h(Calendar, { value: null, onSelect: noop, min: "2026-12-02", ...props }));

afterEach(() => {
  vi.useRealTimers();
});

describe("date keys", () => {
  it("reads only real days", () => {
    expect(keyToUtc("2026-12-05")?.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(keyToUtc("2027-02-30")).toBeNull();
    expect(keyToUtc("5 Dec")).toBeNull();
    expect(keyToUtc(null)).toBeNull();
  });

  it("moves by days and months across month and year ends", () => {
    expect(shiftDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(shiftMonths("2026-12-15", -12)).toBe("2025-12-15");
  });

  it("writes dates out the same in every time zone", () => {
    expect(longDateLabel("2026-12-05")).toBe("Saturday 5 December 2026");
    expect(shortDateLabel("2026-12-05")).toBe("Sat 5 Dec");
    expect(dayMonthLabel("2027-01-05")).toBe("5 Jan");
    expect(monthTitle("2026-12-05")).toBe("December 2026");
  });

  it("lays a month out Monday first", () => {
    // 1 December 2026 is a Tuesday: one blank, then 31 days.
    const cells = monthCells("2026-12-17");
    expect(cells[0]).toBeNull();
    expect(cells[1]).toBe("2026-12-01");
    expect(cells.filter(Boolean)).toHaveLength(31);
    // 1 February 2027 is a Monday: no blank.
    expect(monthCells("2027-02-01")[0]).toBe("2027-02-01");
  });
});

describe("Dubai date with the clock at 21:00 UTC", () => {
  it("is already the next day in Dubai, so the calendar's first day is the next day", () => {
    const now = new Date("2026-12-01T21:00:00Z");
    expect(dubaiToday(now)).toBe("2026-12-02");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    expect(dubaiToday()).toBe("2026-12-02");
  });
});

describe("keyboard grid", () => {
  const range = { min: "2026-12-02", max: "2027-03-31" };

  it("arrows move by a day and a week; Home and End to the week's ends", () => {
    expect(calendarKeyTarget("ArrowRight", "2026-12-10", range)).toBe("2026-12-11");
    expect(calendarKeyTarget("ArrowLeft", "2026-12-10", range)).toBe("2026-12-09");
    expect(calendarKeyTarget("ArrowDown", "2026-12-10", range)).toBe("2026-12-17");
    expect(calendarKeyTarget("ArrowUp", "2026-12-17", range)).toBe("2026-12-10");
    // Thursday 10 December: the week runs Monday 7 to Sunday 13.
    expect(calendarKeyTarget("Home", "2026-12-10", range)).toBe("2026-12-07");
    expect(calendarKeyTarget("End", "2026-12-10", range)).toBe("2026-12-13");
  });

  it("PageUp and PageDown move by a month, with Shift by a year", () => {
    expect(calendarKeyTarget("PageDown", "2026-12-10", range)).toBe("2027-01-10");
    expect(calendarKeyTarget("PageUp", "2027-01-10", range)).toBe("2026-12-10");
    expect(calendarKeyTarget("PageDown", "2026-12-10", { min: "2026-12-02" }, true)).toBe("2027-12-10");
  });

  it("focus never leaves the range", () => {
    expect(calendarKeyTarget("ArrowLeft", "2026-12-02", range)).toBe("2026-12-02");
    expect(calendarKeyTarget("ArrowUp", "2026-12-05", range)).toBe("2026-12-02");
    expect(calendarKeyTarget("PageUp", "2026-12-20", range)).toBe("2026-12-02");
    expect(calendarKeyTarget("PageDown", "2027-03-15", range)).toBe("2027-03-31");
  });

  it("leaves other keys alone", () => {
    for (const key of ["Tab", "Enter", " ", "Escape", "a"]) expect(calendarKeyTarget(key, "2026-12-10", range)).toBeNull();
  });

  it("source: the grid handles the keys on each day, with one Tab stop", () => {
    const source = readFileSync(join(process.cwd(), "src/components/ui/calendar.tsx"), "utf8");
    expect(source).toContain("onKeyDown={(event) => onKey(event, key)}");
    expect(source).toContain("tabIndex={key === stop ? 0 : -1}");
    expect(source).toContain("event.preventDefault()");
  });
});

describe("month buttons", () => {
  it("previous month is disabled at the current month; next at the last month", () => {
    const range = { min: "2026-12-02", max: "2027-02-10" };
    expect(canShowPreviousMonth("2026-12-01", range)).toBe(false);
    expect(canShowPreviousMonth("2027-01-01", range)).toBe(true);
    expect(canShowNextMonth("2027-01-01", range)).toBe(true);
    expect(canShowNextMonth("2027-02-01", range)).toBe(false);
    expect(canShowNextMonth("2030-02-01", { min: "2026-12-02" })).toBe(true);
  });

  it("renders the previous month button disabled at the first month, with 44px targets", () => {
    const html = render();
    const prev = html.match(/<button[^>]*aria-label="Previous month"[^>]*>/)![0];
    expect(prev).toContain(' disabled=""');
    expect(prev).toContain("size-11");
    expect(html.match(/<button[^>]*aria-label="Next month"[^>]*>/)![0]).not.toContain(' disabled=""');
  });
});

describe("Calendar markup", () => {
  it("makes no availability claim", () => {
    const html = render({ value: "2026-12-05" });
    for (const claim of ["Live availability", "Few spots", "Sold out", "spots left", "availability"]) expect(html).not.toContain(claim);
  });

  it("names every day in full and marks today in Dubai; the weekday header is visual only", () => {
    const html = render({ value: "2026-12-05" });
    expect(html).toContain('aria-label="Today in Dubai, Wednesday 2 December 2026"');
    expect(html).toContain('aria-label="Saturday 5 December 2026"');
    expect(html).toContain('aria-current="date"');
    expect(html).toMatch(/<div aria-hidden="true" class="grid grid-cols-7[^"]*"><span[^>]*>Mon<\/span>/);
    expect(calendarDayLabel("2026-12-09", { reason: "Sold out" })).toBe("Wednesday 9 December 2026, Sold out");
  });

  it("writes the chosen day above the grid", () => {
    const html = render({ value: "2026-12-05" });
    expect(html).toContain("Chosen: <b");
    expect(html.indexOf("Saturday 5 December 2026</b>")).toBeLessThan(html.indexOf('role="group"'));
    expect(render()).toContain("No date chosen yet.");
  });

  it("past days stay in the grid, unavailable, described by the reason in words", () => {
    const html = render({ value: "2026-12-05" });
    const past = html.match(/<button[^>]*data-date="2026-12-01"[^>]*>/)![0];
    expect(past).toContain('aria-disabled="true"');
    const reasonId = past.match(/aria-describedby="([^"]+)"/)![1];
    expect(html).toContain(`<p id="${reasonId}">Dates before today in Dubai can&#x27;t be chosen.</p>`);
    expect(render({ max: "2027-01-31" })).toContain("after Sunday 31 January 2027 can&#x27;t be chosen.");
  });

  it("a day the caller cannot sell says why and is not pressed", () => {
    const html = render({ unavailable: (k) => (k === "2026-12-09" ? "Sold out" : null) });
    const day = html.match(/<button[^>]*data-date="2026-12-09"[^>]*>/)![0];
    expect(day).toContain('aria-label="Wednesday 9 December 2026, Sold out"');
    expect(day).toContain('aria-disabled="true"');
  });

  it("has one Tab stop: the chosen day, else the first day that can be chosen", () => {
    const chosen = render({ value: "2026-12-05" });
    expect(chosen.match(/tabindex="0"/g)).toHaveLength(1);
    expect(chosen.match(/<button[^>]*tabindex="0"[^>]*>/)![0]).toContain('data-date="2026-12-05"');
    expect(chosen.match(/<button[^>]*tabindex="0"[^>]*>/)![0]).toContain("data-autofocus");
    expect(render().match(/<button[^>]*tabindex="0"[^>]*>/)![0]).toContain('data-date="2026-12-02"');
    // A chosen day before the range (a stale date) is written out but the Tab stop is the first allowed day.
    const stale = render({ value: "2026-11-30" });
    expect(stale).toContain("Monday 30 November 2026</b>");
    expect(stale.match(/<button[^>]*tabindex="0"[^>]*>/)![0]).toContain('data-date="2026-12-02"');
  });

  it("days and month buttons are 44px", () => {
    const html = render();
    expect(html.match(/<button[^>]*data-date="2026-12-10"[^>]*>/)![0]).toContain("min-h-11");
    expect(inRange("2026-12-10", { min: "2026-12-02" })).toBe(true);
  });
});

describe("DatePickerSheet", () => {
  const source = readFileSync(join(process.cwd(), "src/components/commerce/pickers.tsx"), "utf8");

  it("uses the shared Sheet and the calendar from the Dubai date, with no availability line or legend", () => {
    expect(source).toContain("<Sheet open={open} onClose={onClose} title={title} description={description}>");
    expect(source).toContain("const today = dubaiToday();");
    expect(source).not.toContain("Live availability");
    expect(source).not.toContain("Few spots left");
    expect(source).not.toContain("toDateKey(new Date())");
  });

  it("keeps its props and adds an optional title (\"Planned visit date\" for an open-dated ticket)", () => {
    // The sheet renders into a portal, which a node render does not mount, so the props are pinned from the source.
    expect(source).toMatch(/export function DatePickerSheet\(\{\s*open,\s*onClose,\s*value,\s*onChange,\s*statusFor,\s*title = "Choose your date",/);
    expect(typeof DatePickerSheet).toBe("function");
  });
});
