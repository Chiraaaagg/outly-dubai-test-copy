import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DateStrip, dateEcho, stripChipText, stripDates, visitDateLabel } from "../date-strip";
import { DateStrip as PickersDateStrip, visitDateLabel as pickersVisitDateLabel } from "../pickers";

/**
 * The date strip (owner pick 13, keep as built; frontend review 140, package
 * B3-1, FR-35). Rendered with the clock at 21:00 UTC on 1 December 2026,
 * when Dubai is already on 2 December: the strip must start at the Dubai
 * date. Server markup has no visitor date (read after hydration), so the
 * "Today in Dubai" wording is checked on the pure helper.
 */

const noop = () => {};
const AT_2100_UTC = new Date("2026-12-01T21:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AT_2100_UTC);
});

afterEach(() => {
  vi.useRealTimers();
});

const strip = (props: Partial<Parameters<typeof DateStrip>[0]> = {}) =>
  renderToStaticMarkup(h(DateStrip, { value: "2026-12-02", onChange: noop, ...props }));

describe("strip dates", () => {
  it("counts days from the start, across the month end", () => {
    expect(stripDates("2026-12-30", 4)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(stripDates("2026-12-30", 0)).toEqual([]);
  });

  it("starts at the Dubai date at 21:00 UTC, not the day before", () => {
    const html = strip();
    const first = html.match(/<button[^>]*aria-pressed[^>]*>/)![0];
    expect(first).toContain("Wednesday 2 December 2026");
    expect(html).not.toContain("Tuesday 1 December 2026");
    expect(html.match(/aria-pressed=/g)).toHaveLength(10);
  });
});

describe("first chip", () => {
  it("reads \"Today in Dubai\" when the visitor's own date differs", () => {
    expect(stripChipText("2026-12-02", { dubaiDate: "2026-12-02", visitorDate: "2026-12-01" })).toEqual({
      top: "Today",
      day: 2,
      bottom: "in Dubai",
      label: "Today in Dubai, Wednesday 2 December 2026",
    });
  });

  it("reads \"Today\" when the dates agree, or before the visitor's date is known", () => {
    for (const visitorDate of ["2026-12-02", null]) {
      expect(stripChipText("2026-12-02", { dubaiDate: "2026-12-02", visitorDate })).toEqual({
        top: "Today",
        day: 2,
        bottom: "Dec",
        label: "Today, Wednesday 2 December 2026",
      });
    }
  });

  it("other chips show the short weekday and month, and are named in full", () => {
    expect(stripChipText("2026-12-05", { dubaiDate: "2026-12-02", visitorDate: "2026-12-01" })).toEqual({
      top: "Sat",
      day: 5,
      bottom: "Dec",
      label: "Saturday 5 December 2026",
    });
  });

  it("the server render names the first chip \"Today\" (no visitor date before hydration)", () => {
    expect(strip()).toContain('aria-label="Today, Wednesday 2 December 2026"');
  });

  it("source: the visitor's date is read after hydration only", () => {
    const source = readFileSync(join(process.cwd(), "src/components/commerce/date-strip.tsx"), "utf8");
    expect(source).toContain("() => toDateKey(new Date()),\n    () => null,");
    // The server's Dubai date until hydration (inside BookingHost), then the live one (review S1).
    expect(source).toContain("const dubaiDate = useDubaiToday();");
  });
});

describe("chosen date echo", () => {
  it("writes the chosen date as text", () => {
    expect(dateEcho("2026-12-05")).toEqual({ chosen: "Sat 5 Dec", text: "Chosen: Sat 5 Dec (Dubai date)" });
    expect(dateEcho("")).toEqual({ chosen: null, text: "Dates follow the Dubai calendar." });
    expect(dateEcho("2027-02-30").chosen).toBeNull();
    const html = strip({ value: "2026-12-05" });
    expect(html).toContain("Chosen: <b");
    expect(html).toContain(">Sat 5 Dec</b> (Dubai date)");
  });

  it("echoes a date picked in the calendar that has no chip", () => {
    const html = strip({ value: "2027-01-05" });
    expect(html).toContain(">Tue 5 Jan</b> (Dubai date)");
    expect(html).not.toContain('aria-pressed="true"');
  });
});

describe("More dates", () => {
  it("appears only when the caller can open the calendar", () => {
    expect(strip()).not.toContain("More dates");
    const html = strip({ onMore: noop, moreExpanded: false });
    const more = html.match(/<button[^>]*aria-haspopup="dialog"[^>]*>/)![0];
    expect(more).toContain('aria-expanded="false"');
    expect(more).toContain('aria-pressed="false"');
    expect(html).toContain("More dates");
  });

  it("shows a calendar date that is past the strip, and is pressed", () => {
    const html = strip({ value: "2027-01-05", onMore: noop });
    const more = html.match(/<button[^>]*aria-haspopup="dialog"[^>]*>[\s\S]*?<\/button>/)![0];
    expect(more).toContain('aria-pressed="true"');
    expect(more).toContain("5 Jan");
    expect(more).toContain('<span class="sr-only">, more dates</span>');
  });
});

describe("chips", () => {
  it("are 44px, named in full, with the visible parts hidden from screen readers", () => {
    const chip = strip().match(/<button[^>]*aria-label="Saturday 5 December 2026"[^>]*>[\s\S]*?<\/button>/)![0];
    expect(chip).toContain("min-h-11");
    expect(chip).toContain('<span aria-hidden="true" class="text-xs font-semibold uppercase tracking-wide">Sat</span>');
  });

  it("say sold out and few left in words only when the caller supplies a status", () => {
    expect(strip()).not.toMatch(/Few left|Sold out/);
    const html = strip({ statusFor: (d) => (d === "2026-12-05" ? "sold_out" : d === "2026-12-06" ? "limited" : "available") });
    expect(html).toContain('aria-label="Saturday 5 December 2026, sold out"');
    expect(html).toContain('aria-label="Sunday 6 December 2026, few left"');
  });

  it("are one named group, by a visible label when the caller has one", () => {
    expect(strip()).toContain('role="group" aria-label="Choose a date"');
    expect(strip({ labelledBy: "visit-date" })).toContain('role="group" aria-labelledby="visit-date"');
  });
});

describe("date label", () => {
  it("says \"Planned visit date\" for an open-dated ticket", () => {
    expect(visitDateLabel({ openDated: true })).toBe("Planned visit date");
    expect(visitDateLabel({ openDated: true, inquiry: true })).toBe("Planned visit date");
    expect(visitDateLabel({ inquiry: true })).toBe("Preferred date");
    expect(visitDateLabel()).toBe("Visit date");
  });

  it("pickers.tsx keeps exporting the strip under its name", () => {
    expect(PickersDateStrip).toBe(DateStrip);
    expect(pickersVisitDateLabel).toBe(visitDateLabel);
  });
});
