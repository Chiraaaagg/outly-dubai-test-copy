import { deskSales } from "@/app/admin/_actions/desk";
import { DeskOff } from "@/app/admin/_components/desk/home/desk-off";
import { SalesReview } from "@/app/admin/_components/desk/home/sales-review";
import { requirePage } from "@/app/admin/_lib/guard";
import { env } from "@/server/lib/env";
import { mayOpenInquiries } from "../access";

/** /admin/desk/sales: Desk sales for managers to look at after they are made. Guard: `desk.approve`. */
export const dynamic = "force-dynamic";

export default async function DeskSalesPage({ searchParams }: { searchParams: Promise<{ show?: string | string[] }> }) {
  const { actor } = await requirePage("desk.approve");
  if (!env().STAFF_DESK_ENABLED) return <DeskOff inquiries={mayOpenInquiries(actor)} />;
  const reviewed = (await searchParams).show === "reviewed";
  return <SalesReview sales={await deskSales({ reviewed })} reviewed={reviewed} />;
}
