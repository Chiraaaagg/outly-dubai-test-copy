import { describe, expect, it } from "vitest";
import { isFinalRefusal, isLast, percentToShow, recordAnswered, recordedText, refundNowText, stillTrue, wholePercent, type RequestState } from "../answers";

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
    for (const code of ["VALIDATION_FAILED", "UNAVAILABLE", "unreachable", "error"]) expect(isFinalRefusal({ ok: false, code }), code).toBe(false);
    expect(isFinalRefusal({ ok: true })).toBe(false);
    expect(isFinalRefusal(null)).toBe(false);
  });
});

describe("how long a saved answer stands", () => {
  const at = (status: string, returned: number | null): RequestState => ({ status, returned });
  const recorded40 = { statuses: ["requested", "refund_failed", "refund_pending", "refunded"], returned: 40 };
  const startsByItself = { statuses: ["requested"], returned: 40 };

  it("it waits for the page to show what it names, and then stays with it", () => {
    expect(stillTrue([at("requested", null)], recorded40)).toBe(true);
    expect(stillTrue([at("requested", null), at("requested", 40)], recorded40)).toBe(true);
    expect(stillTrue([at("requested", 40)], startsByItself)).toBe(true);
    expect(stillTrue([at("requested", 40), at("refused", 40)], { statuses: ["refused"] })).toBe(true);
    // A 0 recorded again closes the request at once.
    expect(stillTrue([at("refund_failed", 0), at("refused", 0)], { statuses: ["requested", "refund_failed", "refused"], returned: 0 })).toBe(true);
  });

  it("another tab's record takes it away for good, also when it is the share from before or lands before the refresh", () => {
    expect(stillTrue([at("requested", null), at("requested", 40), at("requested", 60)], recorded40)).toBe(false);
    expect(stillTrue([at("requested", 60), at("requested", 40), at("requested", 60)], recorded40)).toBe(false);
    expect(stillTrue([at("requested", 60), at("requested", 40), at("requested", 60), at("requested", 40)], recorded40)).toBe(false);
    expect(stillTrue([at("requested", null), at("requested", 60)], recorded40)).toBe(false);
  });

  it("it goes once the request has moved on: closed with no refund, refund started, or gone", () => {
    expect(stillTrue([at("requested", null), at("requested", 40), at("refused", 0)], recorded40)).toBe(false);
    expect(stillTrue([at("requested", 40), at("refund_pending", 40)], startsByItself)).toBe(false);
    expect(stillTrue([at("requested", 40), at("refunded", 40)], startsByItself)).toBe(false);
    expect(stillTrue([at("requested", 40), null], startsByItself)).toBe(false);
  });
});

describe("the percent field after a save or a refresh", () => {
  /** The field through a row of page updates, as the form's effect does it. */
  const after = (typed: string, first: string, steps: { recorded: string; saved?: boolean }[]) => {
    let value = typed;
    let shown = first;
    for (const { recorded, saved = false } of steps) {
      value = percentToShow({ value, shown, recorded, saved });
      shown = recorded;
    }
    return { value, typed: value !== shown };
  };

  it("untouched it follows the record, typed it stays", () => {
    expect(after("40", "40", [{ recorded: "50" }])).toEqual({ value: "50", typed: false });
    expect(after("30", "40", [{ recorded: "50" }])).toEqual({ value: "30", typed: true });
  });

  it("'07' saved as 7 ends as 7, whichever comes first, and does not count as typed", () => {
    for (const steps of [
      [{ recorded: "7", saved: true }],
      [{ recorded: "", saved: true }, { recorded: "7" }],
      [{ recorded: "7" }, { recorded: "7", saved: true }],
    ]) expect(after("07", "", steps)).toEqual({ value: "7", typed: false });
  });

  it("a colleague's record between the save and the refresh wins, also when it is the value from before", () => {
    for (const theirs of ["50", "40"]) {
      for (const steps of [
        [{ recorded: theirs, saved: true }],
        [{ recorded: "40", saved: true }, { recorded: theirs }],
        [{ recorded: theirs }, { recorded: theirs, saved: true }],
      ]) expect(after("07", "40", steps), theirs).toEqual({ value: theirs, typed: false });
    }
  });
});

describe("the typed percent", () => {
  it("a whole number from 0 to the most, and nothing else", () => {
    expect(["0", "50", "75"].map((t) => wholePercent(t, 75))).toEqual([0, 50, 75]);
    for (const t of ["50.5", "76", "-1", "", "1e1", "abc", "1000"]) expect(wholePercent(t, 75), t).toBeNull();
  });
});
