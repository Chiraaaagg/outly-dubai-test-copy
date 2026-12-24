"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { deskList } from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import { DataTable, StatusPill, type DataColumn } from "@/app/admin/_components/ui";
import { ErrorState } from "@/components/ui/primitives";
import type { DeskListRow } from "@/server/staffdesk/contracts";
import { fmtTime } from "../format";
import { reach, refusalText } from "./reach";
import { useDeskUnread } from "./unread";
import { useKeepFocus } from "./use-keep-focus";
import { usePoll } from "./use-poll";

const REFRESH_MS = 15_000;
/** A page brought back by the Back button may carry an old list. */
const STALE_MS = 5_000;

/** The service says which rows change without anyone here acting. */
export const somethingWaits = (rows: DeskListRow[]): boolean => rows.some((r) => r.waiting);

/** One line for the live region after a quiet refresh; empty when no state changed. */
export function changeText(before: DeskListRow[], after: DeskListRow[]): string {
  const old = new Map(before.map((r) => [r.id, r.label.text]));
  const changed = after.filter((r) => old.get(r.id) !== r.label.text);
  const [first] = changed;
  if (!first) return "";
  return changed.length === 1 ? `${first.clientName}: ${first.label.text}.` : `${changed.length} bookings changed.`;
}

function columnsFor(me: string): DataColumn<DeskListRow>[] {
  return [
    {
      key: "client",
      header: "Client",
      cell: (r) => (
        <>
          <Link href={`/admin/desk/${r.id}`} className="flex min-h-6 w-fit items-center font-semibold text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900 pointer-coarse:min-h-11">
            {r.clientName}
          </Link>
          {r.ownerId !== me ? <p className="text-xs text-ink-600">With {r.ownerName}</p> : r.handedOverBy ? <p className="text-xs text-ink-600">Handed over by {r.handedOverBy}</p> : null}
        </>
      ),
    },
    { key: "state", header: "State", cell: (r) => <StatusPill tone={r.label.tone}>{r.label.text}</StatusPill> },
    { key: "next", header: "Next", cell: (r) => <span className="text-ink-700">{r.label.next}</span> },
    { key: "activity", header: "Activity", cell: (r) => r.activity },
    { key: "when", header: "Travel date", className: "whitespace-nowrap tnum", cell: (r) => r.when },
  ];
}

export function BookingList({ initial, loadedAt, me, manager }: { initial: ActionResult<DeskListRow[]>; loadedAt: number; me: string; manager: boolean }) {
  const [list, setList] = useState<{ rows: DeskListRow[] | null; at: number; problem: string | null }>(() =>
    initial.ok ? { rows: initial.data, at: loadedAt, problem: null } : { rows: null, at: loadedAt, problem: refusalText(initial) },
  );
  const [spoken, setSpoken] = useState("");
  const shown = useRef(list.rows);
  const turn = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  useKeepFocus(panel);

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    const r = await reach(deskList);
    // Only the newest question may answer: an older, slower one would bring back an old state.
    if (mine !== turn.current) return;
    if (!r.ok) return setList((l) => ({ ...l, problem: refusalText(r) }));
    // The service puts what needs a person first.
    const rows = r.data;
    const change = shown.current ? changeText(shown.current, rows) : "";
    if (change) setSpoken(change);
    shown.current = rows;
    setList({ rows, at: Date.now(), problem: null });
  }, []);

  const { rows, at, problem } = list;
  // While a refresh fails the list keeps asking, so it heals by itself.
  usePoll(() => void refresh(), rows && (problem || somethingWaits(rows)) ? REFRESH_MS : null);

  useEffect(() => {
    if (Date.now() - loadedAt > STALE_MS) void refresh();
  }, [loadedAt, refresh]);

  const unread = useDeskUnread();
  const lastUnread = useRef(unread);
  useEffect(() => {
    if (lastUnread.current === unread) return;
    lastUnread.current = unread;
    void refresh();
  }, [unread, refresh]);

  return (
    <section aria-labelledby="desk-list-title" className="mt-8">
      <h2 id="desk-list-title" className="mb-3 text-lg">
        {manager ? "All open bookings" : "My bookings"}
      </h2>
      <p role="status" className="sr-only">
        {spoken}
      </p>
      <div ref={panel} tabIndex={-1} className="outline-none">
        {rows ? (
          <DataTable columns={columnsFor(me)} rows={rows} rowKey={(r) => r.id} caption="Desk bookings, what needs a person first" empty="No bookings yet. Start one above." />
        ) : (
          <ErrorState title="The list did not load" body={problem ?? ""} onRetry={() => void refresh()} />
        )}
      </div>
      <p role="status" className="text-sm text-ink-700 not-empty:mt-2">
        {rows && problem ? `Showing the list from ${fmtTime(at)}. ${problem}` : ""}
      </p>
    </section>
  );
}
