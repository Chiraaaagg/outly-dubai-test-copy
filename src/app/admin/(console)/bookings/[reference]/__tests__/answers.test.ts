import { describe, expect, it } from "vitest";
import { isLast, justRecorded, recordedText, refundNowText } from "../answers";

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

  it("the focus goes to the answer only after what this dialog sent was saved", () => {
    const sent = {};
    expect(justRecorded({ ok: true }, sent)).toBe(true);
    // Opened again after an earlier record, and left with "Go back".
    expect(justRecorded({ ok: true }, null)).toBe(false);
    expect(justRecorded({ ok: false }, sent)).toBe(false);
    expect(justRecorded(null, null)).toBe(false);
  });
});
