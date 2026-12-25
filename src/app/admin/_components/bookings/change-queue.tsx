import Link from "next/link";
import { DataTable, Pagination, StatusPill, type DataColumn } from "@/app/admin/_components/ui";
import type { ChangeQueueRow, ChangeRequestService } from "@/server/staffdesk/after-sale-contracts";
import { fmtDayTime, fmtKey } from "../desk/format";
import { truncate } from "../inquiry/format";
import { SlaCountdown } from "../inquiry/sla-countdown";
import { wantedText } from "./change-text";

/** The tab "Change requests" of the Bookings page (doc 34 section 3.3): a table, and cards on phones. */

const REF = "flex min-h-6 w-fit items-center font-semibold tnum text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900 pointer-coarse:min-h-11";
const CARD = "rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4 text-sm shadow-[var(--shadow-soft)]";

export function ChangeQueue({ list, serverNow, hrefFor }: { list: Awaited<ReturnType<ChangeRequestService["listOpen"]>>; serverNow: number; hrefFor: (page: number) => string }) {
  const { rows, total, page, pageSize } = list;
  if (!rows.length) return <p className="py-10 text-center text-sm text-ink-700">No change requests waiting.</p>;
  const columns: DataColumn<ChangeQueueRow>[] = [
    { key: "by", header: "Answer by", cell: (r) => <AnswerBy row={r} serverNow={serverNow} /> },
    {
      key: "ref",
      header: "Booking",
      className: "whitespace-nowrap",
      cell: (r) =>
        r.href ? (
          <Link href={r.href} className={REF}>
            {r.reference}
          </Link>
        ) : (
          <span className="font-semibold tnum">{r.reference}</span>
        ),
    },
    {
      key: "client",
      header: "Client",
      cell: (r) => (
        <>
          <p className="font-semibold break-words">{r.clientName}</p>
          <p className="whitespace-nowrap text-ink-600 tnum">{r.phoneMasked}</p>
        </>
      ),
    },
    {
      key: "activity",
      header: "Activity and travel date",
      cell: (r) => (
        <>
          <p>{truncate(r.title, 40)}</p>
          <p className="text-ink-600">{fmtKey(r.travelDate)}</p>
        </>
      ),
    },
    { key: "what", header: "What", className: "min-w-52", cell: (r) => <What row={r} /> },
    { key: "asked", header: "Asked by", className: "whitespace-nowrap", cell: (r) => r.request.askedBy },
  ];
  return (
    <div>
      <DataTable columns={columns} rows={rows} rowKey={(r) => r.request.id} caption="Change requests, oldest deadline first" className="max-sm:hidden" />
      <ul className="space-y-3 sm:hidden">
        {rows.map((r) => (
          <li key={r.request.id} className={`${CARD} pb-1`}>
            <AnswerBy row={r} serverNow={serverNow} />
            <p className="mt-2 font-semibold break-words">{r.clientName}</p>
            <p className="text-ink-600 tnum">{r.phoneMasked}</p>
            <p className="mt-2 break-words">
              {truncate(r.title, 40)}, {fmtKey(r.travelDate)}
            </p>
            <div className="mt-2">
              <What row={r} />
            </div>
            <CardFoot row={r} />
          </li>
        ))}
      </ul>
      {total > pageSize ? <Pagination page={page} pageSize={pageSize} total={total} hrefFor={hrefFor} /> : null}
    </div>
  );
}

function AnswerBy({ row: { request: r }, serverNow }: { row: ChangeQueueRow; serverNow: number }) {
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="whitespace-nowrap font-semibold tnum">{fmtDayTime(r.answerBy)}</span>
      {Date.parse(r.answerBy) < serverNow ? <StatusPill tone="danger">Late</StatusPill> : <SlaCountdown status="new" slaDueAt={r.answerBy} createdAt={r.askedAt} serverNow={serverNow} />}
    </span>
  );
}

function What({ row }: { row: ChangeQueueRow }) {
  return (
    <>
      <p className="font-semibold">{wantedText(row.request)}</p>
      <p className="break-words text-ink-700">{truncate(row.request.details, 80)}</p>
      {row.cancelledSince ? <p className="mt-1 font-semibold text-[var(--color-warning)]">This booking was cancelled since</p> : null}
    </>
  );
}

function CardFoot({ row: r }: { row: ChangeQueueRow }) {
  const className = "-mx-4 mt-3 flex min-h-12 flex-wrap items-center gap-x-3 border-t border-ink-200 px-4 pt-1";
  const asked = <span className="text-ink-600">Asked by {r.request.askedBy}</span>;
  if (!r.href)
    return (
      <p className={className}>
        <span className="font-semibold tnum">{r.reference}</span>
        {asked}
      </p>
    );
  return (
    <Link href={r.href} className={className}>
      <span className="font-semibold tnum underline decoration-ink-400 underline-offset-4">{r.reference}</span>
      {asked}
    </Link>
  );
}
