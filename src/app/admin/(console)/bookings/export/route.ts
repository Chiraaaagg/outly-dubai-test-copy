import type { NextRequest } from "next/server";
import { audit } from "@/server/lib/audit";
import { AppError } from "@/server/lib/errors";
import { requireAdmin } from "@/server/lib/guards";
import { handle } from "@/server/lib/http";
import { enforceRateLimit } from "@/server/lib/rate-limit";
import { BOOKINGS_EXPORT_MAX } from "@/server/staffdesk/after-sale-contracts";
import { bookingsCsv, bookingsFileName } from "@/server/staffdesk/booking-export-csv";
import { readBookingQuery, SEARCH_MIN } from "@/server/staffdesk/booking-list-query";
import { bookingListService } from "@/server/staffdesk/booking-list.service";
import { isFileId } from "@/server/staffdesk/desk-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Its own count: the shared hourly budget of imports and exports is larger. */
const EXPORTS_PER_HOUR = 10;

const refuse = (message: string) => new AppError({ status: 422, code: "VALIDATION_FAILED", message });

/**
 * GET /admin/bookings/export (`desk.approve`): what "All bookings" shows for the same address, as
 * a CSV (doc 34 section 3.5). It sits beside the console pages because only src/app/admin may use
 * the Desk's code; it is a route all the same, so a refusal is JSON with its status, never a page.
 *
 * 92 days and 5,000 rows at most, and always with dates, as the button on the page asks. Otherwise
 * a refusal and no file, never a part of one. An export is a bulk read of client names: its audit
 * row is written before the file leaves, and says that there was a search, never what was typed.
 */
export const GET = handle(async (req: NextRequest) => {
  const { actor } = await requireAdmin(req, "desk.approve");
  const { filters, span } = readBookingQuery(req.nextUrl.searchParams);
  if (!filters) throw refuse(span.problem ?? `Type at least ${SEARCH_MIN} characters.`);
  if (filters.from === null) throw refuse("Narrow the dates to download.");
  await enforceRateLimit({ key: `bookings.export:${actor.id}`, limit: EXPORTS_PER_HOUR, windowSeconds: 3600 });

  const { rows, total } = await bookingListService.exportRows(actor, filters);
  if (total > BOOKINGS_EXPORT_MAX) throw refuse("Narrow the dates to download.");

  const { from, to, state, source, soldBy, noPickupTime, q } = filters;
  // The seller comes from the address: anything but an id is somebody's typing, and stays out of the log.
  const seller = soldBy && isFileId(soldBy) ? soldBy : null;
  await audit(actor, "bookings.exported", { type: "bookings", id: "export" }, { after: { filters: { from, to, state, source, soldBy: seller, noPickupTime, searched: q !== "" }, rows: rows.length } });

  return new Response(bookingsCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${bookingsFileName(from, to)}"`,
      "cache-control": "no-store",
    },
  });
});
