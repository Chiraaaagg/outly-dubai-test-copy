import { DUBAI_UTC_OFFSET_MS } from "@/lib/utils";
import { UTF8_BOM, csvText, plainAmount } from "../domain/fiscal-export-csv";
import { BOOKING_SOURCES, type BookingExportRow } from "./after-sale-contracts";

/**
 * The bookings file for managers (doc 34 section 3.5): one row per booked activity, as
 * "All bookings" shows them. Of the phone only the last four digits; no email, cost or note.
 * The formula guard, the quoting and the byte mark are those of the fiscal export.
 *
 * Pure: no I/O, no env, no clock.
 */

export const BOOKING_EXPORT_COLUMNS = [
  "Booking reference",
  "Source",
  "Travel date",
  "Start time",
  "Pickup time",
  "Pickup hotel",
  "Activity",
  "Option",
  "Guests",
  "Client name",
  "Phone",
  "State",
  "Sale amount",
  "Currency",
  "Paid at (Dubai time)",
  "Sold by",
  "Operator booking number",
] as const;

/** "2026-12-25 14:05" in Dubai. */
const dubaiMinute = (iso: string): string => new Date(Date.parse(iso) + DUBAI_UTC_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");

const lineOf = (b: BookingExportRow): string[] => [
  b.reference,
  BOOKING_SOURCES[b.source],
  b.travelDate,
  b.startTime ?? (b.openDated ? "Any time" : ""),
  b.pickup?.time ?? "",
  b.pickup?.hotel ?? "",
  b.title,
  b.option ?? "",
  b.guests,
  b.clientName,
  b.phoneLast4 ? `ends ${b.phoneLast4}` : "",
  b.state.text,
  plainAmount(BigInt(b.saleMinor)),
  b.currency,
  b.paidAt ? dubaiMinute(b.paidAt) : "",
  b.soldBy ?? "",
  b.operatorReference ?? "",
];

export function bookingsCsv(rows: readonly BookingExportRow[]): string {
  return `${UTF8_BOM}${[BOOKING_EXPORT_COLUMNS, ...rows.map(lineOf)].map((r) => r.map(csvText).join(",")).join("\r\n")}\r\n`;
}

/** "OUTLYY-bookings-2026-12-01-to-2026-12-25.csv", or "OUTLYY-bookings-any-date.csv" for a search over every date. */
export function bookingsFileName(from: string | null, to: string | null): string {
  return `OUTLYY-bookings-${from && to ? `${from}-to-${to}` : "any-date"}.csv`;
}
