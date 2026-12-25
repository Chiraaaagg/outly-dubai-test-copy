import { deskSales } from "@/app/admin/_actions/desk";
import { runAction } from "@/app/admin/_actions/result";
import { DeskOff } from "@/app/admin/_components/desk/home/desk-off";
import { SalesByAgent } from "@/app/admin/_components/desk/home/sales-by-agent";
import { SalesFilters } from "@/app/admin/_components/desk/home/sales-filters";
import { readSalesQuery, salesHref } from "@/app/admin/_components/desk/home/sales-query";
import { SalesReview } from "@/app/admin/_components/desk/home/sales-review";
import { Pagination } from "@/app/admin/_components/ui";
import { requirePage } from "@/app/admin/_lib/guard";
import { dubaiToday } from "@/lib/utils";
import { env } from "@/server/lib/env";
import { deskActorFrom } from "@/server/staffdesk/desk-actor";
import { deskSalesSummaryService } from "@/server/staffdesk/desk-sales-summary.service";
import { mayOpenInquiries } from "../access";

/** /admin/desk/sales: Desk sales for managers to look at after they are made, and who sold how much. Guard: `desk.approve`. */
export const dynamic = "force-dynamic";

export default async function DeskSalesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePage("desk.approve");
  if (!env().STAFF_DESK_ENABLED) return <DeskOff inquiries={mayOpenInquiries(session.actor)} />;
  const today = dubaiToday();
  const { q, problem } = readSalesQuery(await searchParams, today);
  const range = q.from ? { from: q.from, to: q.to } : null;

  if (q.tab === "agents") {
    const sales = problem || !range ? null : await runAction(() => deskSalesSummaryService.byAgent(deskActorFrom(session), range));
    return (
      <SalesReview tab="agents" sales={null} filters={<SalesFilters key="filters" q={q} problem={problem} sellers={[]} today={today} />}>
        {sales && range ? <SalesByAgent sales={sales} range={range} /> : null}
      </SalesReview>
    );
  }

  const [sellers, sales] = await Promise.all([
    runAction(() => deskSalesSummaryService.sellers(deskActorFrom(session))),
    problem ? null : deskSales({ reviewed: q.tab === "reviewed", range, soldBy: q.by === "all" ? null : q.by, page: q.page }),
  ]);
  const found = sales?.ok ? sales.data : null;
  return (
    <SalesReview
      tab={q.tab}
      address={salesHref(q)}
      sales={sales?.ok ? { ok: true, data: sales.data.rows } : sales}
      filters={<SalesFilters key="filters" q={q} problem={problem} sellers={sellers.ok ? sellers.data : []} today={today} />}
      pager={found && found.total > found.pageSize ? <Pagination key="pager" page={found.page} pageSize={found.pageSize} total={found.total} hrefFor={(page) => salesHref({ ...q, page })} /> : null}
    />
  );
}
