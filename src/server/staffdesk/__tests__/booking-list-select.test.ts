import { describe, expect, it } from "vitest";
import { BOOKING_EXPORT_SELECT, BOOKING_ROW_SELECT } from "../booking-list.service";

/** What the list and the file may never read from the database. */

function columns(select: object): string[] {
  return Object.entries(select).flatMap(([key, v]) => (v && typeof v === "object" && "select" in v ? [key, ...columns(v.select as object)] : [key]));
}

describe("columns of All bookings", () => {
  it("hold no supplier cost, margin, floor, wallet or email", () => {
    for (const select of [BOOKING_ROW_SELECT, BOOKING_EXPORT_SELECT]) {
      const read = columns(select);
      expect(read).toContain("leadPhone");
      expect(read.filter((c) => /net|margin|cost|floor|wallet|email/i.test(c))).toEqual([]);
    }
  });

  it("read the amount and the operator's number for the file only", () => {
    expect(columns(BOOKING_ROW_SELECT)).not.toEqual(expect.arrayContaining(["chargedAmountMinor"]));
    expect(columns(BOOKING_ROW_SELECT)).not.toEqual(expect.arrayContaining(["supplierBookingId"]));
    expect(columns(BOOKING_EXPORT_SELECT)).toEqual(expect.arrayContaining(["chargedAmountMinor", "supplierBookingId", "paidAt"]));
  });
});
