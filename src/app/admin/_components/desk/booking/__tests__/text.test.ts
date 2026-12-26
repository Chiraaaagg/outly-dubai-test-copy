import { describe, expect, it, vi } from "vitest";
import type { DeskOfferDetail } from "@/server/staffdesk/contracts";
import { countdownMark } from "../use-clock";
import { groupOffers } from "../activity-step";
import { cancelThenMove } from "../dialogs";
import { agesFrom, lineFor, messageWithLink, messageWithoutLink, namedSlots, optionKey, startUnits, termsOf, ticketToPrint, waChat, withAges } from "../text";
import { FILE_ID, viewOf } from "./_view";

const actions = vi.hoisted(() => ({ cancelPayment: vi.fn(), moveToManual: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/admin/_actions/desk", () => ({ ...actions, colleagues: vi.fn(), handOver: vi.fn(), getOffer: vi.fn(), searchOffers: vi.fn(), deskStatus: vi.fn(), updateDraft: vi.fn(), withdrawApproval: vi.fn() }));

const offer = (over: Partial<DeskOfferDetail> = {}): DeskOfferDetail => ({
  productId: "p1",
  variantId: "std",
  mappingId: "m1",
  supplierCode: "example",
  title: "Example Desert Drive",
  option: "Standard",
  kind: "live",
  bookable: true,
  reason: null,
  fromMinor: 25_000,
  units: [
    { unitId: "adult", label: "Adult", min: 1, max: 10, agesNeeded: false },
    { unitId: "child", label: "Child", min: 0, max: 5, agesNeeded: true },
  ],
  openDated: false,
  pickupRequired: false,
  firstDate: "2026-12-24",
  lastDate: "2027-03-01",
  ...over,
});

describe("draft edits", () => {
  it("starts with two of the first guest kind, and keeps the guests of the option before", () => {
    expect(startUnits(offer().units)).toEqual({ adult: 2, child: 0 });
    expect(startUnits(offer().units, { adult: 4, child: 1 })).toEqual({ adult: 4, child: 1 });
    expect(startUnits(offer().units, { adult: 40 })).toEqual({ adult: 10, child: 0 });
  });

  it("a new option keeps a date that is still sold, never the time or the hotel", () => {
    const line = lineFor(offer(), { serviceDate: "2026-12-26", units: { adult: 3 } });
    expect(line).toMatchObject({ serviceDate: "2026-12-26", slotRef: null, pickup: null, units: { adult: 3, child: 0 } });
    expect(lineFor(offer(), { serviceDate: "2026-12-23", units: {} }).serviceDate).toBeNull();
  });

  it("option codes repeat between activities, so an option needs both ids", () => {
    expect(optionKey({ productId: "p1", variantId: "std" })).not.toBe(optionKey({ productId: "p2", variantId: "std" }));
  });

  it("sends ages only when every guest has one", () => {
    expect(agesFrom(["5", ""], 2)).toBeNull();
    expect(agesFrom(["5", "0"], 2)).toEqual([5, 0]);
    expect(agesFrom(["5", "200"], 2)).toBeNull();
    expect(agesFrom([], 0)).toBeNull();
    const line = withAges(lineFor(offer(), null), "child", [5]);
    expect(line.ages).toEqual({ child: [5] });
    expect("ages" in withAges(line, "child", null)).toBe(false);
  });

  it("puts what can be booked first and one row per activity", () => {
    const rows = [offer({ productId: "p0", bookable: false, reason: "Not linked yet." }), offer(), offer({ variantId: "vip", option: "VIP" })];
    expect(groupOffers(rows).map((g) => [g.productId, g.offers.length])).toEqual([["p1", 2], ["p0", 1]]);
  });

  it("two start times that read the same can both be chosen", () => {
    expect(namedSlots([{ label: "10:00" }, { label: "10:00" }, { label: "12:00" }]).map((s) => s.name)).toEqual(["10:00", "10:00 (2)", "12:00"]);
  });
});

describe("words", () => {
  it("terms: strict when it cannot be cancelled", () => {
    expect(termsOf({ freeCancellationUntil: "2026-12-25T10:00:00.000Z", nonRefundableAfterConfirm: false })).toEqual({ text: "Free cancellation until Fri 25 Dec, 14:00", strict: false });
    expect(termsOf({ freeCancellationUntil: null, nonRefundableAfterConfirm: false }).strict).toBe(true);
    expect(termsOf({ freeCancellationUntil: "2026-12-25T10:00:00.000Z", nonRefundableAfterConfirm: true }).strict).toBe(true);
  });

  it("terms with partial refund steps (doc 32): each deadline, and never the warning tone", () => {
    const refundSteps = {
      v: 1 as const,
      basis: "slot_start" as const,
      startUtc: "2026-12-28T10:00:00.000Z",
      steps: [
        { percent: 75, moreThanHours: 48, untilUtc: "2026-12-26T10:00:00.000Z" },
        { percent: 50, moreThanHours: 24, untilUtc: "2026-12-27T10:00:00.000Z" },
      ],
    };
    expect(termsOf({ freeCancellationUntil: "2026-12-25T10:00:00.000Z", nonRefundableAfterConfirm: false, refundSteps })).toEqual({
      text: "Free until Fri 25 Dec, 14:00. Then up to 75% back until Sat 26 Dec, 14:00, then up to 50% back until Sun 27 Dec, 14:00. No refund after.",
      strict: false,
    });
    expect(termsOf({ freeCancellationUntil: null, nonRefundableAfterConfirm: false, refundSteps })).toEqual({
      text: "Up to 75% back until Sat 26 Dec, 14:00, then up to 50% back until Sun 27 Dec, 14:00. No refund after.",
      strict: false,
    });
    expect(termsOf({ freeCancellationUntil: null, nonRefundableAfterConfirm: true })).toEqual({ text: "Cannot be cancelled after issue", strict: true });
  });

  it("the copied message carries the link once; the shown one never", () => {
    const url = "https://outlyy.example.test/pay#t";
    expect(messageWithLink("Hi", url)).toBe(`Hi\n${url}`);
    expect(messageWithLink(`Hi\n${url}`, url)).toBe(`Hi\n${url}`);
    expect(messageWithoutLink(`Hi\n${url}`, url)).toBe("Hi");
    expect(waChat("+971 50 000 0177")).toBe("https://wa.me/971500000177");
  });

  it("prints the ticket, never the invoice", () => {
    expect(ticketToPrint(viewOf("ticket_ready"))?.id).toBe("tic");
    expect(ticketToPrint(viewOf("draft"))).toBeNull();
  });

  it("speaks a countdown at 2 minutes, 1 minute and the end", () => {
    expect([121_000, 120_000, 60_000, 0].map(countdownMark)).toEqual([3, 2, 1, 0]);
  });
});

describe("client cannot pay by card", () => {
  it("moves only after the payment page is closed for certain", async () => {
    actions.moveToManual.mockResolvedValue({ ok: true, data: undefined });
    actions.cancelPayment.mockResolvedValueOnce({ ok: true, data: { result: "closing" } });
    expect(await cancelThenMove(FILE_ID, "Wants to pay cash", true)).toMatchObject({ ok: false, code: "payment_unsettled" });
    actions.cancelPayment.mockResolvedValueOnce({ ok: false, code: "cancel_too_late", message: "Too late." });
    expect(await cancelThenMove(FILE_ID, "Wants to pay cash", true)).toMatchObject({ ok: false, code: "cancel_too_late" });
    expect(actions.moveToManual).not.toHaveBeenCalled();
    actions.cancelPayment.mockResolvedValueOnce({ ok: true, data: { result: "cancelled" } });
    expect(await cancelThenMove(FILE_ID, "Wants to pay cash", true)).toMatchObject({ ok: true });
    expect(actions.moveToManual.mock.calls).toEqual([[FILE_ID, "Wants to pay cash"]]);
  });
});
