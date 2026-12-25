import Link from "next/link";
import { fmtKey } from "@/app/admin/_components/desk/format";
import { truncate } from "@/app/admin/_components/inquiry/format";
import { DataTable, StatusPill, type DataColumn } from "@/app/admin/_components/ui";
import { BOOKING_SOURCES, type BookingRow } from "@/server/staffdesk/after-sale-contracts";

/** The rows of "All bookings": a table, and cards on a phone. `day`: one travel day, with the notes. */
export function BookingRows({ rows, day }: { rows: BookingRow[]; day: boolean }) {
  return (
    <>
      <DataTable
        columns={day ? [...COLUMNS, NOTE] : COLUMNS}
        rows={rows}
        rowKey={(b) => b.orderItemId}
        caption="Bookings, by travel date"
        className="max-sm:hidden print:overflow-visible print:border-0 print:shadow-none"
      />
      <ul className="space-y-3 sm:hidden">
        {rows.map((b) => (
          <BookingCard key={b.orderItemId} b={b} />
        ))}
      </ul>
    </>
  );
}

const startText = (b: BookingRow): string => b.startTime ?? (b.openDated ? "Any time" : "");
const whatText = (b: BookingRow): string => [b.option, b.guests].filter(Boolean).join(", ");
const oneLine = (text: string) => truncate(text.replace(/\s+/g, " "), 60);
const noteLines = (b: BookingRow): string[] => [...(b.specialRequest ? [`Client: ${oneLine(b.specialRequest)}`] : []), ...(b.teamNote ? [`Team: ${oneLine(b.teamNote)}`] : [])];

function States({ b }: { b: BookingRow }) {
  return (
    <span className="flex flex-col items-start gap-1">
      <StatusPill tone={b.state.tone} className="sm:rounded-xl sm:whitespace-normal">
        {b.state.text}
      </StatusPill>
      {b.needsPerson ? <StatusPill tone="danger">Needs a person</StatusPill> : null}
    </span>
  );
}

function Pickup({ b }: { b: BookingRow }) {
  if (!b.pickup) return <span className="text-ink-600">No pickup</span>;
  return (
    <>
      {b.pickup.time ? <p className="font-semibold whitespace-nowrap tnum">{b.pickup.time}</p> : b.pickupTimeMissing ? <StatusPill tone="warning">No pickup time yet</StatusPill> : null}
      <p className="break-words text-ink-600">{b.pickup.hotel}</p>
    </>
  );
}

/** Cut on screen, whole for a mouse and for a screen reader. */
function Title({ text }: { text: string }) {
  if (text.length <= 40) return <>{text}</>;
  return (
    <span title={text}>
      <span aria-hidden="true">{truncate(text, 40)}</span>
      <span className="sr-only">{text}</span>
    </span>
  );
}

const COLUMNS: DataColumn<BookingRow>[] = [
  {
    key: "travel",
    header: "Travel",
    className: "whitespace-nowrap",
    cell: (b) => (
      <>
        <p className="font-semibold">{fmtKey(b.travelDate)}</p>
        <p className="text-ink-600 tnum">{startText(b)}</p>
      </>
    ),
  },
  { key: "pickup", header: "Pickup", className: "min-w-32", cell: (b) => <Pickup b={b} /> },
  {
    key: "client",
    header: "Client",
    className: "min-w-32",
    cell: (b) => (
      <>
        <p className="font-semibold break-words">{b.clientName}</p>
        <p className="whitespace-nowrap text-ink-600 tnum">{b.phoneMasked}</p>
      </>
    ),
  },
  {
    key: "activity",
    header: "Activity",
    className: "min-w-40",
    cell: (b) => (
      <>
        <p>
          <Title text={b.title} />
        </p>
        <p className="text-ink-600">{whatText(b)}</p>
      </>
    ),
  },
  { key: "state", header: "State", className: "sm:max-w-36", cell: (b) => <States b={b} /> },
  {
    key: "booking",
    header: "Booking",
    className: "min-w-28",
    cell: (b) => (
      <>
        {b.href ? (
          <Link href={b.href} className="flex min-h-6 w-fit items-center font-semibold whitespace-nowrap tnum text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900 pointer-coarse:min-h-11">
            {b.reference}
          </Link>
        ) : (
          <span className="block font-semibold whitespace-nowrap tnum">{b.reference}</span>
        )}
        <StatusPill>{BOOKING_SOURCES[b.source]}</StatusPill>
        {b.soldBy ? <p className="mt-1 text-xs break-words text-ink-600">Sold by {b.soldBy}</p> : null}
      </>
    ),
  },
];

const NOTE: DataColumn<BookingRow> = {
  key: "note",
  header: "Note",
  className: "min-w-36",
  cell: (b) =>
    noteLines(b).map((n) => (
      <p key={n} className="text-xs break-words text-ink-700">
        {n}
      </p>
    )),
};

function BookingCard({ b }: { b: BookingRow }) {
  const foot = (
    <>
      <span className={b.href ? "font-semibold tnum text-ink-900 underline decoration-ink-400 underline-offset-4" : "font-semibold tnum"}>{b.reference}</span>
      <StatusPill>{BOOKING_SOURCES[b.source]}</StatusPill>
      {b.soldBy ? <span className="text-ink-600">Sold by {b.soldBy}</span> : null}
    </>
  );
  const footClass = "-mx-4 mt-3 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-ink-200 px-4 pt-1";
  return (
    <li className="rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4 pb-1 text-sm shadow-[var(--shadow-soft)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="font-semibold tnum">{[fmtKey(b.travelDate), startText(b)].filter(Boolean).join(", ")}</p>
        <States b={b} />
      </div>
      <p className="mt-2 font-semibold break-words">{b.clientName}</p>
      <p className="text-ink-600 tnum">{b.phoneMasked}</p>
      <p className="mt-2 break-words">
        <Title text={b.title} />
      </p>
      <p className="text-ink-600">{whatText(b)}</p>
      <div className="mt-2">{b.pickup?.time ? <p className="break-words">{`Pickup ${b.pickup.time}, ${b.pickup.hotel}`}</p> : <Pickup b={b} />}</div>
      {noteLines(b).map((n) => (
        <p key={n} className="mt-2 break-words text-ink-700">
          {n}
        </p>
      ))}
      {b.href ? (
        <Link href={b.href} className={footClass}>
          {foot}
        </Link>
      ) : (
        <div className={footClass}>{foot}</div>
      )}
    </li>
  );
}
