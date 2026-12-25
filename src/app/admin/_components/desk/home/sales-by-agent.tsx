"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/app/admin/_actions/result";
import { DataTable, type DataColumn } from "@/app/admin/_components/ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { ErrorState } from "@/components/ui/primitives";
import type { AgentSales, AgentSalesRow, SalesRange } from "@/server/staffdesk/after-sale-contracts";
import { fmtAed } from "../format";
import { refusalText } from "./reach";
import { salesHref } from "./sales-query";

const ALL = "all";

/** Who sold how much (doc 34 section 3.4): a table, and cards on a phone. No client, cost or margin. */
export function SalesByAgent({ sales, range }: { sales: ActionResult<AgentSales>; range: SalesRange }) {
  const router = useRouter();
  if (!sales.ok) return <ErrorState title="The sales did not load" body={refusalText(sales)} onRetry={() => router.refresh()} />;
  if (!sales.data.rows.length) return <p className="py-10 text-center text-sm text-ink-700">No Desk sales in these dates.</p>;

  const rows: AgentSalesRow[] = [...sales.data.rows, { ...sales.data.all, staffId: ALL, name: "All agents" }];
  const bold = (a: AgentSalesRow) => (a.staffId === ALL ? "font-bold" : undefined);
  const openLink = (a: AgentSalesRow, text: string) =>
    a.notReviewed ? (
      <Link href={salesHref({ tab: "open", by: a.staffId, ...range })} className="inline-flex min-h-6 items-center font-semibold tnum underline decoration-ink-400 underline-offset-4 hover:decoration-ink-900 pointer-coarse:min-h-11">
        {text}
        <span className="sr-only">, {a.name}, not yet reviewed</span>
      </Link>
    ) : (
      <span className="text-ink-600">{text}</span>
    );
  const num = (key: "sales" | "byQr" | "byLink", header: string): DataColumn<AgentSalesRow> => ({ key, header, align: "right", cell: (a) => <span className={bold(a)}>{a[key]}</span> });
  const columns: DataColumn<AgentSalesRow>[] = [
    { key: "name", header: "Agent", cell: (a) => <span className={a.staffId === ALL ? "font-bold" : "font-semibold break-words"}>{a.name}</span> },
    num("sales", "Sales"),
    {
      key: "value",
      header: "Value",
      align: "right",
      className: "whitespace-nowrap",
      cell: (a) => (
        <span className={bold(a)}>
          <PriceText text={fmtAed(a.valueAedMinor)} />
        </span>
      ),
    },
    num("byQr", "By QR"),
    num("byLink", "By link"),
    {
      key: "cancelled",
      header: "Cancelled or refunded",
      align: "right",
      cell: (a) => (
        <>
          <p className={bold(a)}>{a.cancelled}</p>
          {a.cancelled ? (
            <p className="text-xs whitespace-nowrap text-ink-600">
              <PriceText text={fmtAed(a.cancelledAedMinor)} />
            </p>
          ) : null}
        </>
      ),
    },
    { key: "open", header: "Not yet reviewed", align: "right", cell: (a) => openLink(a, String(a.notReviewed)) },
  ];
  return (
    <>
      <DataTable
        keyboardScroll
        columns={columns}
        rows={rows}
        rowKey={(a) => a.staffId}
        caption="Desk sales by agent"
        className="max-sm:hidden [&_tbody_tr:last-child]:border-t-2 [&_tbody_tr:last-child]:border-ink-300 [&_tbody_tr:last-child]:bg-shell/50"
      />
      <ul className="space-y-3 sm:hidden">
        {rows.map((a) => (
          <li key={a.staffId} className="rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4 text-sm shadow-[var(--shadow-soft)]">
            <p className="font-semibold break-words">{a.name}</p>
            <p className="mt-0.5 text-base tnum">
              {a.sales} {a.sales === 1 ? "sale" : "sales"}, <PriceText text={fmtAed(a.valueAedMinor)} />
            </p>
            <p className="mt-1 text-ink-600 tnum">
              {a.byQr} by QR, {a.byLink} by link, {a.cancelled} cancelled or refunded
              {a.cancelled ? (
                <>
                  {" "}
                  (<PriceText text={fmtAed(a.cancelledAedMinor)} />)
                </>
              ) : null}
            </p>
            <p className="mt-1">{openLink(a, `${a.notReviewed} not yet reviewed`)}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
