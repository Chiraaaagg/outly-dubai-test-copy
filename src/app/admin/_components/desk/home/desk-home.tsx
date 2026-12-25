import type { ActionResult } from "@/app/admin/_actions/result";
import { PageHeader } from "@/app/admin/_components/ui";
import { ButtonLink } from "@/components/ui/button";
import type { DeskListRow, DeskSellStop } from "@/server/staffdesk/contracts";
import { SellStop } from "../sell-stop";
import { BookingList } from "./booking-list";
import { NewBooking } from "./new-booking";

/**
 * The one entry screen of the Desk: start a booking, or go on with one. It never
 * asks how the client reached us; how they pay is chosen at the end of the booking.
 */
export function DeskHome({ list, loadedAt, me, manager, sellStop }: { list: ActionResult<DeskListRow[]>; loadedAt: number; me: string; manager: boolean; sellStop: DeskSellStop | null }) {
  return (
    <>
      <PageHeader
        title="Desk"
        sub="Book an activity for a client."
        actions={
          <>
            <ButtonLink href="/admin/bookings/all" variant="outline">
              Find a booking
            </ButtonLink>
            {manager ? (
              <ButtonLink href="/admin/desk/sales" variant="outline">
                Sales to review
              </ButtonLink>
            ) : null}
          </>
        }
      />
      {sellStop ? <SellStop stop={sellStop} className="mb-4" /> : null}
      <NewBooking />
      <BookingList initial={list} loadedAt={loadedAt} me={me} manager={manager} />
    </>
  );
}
