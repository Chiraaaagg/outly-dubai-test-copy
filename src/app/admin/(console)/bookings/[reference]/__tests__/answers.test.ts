import { describe, expect, it } from "vitest";
import { isFinalRefusal, isLast, recordAnswered, recordedText, refundNowText, wholePercent } from "../answers";

const share = { percent: 40, minor: "18000", currency: "AED", recorded: true };

describe("what is due on a failed refund", () => {
  it("the recorded share exactly; without a record only the most it can be", () => {
    expect(refundNowText(share)).toBe("Refund exactly 40%, AED 180.00.");
    expect(refundNowText({ percent: 75, minor: "33750", currency: "AED", recorded: false })).toBe("Refund at most 75%, AED 337.50, and only what TravelDesk returned.");
    expect(refundNowText({ ...share, percent: 0, minor: "0" })).toBe("TravelDesk returns nothing. Refund nothing.");
    expect(refundNowText({ percent: null, minor: null, currency: "AED", recorded: false })).toContain("cannot be read");
    expect(refundNowText(null)).toBeNull();
  });

  it("the record stays readable once the request is closed", () => {
    for (const status of ["refund_pending", "refund_failed", "refunded"]) expect(recordedText(share, status)).toBe("Recorded: TravelDesk returns 40%, AED 180.00 for the client");
    expect(recordedText({ ...share, percent: 0, minor: "0" }, "refused")).toBe("Recorded: TravelDesk returns nothing");
    // Refused by TravelDesk: the booking stands, so no amount.
    expect(recordedText(share, "refused")).toBe("Recorded: TravelDesk returns 40%");
    expect(recordedText({ ...share, recorded: false }, "refunded")).toBeNull();
    expect(recordedText(null, "refunded")).toBeNull();
  });
});

describe("which answer is shown", () => {
  it("only the newest", () => {
    expect(isLast(null, [null])).toBe(false);
    expect(isLast({ turn: 1 }, [null, null])).toBe(true);
    expect(isLast({ turn: 1 }, [{ turn: 2 }, null])).toBe(false);
    expect(isLast({ turn: 3 }, [{ turn: 2 }, { turn: 1 }])).toBe(true);
  });

  it("the focus goes to the answer only after what this dialog sent was saved, or refused for good", () => {
    const sent = {};
    expect(recordAnswered({ ok: true }, sent)).toBe(true);
    expect(recordAnswered({ ok: false, code: "CONFLICT" }, sent)).toBe(true);
    // Opened again after an earlier answer, and left with "Go back".
    expect(recordAnswered({ ok: true }, null)).toBe(false);
    expect(recordAnswered({ ok: false, code: "CONFLICT" }, null)).toBe(false);
    // It can be corrected or sent again, so the dialog stays.
    expect(recordAnswered({ ok: false, code: "VALIDATION_FAILED" }, sent)).toBe(false);
    expect(recordAnswered(null, null)).toBe(false);
  });

  it("a refusal is final when no other value can be saved", () => {
    for (const code of ["CONFLICT", "NOT_FOUND"]) expect(isFinalRefusal({ ok: false, code }), code).toBe(true);
    for (const code of ["VALIDATION_FAILED", "unreachable", "error"]) expect(isFinalRefusal({ ok: false, code }), code).toBe(false);
    expect(isFinalRefusal({ ok: true })).toBe(false);
    expect(isFinalRefusal(null)).toBe(false);
  });
});

describe("the typed percent", () => {
  it("a whole number from 0 to the most, and nothing else", () => {
    expect(["0", "50", "75"].map((t) => wholePercent(t, 75))).toEqual([0, 50, 75]);
    for (const t of ["50.5", "76", "-1", "", "1e1", "abc", "1000"]) expect(wholePercent(t, 75), t).toBeNull();
  });
});
