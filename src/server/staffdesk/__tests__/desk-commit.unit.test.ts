import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { aedValueOf } from "../aed-value";
import type { RefundSteps } from "@/lib/refund-steps";
import type { DeskDraft } from "../contracts";
import { commonRefundSteps, deskTermsOf, diffDeskTerms, draftHashOf, knownFunds, needsApproval, sameDeskTerms, type DeskQuoteFacts, type DeskTerms } from "../desk-commit";

/** The pure half of the Desk commit (doc 31 §2.18: Approval limit, INR value, No staff codes). Synthetic amounts. */

const LIMIT = { approvalFromTotalAedMinor: 250_000 };

describe("the approval limit", () => {
  it.each([
    [249_999, false],
    [250_000, true],
    [250_001, true],
  ])("%i fils needs a manager: %s", (total, expected) => {
    expect(needsApproval(total, LIMIT)).toBe(expected);
    expect(needsApproval(BigInt(total), LIMIT)).toBe(expected);
  });
});

describe("the wallet balance the Desk trusts", () => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const read = (at: string, minor: unknown = "15000") => knownFunds({ fundsMinor: null, lastFunds: { minor, at } }, now);

  it("is the last one read, for an hour", () => {
    expect(read("2026-12-23T11:45:00.000Z")).toBe(15_000n);
    expect(read("2026-12-23T11:00:00.000Z")).toBe(15_000n);
    expect(read("2026-12-23T10:59:59.999Z")).toBeNull();
  });

  it("is unknown when it was never read or cannot be read", () => {
    for (const stored of [null, undefined, {}, { fundsMinor: "15000" }, { lastFunds: null }]) expect(knownFunds(stored, now)).toBeNull();
    expect(read("not a date")).toBeNull();
    expect(read("2026-12-23T11:45:00.000Z", 15_000)).toBeNull();
    expect(read("2026-12-23T11:45:00.000Z", "15.5")).toBeNull();
  });
});

describe("the AED value of a sale", () => {
  const inr = (totalMinor: bigint, authoredAedMinor: bigint, inrPerAed: string | null = "25.00") => aedValueOf({ currency: "INR", totalMinor, authoredAedMinor, inrPerAed });

  it("is the total itself in AED, with or without a rate", () => {
    expect(aedValueOf({ currency: "AED", totalMinor: 62_500n, authoredAedMinor: 1n, inrPerAed: null })).toEqual({ ok: true, aedMinor: 62_500n });
  });

  it("takes the higher of the website price and the converted total in INR", () => {
    // 62,500.00 rupees at 25.00 is AED 2,500.00.
    expect(inr(6_250_000n, 240_000n)).toEqual({ ok: true, aedMinor: 250_000n });
    expect(inr(6_250_000n, 260_000n)).toEqual({ ok: true, aedMinor: 260_000n });
  });

  it("rounds up, so a sale just over the limit is never read as just under it", () => {
    expect(inr(6_249_975n, 0n)).toEqual({ ok: true, aedMinor: 249_999n });
    expect(inr(6_249_976n, 0n)).toEqual({ ok: true, aedMinor: 250_000n });
    expect(inr(100n, 0n, "24.1")).toEqual({ ok: true, aedMinor: 5n });
  });

  it("needs approval at AED 2,500 by either figure", () => {
    const needs = (v: ReturnType<typeof aedValueOf>) => v.ok && needsApproval(v.aedMinor, LIMIT);
    expect(needs(inr(6_249_975n, 249_999n))).toBe(false);
    expect(needs(inr(6_250_000n, 249_999n))).toBe(true);
    expect(needs(inr(6_000_000n, 250_000n))).toBe(true);
  });

  it.each([null, "", "0", "0.00", "-25", "25.123", "25,00", "abc"])("has no value with the rate %j", (rate) => {
    expect(inr(6_250_000n, 240_000n, rate)).toEqual({ ok: false, reason: "fx_missing" });
  });
});

