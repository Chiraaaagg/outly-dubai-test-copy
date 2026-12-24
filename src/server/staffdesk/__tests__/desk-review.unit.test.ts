import { describe, expect, it } from "vitest";
import { isSplit, reviewOrder, type CapturedSale } from "../desk-review.service";
import { costOf, guestsText, previousTotal, ticketReady } from "../desk-status.service";
import type { DeskCheck } from "../contracts";

/** The pure rules of the Desk's read side. Synthetic data only. */

const LIMIT = 250_000;
const sale = (orderId: string, over: Partial<CapturedSale> = {}): CapturedSale => ({ orderId, phone: "+971500000001", capturedAt: new Date("2026-12-24T10:00:00Z"), totalAedMinor: 130_000, ...over });

describe("split mark", () => {
  it("marks two sales that reach the limit only together", () => {
    const both = [sale("a"), sale("b")];
    expect(both.map((s) => isSplit(s, both, LIMIT))).toEqual([true, true]);
  });
  it("needs the same phone and the same Dubai day", () => {
    expect(isSplit(sale("a"), [sale("a"), sale("b", { phone: "+971500000002" })], LIMIT)).toBe(false);
    // 19:59 and 20:01 UTC are two days in Dubai.
    expect(isSplit(sale("a", { capturedAt: new Date("2026-12-24T19:59:00Z") }), [sale("b", { capturedAt: new Date("2026-12-24T20:01:00Z") })], LIMIT)).toBe(false);
  });
  it("leaves out a sale that is alone, small together, or at the limit by itself", () => {
    expect(isSplit(sale("a"), [sale("a")], LIMIT)).toBe(false);
    expect(isSplit(sale("a"), [sale("b", { totalAedMinor: 119_999 })], LIMIT)).toBe(false);
    expect(isSplit(sale("a", { totalAedMinor: LIMIT }), [sale("b")], LIMIT)).toBe(false);
  });
});

it("review order: no second person first, then the newest payment", () => {
  const row = (kind: "direct" | "approved" | "self_approved", paidAt: string) => ({ kind, paidAt });
  const rows = [row("approved", "2026-12-24T12:00:00Z"), row("direct", "2026-12-24T09:00:00Z"), row("self_approved", "2026-12-24T11:00:00Z")];
  expect(rows.sort(reviewOrder).map((r) => r.kind)).toEqual(["self_approved", "direct", "approved"]);
});

describe("ticket ready", () => {
  const doc = (kind: string, status = "valid") => ({ kind, status, validatedAt: new Date("2026-12-24T10:00:00Z") });
  it("needs codes and file, or a voucher with no short code set", () => {
    expect(ticketReady([doc("ticket_codes"), doc("tickets_pdf")]).ready).toBe(true);
    expect(ticketReady([doc("tickets_pdf")]).ready).toBe(false);
    expect(ticketReady([doc("voucher_pdf")]).ready).toBe(true);
    expect(ticketReady([doc("voucher_pdf"), doc("ticket_codes", "incomplete")]).ready).toBe(false);
    expect(ticketReady([doc("ticket_codes"), doc("tickets_pdf", "quarantined")]).ready).toBe(false);
  });
});

describe("price facts", () => {
  const check = { quoteId: "q2", currency: "AED", totalMinor: 70_000, draftHash: "h" } as DeskCheck;
  const checked = (quoteId: string, totalMinor: number, draftHash = "h", via?: string) => ({ action: "desk.price_checked", after: { draftHash, via, quotes: [{ quoteId, currency: "AED", totalMinor }] } });
  it("names the earlier total of the same booking only", () => {
    expect(previousTotal([checked("q1", 62_500), checked("q2", 70_000)], check)).toBe(62_500);
    expect(previousTotal([checked("q1", 62_500, "other"), checked("q2", 70_000)], check)).toBeNull();
    expect(previousTotal([checked("q1", 70_000), checked("q2", 70_000)], check)).toBeNull();
    expect(previousTotal([checked("q1", 62_500), checked("l1", 65_000, "h", "pay_link"), checked("q2", 70_000)], check)).toBe(62_500);
    expect(previousTotal([], check)).toBeNull();
  });
  it("adds up cost, and answers nothing rather than half of it", () => {
    const line = (chargedMinor: string, supplierNetAedMinor: string, grossMarginBps: number) => ({ chargedMinor, supplierNetAedMinor, margin: { grossMarginBps, floorBps: 1_500 } });
    expect(costOf([line("30000", "21000", 3_000), line("10000", "9000", 1_000)])).toEqual({ netAedMinor: 30_000, marginBps: 2_500, floorBps: 1_500 });
    expect(costOf([line("30000", "21000", 3_000), { chargedMinor: "10000" }])).toBeNull();
    expect(costOf([])).toBeNull();
  });
  it("words the guests", () => {
    expect(guestsText({ adult: 2, child: 1, infant: 0 }, [])).toBe("2 adults, 1 child");
    expect(guestsText({ vip: 1 }, [{ unitId: "vip", label: "VIP seat" }])).toBe("1 x VIP seat");
    expect(guestsText({}, [])).toBe("No guests yet");
  });
});
