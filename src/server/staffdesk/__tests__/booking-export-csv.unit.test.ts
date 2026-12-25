import { describe, expect, it } from "vitest";
import type { BookingExportRow } from "../after-sale-contracts";
import { bookingsCsv, bookingsFileName } from "../booking-export-csv";

/** The bookings file: its columns in their order, the formula guard, and nothing private. Synthetic data only. */

const row = (over: Partial<BookingExportRow> = {}): BookingExportRow => ({
  orderId: "00000000-0000-7000-8000-0000000000b1",
  orderItemId: "00000000-0000-7000-8000-0000000000d1",
  reference: "OUT-000001",
  source: "desk",
  soldBy: "Test Agent",
  travelDate: "2026-12-26",
  startTime: "15:00",
  openDated: false,
  pickup: { hotel: "Test Hotel", time: "14:10" },
  clientName: "Test Client",
  title: "Test activity",
  option: "Standard",
  guests: "2 adults, 1 child",
  state: { text: "Confirmed", tone: "success" },
  phoneLast4: "0177",
  saleMinor: 123_450,
  currency: "AED",
  // 20:30 UTC is the next day in Dubai.
  paidAt: "2026-12-24T20:30:00.000Z",
  operatorReference: "TD-1",
  ...over,
});
const lines = (csv: string) => csv.split("\r\n");

describe("bookingsCsv", () => {
  it("has the approved columns, in their order, behind a byte mark", () => {
    const [head, first, end] = lines(bookingsCsv([row()]));
    expect(head).toBe("\uFEFFBooking reference,Source,Travel date,Start time,Pickup time,Pickup hotel,Activity,Option,Guests,Client name,Phone,State,Sale amount,Currency,Paid at (Dubai time),Sold by,Operator booking number");
    expect(first).toBe('OUT-000001,Desk,2026-12-26,15:00,14:10,Test Hotel,Test activity,Standard,"2 adults, 1 child",Test Client,ends 0177,Confirmed,1234.50,AED,2026-12-25 00:30,Test Agent,TD-1');
    expect(end).toBe("");
  });

  it("leaves unknown cells empty and says when there is no start time", () => {
    const [, first] = lines(bookingsCsv([row({ source: "website", soldBy: null, startTime: null, openDated: true, pickup: null, option: null, guests: "2 adults", phoneLast4: "", paidAt: null, operatorReference: null, saleMinor: 5_600_000, currency: "INR" })]));
    expect(first).toBe("OUT-000001,Website,2026-12-26,Any time,,,Test activity,,2 adults,Test Client,,Confirmed,56000.00,INR,,,");
    expect(lines(bookingsCsv([row({ startTime: null })]))[1]).toContain("2026-12-26,,14:10");
  });

  it("guards every text a person or a supplier typed against formulas", () => {
    const evil = '=HYPERLINK("http://example.test","x")';
    const csv = bookingsCsv([row({ clientName: evil, title: "+1", option: "-1", guests: "@x", soldBy: "\tx", operatorReference: "=1", pickup: { hotel: "=2", time: null } })]);
    expect(csv).toContain(`"'=HYPERLINK(""http://example.test"",""x"")"`);
    expect(lines(csv)[1]).not.toMatch(/(^|,)"?[=+\-@\t]/);
  });

  it("writes only the columns, whatever else a row carries", () => {
    const extra = { ...row(), leadEmail: "client@example.test", phone: "+447700900177", netCostAed: 30_000, note: "secret note" };
    expect(bookingsCsv([extra])).not.toMatch(/example\.test|447700|30000|300\.00|secret/);
  });
});

it("names the file by its dates", () => {
  expect(bookingsFileName("2026-12-01", "2026-12-25")).toBe("OUTLYY-bookings-2026-12-01-to-2026-12-25.csv");
  expect(bookingsFileName(null, null)).toBe("OUTLYY-bookings-any-date.csv");
});