describe("the draft hash", () => {
  const draft = (over: object = {}): DeskDraft => ({
    lines: [{ productId: "p", variantId: "v", mappingId: "m", serviceDate: "2030-01-15", slotRef: "s@15:00", units: { adult: 2 }, pickup: { hotelRef: "h1", hotelName: "zz hotel" }, ...over }],
  });
  const base = draftHashOf(draft());

  it("ignores what is not a choice: key order, zero units, empty ages, the hotel's name", () => {
    expect(draftHashOf(draft({ units: { child: 0, adult: 2 }, ages: { child: [] }, pickup: { hotelName: "zz renamed", hotelRef: "h1" } }))).toBe(base);
  });

  it.each([
    ["date", { serviceDate: "2030-01-16" }],
    ["start", { slotRef: "s@16:00" }],
    ["guests", { units: { adult: 3 } }],
    ["ages", { ages: { child: [5] } }],
    ["hotel", { pickup: { hotelRef: "h2", hotelName: "zz hotel" } }],
    ["no hotel", { pickup: null }],
    ["option", { variantId: "w" }],
    ["supplier offer", { mappingId: "n" }],
  ])("changes with the %s", (_name, over) => {
    expect(draftHashOf(draft(over))).not.toBe(base);
  });
});

describe("comparing the terms", () => {
  const facts = {
    currency: "AED",
    totalMinor: 260_000n,
    netAedMinor: 111_111n,
    lines: [
      {
        serviceDate: "2030-01-15",
        slotRef: "zz-slot@15:00",
        units: { adult: 2, child: 0 },
        approvedOfferHash: "zz-hash",
        freeCancellationUntilUtc: "2030-01-14T11:00:00.000Z",
        nonRefundableAfterConfirm: false,
        pickup: { hotelRef: "h1", hotelName: "zz hotel" },
      },
    ],
  } as unknown as DeskQuoteFacts;
  const terms = deskTermsOf(facts);
  const changed = (over: object, head: object = {}): DeskTerms => ({ ...terms, ...head, lines: [{ ...terms.lines[0], ...over }] });

  it("holds plain JSON, no cost and no hotel name", () => {
    const text = JSON.stringify(terms);
    expect(JSON.parse(text)).toEqual(terms);
    expect(text).not.toContain("111111");
    expect(text).not.toContain("zz hotel");
  });

  it("finds no change after a database round trip, or when only the supplier's slot id moved", () => {
    expect(sameDeskTerms(JSON.parse(JSON.stringify(terms)), terms)).toBe(true);
    expect(sameDeskTerms({ ...terms, summary: { activity: "zz" } } as unknown as DeskTerms, terms)).toBe(true);
    const line = facts.lines[0];
    expect(sameDeskTerms(terms, deskTermsOf({ ...facts, lines: [{ ...line, slotRef: "zz-other@15:00", units: { adult: 2 } }] }))).toBe(true);
  });

  it.each([
    ["total", changed({}, { totalMinor: 255_000 }), "AED 2,600", "AED 2,550"],
    ["seats", changed({ party: { adult: 3 } }), "2 guests", "3 guests"],
    ["slot", changed({ start: "15:30" }), "Tue 15 Jan, 15:00", "Tue 15 Jan, 15:30"],
    ["terms", changed({ termsHash: "zz-new" }), "As before", "Changed"],
    ["cancellation", changed({ freeCancellationUntil: null, nonRefundableAfterConfirm: true }), "Free until Mon 14 Jan, 15:00", "No refund after booking"],
    ["pickup", changed({ pickupHotelRef: null }), "Hotel pickup", "No pickup"],
  ] as const)("names a changed %s", (field, after, from, to) => {
    expect(diffDeskTerms(terms, after)).toEqual([{ field, from, to }]);
  });

  describe("partial refund steps (doc 32)", () => {
    const START = "2030-01-15T11:00:00.000Z";
    const step = (percent: number, moreThanHours: number) => ({ percent, moreThanHours, untilUtc: new Date(Date.parse(START) - moreThanHours * 3_600_000).toISOString() });
    const of = (...steps: RefundSteps["steps"]): RefundSteps => ({ v: 1, basis: "slot_start", startUtc: START, steps });
    const two = of(step(75, 18), step(50, 12));
    const FREE = "Free until Mon 14 Jan, 15:00";

    it("are in the terms only when the line has them, so older terms still compare as equal", () => {
      expect(terms.lines[0]).not.toHaveProperty("refundSteps");
      const sold = deskTermsOf({ ...facts, lines: [{ ...facts.lines[0], refundSteps: two }] });
      expect(sold.lines[0].refundSteps).toEqual(two);
      expect(sameDeskTerms(JSON.parse(JSON.stringify(sold)), sold)).toBe(true);
      // The steps on top of the same free window are better for the client; without them it is worse.
      expect(sameDeskTerms(terms, sold)).toBe(true);
      expect(sameDeskTerms(sold, terms)).toBe(false);
    });

    it("a worse step is a changed cancellation, in the words of the payment page", () => {
      const before = changed({ refundSteps: two });
      const text = `${FREE}, then up to 75% back until Mon 14 Jan, 21:00, then up to 50% back until Tue 15 Jan, 03:00`;
      expect(diffDeskTerms(before, terms)).toEqual([{ field: "cancellation", from: text, to: FREE }]);
      expect(diffDeskTerms(before, changed({ refundSteps: of(step(70, 18), step(50, 12)) }))).toEqual([{ field: "cancellation", from: text, to: text.replace("75%", "70%") }]);
      for (const worse of [of(step(75, 19), step(50, 12)), of(step(75, 18), step(50, 13)), of(step(75, 18)), of(step(50, 12)), of(step(74, 18), step(73, 1))]) {
        expect(diffDeskTerms(before, changed({ refundSteps: worse })), JSON.stringify(worse.steps)).toMatchObject([{ field: "cancellation" }]);
      }
    });

    it("terms that give back as much or more at every moment are no change", () => {
      const before = changed({ refundSteps: two });
      for (const better of [
        { refundSteps: of(step(75, 18), step(50, 6)) },
        { refundSteps: of(step(80, 18), step(50, 12)) },
        { refundSteps: of(step(75, 12)) },
        { freeCancellationUntil: two.steps[1].untilUtc },
      ]) {
        expect(diffDeskTerms(before, changed(better)), JSON.stringify(better)).toEqual([]);
      }
      const strict = changed({ freeCancellationUntil: null, nonRefundableAfterConfirm: true });
      expect(sameDeskTerms(strict, terms)).toBe(true);
      expect(sameDeskTerms(strict, before)).toBe(true);
    });

    it("better refund terms never hide another change", () => {
      const better = { refundSteps: two };
      expect(diffDeskTerms(terms, changed(better, { totalMinor: 255_000 })).map((c) => c.field)).toEqual(["total"]);
      for (const [field, over] of [["seats", { party: { adult: 3 } }], ["slot", { serviceDate: "2030-01-16" }], ["terms", { termsHash: "zz-new" }], ["pickup", { pickupHotelRef: "h2" }]] as const) {
        expect(diffDeskTerms(terms, changed({ ...better, ...over })).map((c) => c.field)).toEqual([field]);
      }
    });

    it("a promise that ended or was removed stays a change", () => {
      const before = changed({ refundSteps: two });
      // The free window ended between the message and the press.
      expect(sameDeskTerms(before, changed({ freeCancellationUntil: null, refundSteps: two }))).toBe(false);
      // A line that cannot be cancelled offers nothing, whatever else it carries.
      expect(sameDeskTerms(before, changed({ refundSteps: two, nonRefundableAfterConfirm: true }))).toBe(false);
    });

    it("no free window with steps open is not \"No refund after booking\"", () => {
      const after = changed({ freeCancellationUntil: null, refundSteps: of(step(50, 12)) });
      expect(diffDeskTerms(terms, after)).toEqual([{ field: "cancellation", from: FREE, to: "Up to 50% back until Tue 15 Jan, 03:00" }]);
    });

    it("several lines state their steps only when all lines have the same", () => {
      expect(commonRefundSteps([two])).toBe(two);
      expect(commonRefundSteps([two, of(step(75, 18), step(50, 12))])).toBe(two);
      expect(commonRefundSteps([two, of(step(75, 18))])).toBeNull();
      expect(commonRefundSteps([two, null])).toBeNull();
      expect(commonRefundSteps([undefined, null])).toBeNull();
    });
  });

  it("never reads an empty or missing snapshot as equal", () => {
    expect(sameDeskTerms({} as DeskTerms, terms)).toBe(false);
    expect(sameDeskTerms(null as unknown as DeskTerms, terms)).toBe(false);
  });
});

describe("rules on the source", () => {
  const root = path.join(process.cwd(), "src/server/staffdesk");
  const sources = readdirSync(root)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => ({ file: f, text: readFileSync(path.join(root, f), "utf8") }));

  it("asks for an authenticator code only to close an order and to change the limits", () => {
    expect(sources.filter((s) => s.text.includes("requireFreshTotp")).map((s) => s.file).sort()).toEqual(["desk-checkout.service.ts", "desk-limits.ts"]);
    expect(sources.filter((s) => /import[^;]*verifyStepUp/.test(s.text))).toEqual([]);
  });

  it("knows one kind of client", () => {
    expect(sources.filter((s) => /walk-?\s?in\b|whatsapp client/i.test(s.text)).map((s) => s.file)).toEqual([]);
  });

  it("never starts the website's checkout", () => {
    expect(sources.filter((s) => s.text.includes("checkoutService.start")).map((s) => s.file)).toEqual([]);
  });
});
