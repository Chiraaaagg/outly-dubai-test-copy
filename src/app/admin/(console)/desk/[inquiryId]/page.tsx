import type { Metadata } from "next";
import { DeskBooking } from "@/app/admin/_components/desk/booking/desk-booking";
import { fmtMinor } from "@/app/admin/_components/desk/format";
import { DeskOff } from "@/app/admin/_components/desk/home/desk-off";
import { requirePage } from "@/app/admin/_lib/guard";
import { QRCode } from "@/components/desk-imports/qr-code";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { env } from "@/server/lib/env";
import type { DeskActor, DeskFileView } from "@/server/staffdesk/contracts";
import { deskActorFrom } from "@/server/staffdesk/desk-actor";
import { deskRefusalCode } from "@/server/staffdesk/desk-refusal";
import { deskStatusService } from "@/server/staffdesk/desk-status.service";
import { mayOpenInquiries } from "../access";

export const metadata: Metadata = { title: { absolute: "Desk booking · OUTLYY Admin" } };

/**
 * /admin/desk/[inquiryId]: one booking (docs/backend/31-staff-booking-workspace-plan.md, 2.14).
 *
 * Guard: `desk.use`; who may open this booking is decided by the service. The page only reads stored facts: a prefetch
 * or a reload never checks a price, sends a code or opens a payment. The payment QR is drawn here, on the server.
 */
export const dynamic = "force-dynamic";
/** The actions of this page wait for the supplier and the payment company. */
export const maxDuration = 60;

export default async function DeskBookingPage({ params }: { params: Promise<{ inquiryId: string }> }) {
  const session = await requirePage("desk.use");
  if (!env().STAFF_DESK_ENABLED) return <DeskOff inquiries={mayOpenInquiries(session.actor)} />;
  const { inquiryId } = await params;

  const view = await readBooking(deskActorFrom(session), inquiryId);
  if (view === "file_not_found") return <NoBooking title="Booking not found" body="Check the address, or find the booking on the Desk." />;
  if (view === "not_your_file") return <NoBooking title="This booking is with a colleague" body="Ask them or a manager to hand it over to you." />;

  const { payment } = view;
  // The provider's address is long, so the code is dense: it needs the size to be scanned from a screen.
  const qr =
    payment?.kind === "qr" && payment.url ? (
      <QRCode value={payment.url} size={288} errorCorrection="L" aria-label={`Payment QR code for ${view.client.name}, ${fmtMinor(payment.totalMinor, payment.currency)}`} />
    ) : null;
  return <DeskBooking key={view.id} view={view} serverNow={Date.now()} qr={qr} />;
}

/** The booking, or why this person has nothing to open here. Anything else is for the error page. */
async function readBooking(actor: DeskActor, id: string): Promise<DeskFileView | "file_not_found" | "not_your_file"> {
  try {
    return await deskStatusService.view(actor, id);
  } catch (err) {
    const code = deskRefusalCode(err);
    if (code === "file_not_found" || code === "not_your_file") return code;
    throw err;
  }
}

function NoBooking({ title, body }: { title: string; body: string }) {
  return <EmptyState headingAs="h1" title={title} body={body} action={<ButtonLink href="/admin/desk">Back to the Desk</ButtonLink>} />;
}
