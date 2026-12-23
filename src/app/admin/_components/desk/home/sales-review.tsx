"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { markReviewed } from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import { DataTable, PageHeader, StatusPill, type DataColumn } from "@/app/admin/_components/ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { Button, ButtonLink } from "@/components/ui/button";
import { NavTabs } from "@/components/ui/nav-tabs";
import { ErrorState } from "@/components/ui/primitives";
import type { DeskSaleRow } from "@/server/staffdesk/contracts";
import { fmtAed, fmtBps, fmtDayTime, fmtMinor } from "../format";
import { holdFocus, reach, refusalText } from "./reach";
import { useKeepFocus } from "./use-keep-focus";

/** Who sold it, and who else looked at it before the client paid. */
export function soldText(s: Pick<DeskSaleRow, "soldBy" | "approvedBy" | "kind">): string {
  if (s.kind === "self_approved") return `Sold by ${s.soldBy}, approved their own sale`;
  return `Sold by ${s.soldBy}${s.approvedBy ? `, approved by ${s.approvedBy}` : ""}`;
}

export function SalesReview({ sales, reviewed }: { sales: ActionResult<DeskSaleRow[]>; reviewed: boolean }) {
  const router = useRouter();
  // Marked here just now: the row stays in place, so nothing jumps under the pointer.
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useKeepFocus(panel);

  const mark = async (s: DeskSaleRow) => {
    const giveBackFocus = holdFocus();
    setBusy(s.orderId);
    setFailure(null);
    const r = await reach(() => markReviewed(s.orderId));
    setBusy(null);
    if (!r.ok) {
      setFailure(refusalText(r));
      return giveBackFocus();
    }
    setMarked((m) => new Set(m).add(s.orderId));
    setSpoken(`${s.reference} reviewed.`);
  };

  const rows = sales.ok ? sales.data : [];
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
          <StatusPill tone="success">Reviewed</StatusPill>
        ) : (
          <Button size="sm" variant="outline" className="whitespace-nowrap" loading={busy === s.orderId} loadingLabel="Saving" onClick={() => void mark(s)}>
            Mark reviewed<span className="sr-only">: {s.clientName}, {s.reference}</span>
          </Button>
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
          { href: "/admin/desk/sales", label: "Not reviewed", current: !reviewed },
          { href: "/admin/desk/sales?show=reviewed", label: "Reviewed", current: reviewed },
        ]}
      />
      <p role="status" className="sr-only">
        {spoken}
      </p>
      <p role="alert" className="text-sm font-semibold text-danger not-empty:mb-3">
        {failure}
      </p>
      <div ref={panel} tabIndex={-1} className="outline-none">
        {sales.ok ? (
          <DataTable columns={columns} rows={rows} rowKey={(s) => s.orderId} caption={reviewed ? "Reviewed Desk sales" : "Desk sales to review"} empty={reviewed ? "No reviewed sales yet." : "Nothing to review."} />
        ) : (
          <ErrorState title="The sales did not load" body={refusalText(sales)} onRetry={() => router.refresh()} />
        )}
      </div>
    </>
  );
}
