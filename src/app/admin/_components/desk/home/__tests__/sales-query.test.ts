import { describe, expect, it } from "vitest";
import { readSalesQuery, salesHref, salesPresets } from "../sales-query";

/** The address of "Sales to review". 25 December 2026 is a Friday. */

const TODAY = "2026-12-25";
const SELLER = "00000000-0000-7000-8000-0000000000c1";
const read = (params: Record<string, string | string[]>) => readSalesQuery(params, TODAY);

describe("presets", () => {
  it("end today, and the week starts on Monday", () => {
    expect(salesPresets(TODAY).map((p) => p.from)).toEqual(["2026-12-25", "2026-12-21", "2026-12-01"]);
    // A Monday and a Sunday.
    expect(salesPresets("2026-12-21")[1]!.from).toBe("2026-12-21");
    expect(salesPresets("2026-12-27")[1]!.from).toBe("2026-12-21");
    // The week may start in the month before.
    expect(salesPresets("2027-01-01")[1]!.from).toBe("2026-12-28");
  });
});

describe("reading the address", () => {
  it("opens the review tabs without dates and By agent on this month", () => {
    expect(read({})).toEqual({ q: { tab: "open", from: "", to: "", by: "all", page: 1 }, problem: null });
    expect(read({ show: "reviewed" }).q).toMatchObject({ tab: "reviewed", from: "", to: "" });
    expect(read({ show: "agents" }).q).toMatchObject({ tab: "agents", from: "2026-12-01", to: TODAY });
  });

  it("takes 92 days and no more, in the right order", () => {
    expect(read({ from: "2026-09-25", to: TODAY }).problem).toBeNull();
    expect(read({ from: "2026-09-24", to: TODAY }).problem).toBe("Pick 92 days or fewer.");
    expect(read({ from: "2026-12-26", to: TODAY }).problem).toBe("The To date is before the From date.");
  });

  it("completes one date alone", () => {
    expect(read({ from: "2026-12-10" }).q).toMatchObject({ from: "2026-12-10", to: TODAY });
    expect(read({ from: "2026-12-30" }).q).toMatchObject({ from: "2026-12-30", to: "2026-12-30" });
    expect(read({ to: TODAY })).toMatchObject({ q: { from: "2026-09-25", to: TODAY }, problem: null });
  });

  it("drops what is not a date, a person or a page", () => {
    expect(read({ from: "2026-02-31", to: "yesterday", by: "x' OR 1=1", page: "-3" }).q).toEqual({ tab: "open", from: "", to: "", by: "all", page: 1 });
    expect(read({ by: [SELLER, "other"], page: "4" }).q).toMatchObject({ by: SELLER, page: 4 });
    // By agent shows everybody.
    expect(read({ show: "agents", by: SELLER }).q.by).toBe("all");
  });
});

it("a link holds only what is set, and reads back the same", () => {
  expect(salesHref({ tab: "open", by: "all", page: 1 })).toBe("/admin/desk/sales");
  const q = { tab: "reviewed" as const, from: "2026-12-01", to: TODAY, by: SELLER, page: 3 };
  expect(read(Object.fromEntries(new URL(salesHref(q), "http://localhost").searchParams)).q).toEqual(q);
});
