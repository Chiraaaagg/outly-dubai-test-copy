import { deskList, deskSellStop } from "@/app/admin/_actions/desk";
import { DeskHome } from "@/app/admin/_components/desk/home/desk-home";
import { DeskOff } from "@/app/admin/_components/desk/home/desk-off";
import { requirePage } from "@/app/admin/_lib/guard";
import { hasPermission } from "@/server/lib/actor";
import { env } from "@/server/lib/env";
import { mayOpenInquiries } from "./access";

/**
 * /admin/desk: the staff Desk (docs/backend/31-staff-booking-workspace-plan.md, 2.14).
 *
 * Guard: `desk.use`. The list comes through the same action the page refreshes
 * with, so a failed read leaves the form usable and is shown in its place.
 */
export const dynamic = "force-dynamic";
/** The actions of this page wait for the supplier and the payment company. */
export const maxDuration = 60;

export default async function DeskPage() {
  const { actor } = await requirePage("desk.use");
  if (!env().STAFF_DESK_ENABLED) return <DeskOff inquiries={mayOpenInquiries(actor)} />;
  const [list, stop] = await Promise.all([deskList(), deskSellStop()]);
  return <DeskHome list={list} loadedAt={Date.now()} me={actor.id ?? ""} manager={hasPermission(actor, "desk.approve")} sellStop={stop.ok ? stop.data : null} />;
}
