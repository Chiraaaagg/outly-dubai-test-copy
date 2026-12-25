"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { markReviewed } from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import { DataTable, PageHeader, StatusPill, type DataColumn } from "@/app/admin/_components/ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { Button, ButtonLink } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { NavTabs } from "@/components/ui/nav-tabs";
import { ErrorState } from "@/components/ui/primitives";
import type { DeskSaleRow } from "@/server/staffdesk/contracts";
import { fmtAed, fmtBps, fmtDayTime, fmtMinor } from "../format";
import { holdFocus, reach, refusalText } from "./reach";
import { salesHref, type SalesTab } from "./sales-query";
import { useKeepFocus } from "./use-keep-focus";

/** Who sold it, and who else looked at it before the client paid. */
export function soldText(s: Pick<DeskSaleRow, "soldBy" | "approvedBy" | "kind">): string {
  if (s.kind === "self_approved") return `Sold by ${s.soldBy}, approved their own sale`;
  return `Sold by ${s.soldBy}${s.approvedBy ? `, approved by ${s.approvedBy}` : ""}`;
}

/** The server takes no more (`markReviewed`). */
const NOTE_MAX = 500;

/** One press marks the sale. The note is for the few that need one, so its field opens only when asked for. */
function ReviewForm({ sale, saving, onMark }: { sale: DeskSaleRow; saving: boolean; onMark: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const field = `note-${sale.orderId}`;
  // The button that opened the field is gone, so the focus goes to the field.
  useEffect(() => {
    if (open) document.getElementById(field)?.focus();
  }, [open, field]);
  const which = (
    <span className="sr-only">
      : {sale.clientName}, {sale.reference}
    </span>
  );
  return (
    <div className="min-w-44 space-y-2">
      {open ? <Field as="textarea" id={field} label={<>Note{which}</>} rows={3} maxLength={NOTE_MAX} value={note} onValueChange={setNote} disabled={saving} /> : null}
      <div className="flex flex-wrap items-center gap-x-1">
        <Button size="sm" variant="outline" className="whitespace-nowrap" loading={saving} loadingLabel="Saving" onClick={() => onMark(note.trim())}>
          Mark reviewed{which}
        </Button>
        {open ? null : (
          <Button size="sm" variant="ghost" className="whitespace-nowrap" disabled={saving} onClick={() => setOpen(true)}>
            Add a note{which}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The frame of all three tabs. `sales` is null when nothing was read; "By agent" brings its own content as `children`. */
export function SalesReview({ sales, tab, address = "", filters, pager, children }: { sales: ActionResult<DeskSaleRow[]> | null; tab: SalesTab; address?: string; filters: ReactNode; pager?: ReactNode; children?: ReactNode }) {
  const reviewed = tab === "reviewed";
  const router = useRouter();
  // Marked here just now, with its note: the row stays in place, so nothing jumps under the pointer.
  const [marked, setMarked] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  // Of the address it happened on: another tab or filter does not show it.
  const [failure, setFailure] = useState<{ address: string; text: string } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useKeepFocus(panel);

  const mark = async (s: DeskSaleRow, note: string) => {
    const giveBackFocus = holdFocus();
    setBusy(s.orderId);
    setFailure(null);
    const r = await reach(() => markReviewed(s.orderId, note || undefined));
    setBusy(null);
    if (!r.ok) {
      setFailure({ address, text: refusalText(r) });
      return giveBackFocus();
    }
    setMarked((m) => new Map(m).set(s.orderId, note));
    setSpoken(`${s.reference} reviewed.`);
  };

  // The new rows start at the top, and the button that asked for them is below.
  const showMore = () => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "start" });
    router.refresh();
  };

  const rows = sales?.ok ? sales.data : [];
  const columns: DataColumn<DeskSaleRow>[] = [
    {
      key: "ref",
      header: "Booking",
      className: "whitespace-nowrap",
      cell: (s) => (
        <>
          <Link href={`/admin/desk/${s.fileId}`} className="flex min-h-6 w-fit items-center font-semibold tnum text-ink-900 underline decoration-ink-300 underline-offset-4 hover:decoration-ink-900 pointer-coarse:min-h-11">
            {s.reference}
          </Link>
          <StatusPill tone={s.state.tone}>{s.state.text}</StatusPill>
        </>
      ),
    },
    {
      key: "client",
      header: "Client and activity",
      cell: (s) => (
        <>
          <p className="font-semibold">{s.clientName}</p>
          <p className="text-ink-600">{s.activity}</p>
          {s.split ? (
            <StatusPill tone="warning" className="mt-1 whitespace-normal">
              Sales to this phone that day reach the approval limit
            </StatusPill>
          ) : null}
        </>
      ),
    },
    {
      key: "paid",
      header: "Paid",
      cell: (s) => (
        <>
          <p className="whitespace-nowrap tnum">{fmtDayTime(s.paidAt)}</p>
          <p className="text-xs text-ink-600">{soldText(s)}</p>
        </>
      ),
    },
    { key: "total", header: "Total", align: "right", className: "whitespace-nowrap", cell: (s) => <PriceText text={fmtMinor(s.totalMinor, s.currency)} /> },
    // The service leaves the cost out for anyone without `desk.costs.view`; then the column does not exist either.
    ...(rows.some((s) => s.cost)
      ? [
          {
            key: "margin",
            header: "Margin",
            align: "right" as const,
            cell: (s: DeskSaleRow) =>
              s.cost ? (
                <>
                  <p>{fmtBps(s.cost.marginBps)}</p>
                  <p className="text-xs whitespace-nowrap text-ink-600">
                    Cost <PriceText text={fmtAed(s.cost.netAedMinor)} />
                  </p>
                </>
              ) : null,
          },
        ]
      : []),
    { key: "ticket", header: "Ticket", cell: (s) => s.ticketGiven },
    {
      key: "review",
      header: "Review",
      cell: (s) =>
        s.reviewed ? (
          <>
            <StatusPill tone="success">Reviewed</StatusPill>
            <p className="mt-1 text-xs text-ink-600">
              {s.reviewed.by}, {fmtDayTime(s.reviewed.at)}
            </p>
            {s.reviewed.note ? <p className="text-xs text-ink-600">{s.reviewed.note}</p> : null}
          </>
        ) : marked.has(s.orderId) ? (
          <>
            <StatusPill tone="success">Reviewed</StatusPill>
            {marked.get(s.orderId) ? <p className="mt-1 text-xs break-words text-ink-600">{marked.get(s.orderId)}</p> : null}
          </>
        ) : (
          <ReviewForm sale={s} saving={busy === s.orderId} onMark={(note) => void mark(s, note)} />
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Sales to review"
        sub="Every paid Desk sale. Nothing waits for this."
        actions={
          <ButtonLink variant="outline" href="/admin/desk">
            Back to the Desk
          </ButtonLink>
        }
      />
      <NavTabs
        label="Which sales"
        className="mb-4"
        items={[
          { href: salesHref({ tab: "open" }), label: "Not reviewed", current: tab === "open" },
          { href: salesHref({ tab: "reviewed" }), label: "Reviewed", current: reviewed },
          { href: salesHref({ tab: "agents" }), label: "By agent", current: tab === "agents" },
        ]}
      />
      {filters}
      <p role="status" className="sr-only">
        {spoken}
      </p>
      <p role="alert" className="text-sm font-semibold text-danger not-empty:mb-3">
        {failure?.address === address ? failure.text : null}
      </p>
      <div ref={panel} tabIndex={-1} className="scroll-mt-20 outline-none">
        {children}
        {!sales ? null : sales.ok ? (
          <DataTable columns={columns} rows={rows} rowKey={(s) => s.orderId} caption={reviewed ? "Reviewed Desk sales" : "Desk sales to review"} empty={reviewed ? "No reviewed sales yet." : "Nothing to review."} />
        ) : (
          <ErrorState title="The sales did not load" body={refusalText(sales)} onRetry={() => router.refresh()} />
        )}
        {pager && rows.some((s) => !s.reviewed && marked.has(s.orderId)) ? (
          // Marked sales left the list behind this page, so "Next" would pass over as many that nobody looked at.
          <div className="mt-4 flex justify-end">
            <Button variant="outline" onClick={showMore}>
              Show more to review
            </Button>
          </div>
        ) : (
          pager
        )}
      </div>
    </>
  );
}
