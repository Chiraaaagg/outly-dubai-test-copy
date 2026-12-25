import { redirect } from "next/navigation";
import { BookingCounts } from "@/app/admin/_components/bookings/booking-counts";
import { BookingFilterForm } from "@/app/admin/_components/bookings/booking-filters";
import { BookingRows } from "@/app/admin/_components/bookings/booking-rows";
import { BookingsFailed } from "@/app/admin/_components/bookings/bookings-failed";
import { csvBlocked } from "@/app/admin/_components/bookings/csv-file";
import { DownloadCsv } from "@/app/admin/_components/bookings/download-csv";
import { PrintList } from "@/app/admin/_components/bookings/print-list";
import { fmtKey } from "@/app/admin/_components/desk/format";
import { PageHeader, Pagination } from "@/app/admin/_components/ui";
import { requirePage } from "@/app/admin/_lib/guard";
import { EmptyState } from "@/components/ui/empty-state";
import { Alert } from "@/components/ui/primitives";
import { hasPermission } from "@/server/lib/actor";
import { isAppError } from "@/server/lib/errors";
import { log } from "@/server/lib/logger";
import { BOOKINGS_MAX_PAGES } from "@/server/staffdesk/after-sale-contracts";
import { BOOKINGS_EXPORT_PATH, bookingsHref, isDayView, readBookingQuery, type BookingQuery, type BookingSpan } from "@/server/staffdesk/booking-list-query";
import { bookingListService } from "@/server/staffdesk/booking-list.service";

/**
 * /admin/bookings/all: every booking, by name, phone, reference or travel date (doc 34 §3.1).
 *
 * People with `desk.approve` or `tickets.view` see all; an agent with `desk.use` sees their own Desk
 * bookings. The service decides both. A failed read keeps the filters on the page.
 */
export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

export default async function AllBookingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { actor } = await requirePage();
  let scope: "all" | "own";
  try {
    scope = bookingListService.scope(actor);
  } catch (e) {
    if (isAppError(e) && e.code === "FORBIDDEN") redirect("/admin?denied=desk.use");
    throw e;
  }
  const seesAll = scope === "all";
  const { query: q, span, tooShort, filters } = readBookingQuery(await searchParams);
  const [list, counts, sellers] = await Promise.all([
    filters ? read("list", bookingListService.list(actor, filters)) : null,
    seesAll ? read("counts", bookingListService.counts(actor)) : null,
    seesAll ? read("sellers", bookingListService.sellers(actor)) : null,
  ]);

  const found = list?.ok ? list.data : null;
  const day = isDayView(span);
  const empty = found && found.total === 0 ? emptyWords(q, span, seesAll) : null;
  const most = found ? found.pageSize * BOOKINGS_MAX_PAGES : 0;
  const first = found ? (found.page - 1) * found.pageSize + 1 : 0;
  const csvHref = bookingsHref({ ...q, page: 1 }, BOOKINGS_EXPORT_PATH);
  const csv = found && hasPermission(actor, "desk.approve") ? <DownloadCsv key={csvHref} href={csvHref} blocked={csvBlocked(found.total, span.from !== null)} /> : null;

  return (
    <>
      <PageHeader
        title={seesAll ? "All bookings" : "My bookings"}
        sub={<span className="print:hidden">Search by name, phone or reference, or pick a travel date.</span>}
        actions={day && found && found.total > 0 ? <PrintList /> : null}
      />
      <BookingFilterForm q={q} span={span} tooShort={tooShort} sellers={seesAll ? (sellers?.ok ? sellers.data : []) : null} csv={csv} />
      {counts?.ok && counts.data ? <BookingCounts counts={counts.data} queues={hasPermission(actor, "orders.view_all")} /> : null}
      <p role="status" className="sr-only">
        {found ? (empty ? empty.title : `${found.total} ${found.total === 1 ? "booking" : "bookings"} found`) : ""}
      </p>
      {span.ignored && found ? <p className="mb-3 text-sm text-ink-700">Showing every date for this search.</p> : null}
      {list && !list.ok ? (
        list.busy ? (
          <Alert tone="warning">Too many searches in one minute. Wait a moment and try again.</Alert>
        ) : (
          <BookingsFailed />
        )
      ) : null}
      {empty ? <EmptyState headingAs="h2" illustration={q.q ? "search" : "bookings"} title={empty.title} body={empty.body} /> : null}
      {found && found.total > 0 ? (
        <>
          {/* A sheet holds one page of the list, so it says which part it is. */}
          {day && span.from ? <p className="mb-2 hidden text-sm font-semibold print:block">{`${fmtKey(span.from)}, bookings ${first} to ${first + found.rows.length - 1} of ${found.total}`}</p> : null}
          <BookingRows rows={found.rows} day={day} />
          {found.total > found.pageSize ? (
            <Pagination className="print:hidden" page={found.page} pageSize={found.pageSize} total={Math.min(found.total, most)} hrefFor={(p) => bookingsHref({ ...q, page: p })} />
          ) : null}
          {found.total > most ? <p className="mt-2 text-sm text-ink-700">Showing the first 1,000. Narrow the dates or search.</p> : null}
        </>
      ) : null}
    </>
  );
}

type Read<T> = { ok: true; data: T } | { ok: false; busy: boolean };

/** One failed read leaves the rest of the page standing. */
async function read<T>(what: string, work: Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, data: await work };
  } catch (error) {
    const busy = isAppError(error) && error.code === "RATE_LIMITED";
    if (!busy) log.error("bookings.read_failed", { what, error });
    return { ok: false, busy };
  }
}

function emptyWords(q: BookingQuery, span: BookingSpan, seesAll: boolean): { title: string; body: string } {
  if (q.q) {
    return seesAll
      ? { title: "No booking matches", body: "Try the phone's last four digits, the full reference, or a wider date range." }
      : { title: "No booking of yours matches", body: "Check the spelling or the reference. A manager can search all bookings." };
  }
  if (q.state !== "all" || (seesAll && (q.source !== "all" || q.by !== "all")) || q.noPickup) return { title: "No booking matches these filters", body: "Clear the filters or pick other dates." };
  const when = span.preset === "today" ? "today" : span.preset === "tomorrow" ? "tomorrow" : "on these dates";
  return { title: `Nobody travels ${when}`, body: "Bookings appear here once the client has paid." };
}
