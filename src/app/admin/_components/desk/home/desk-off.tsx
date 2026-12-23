import { Power } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/** Every Desk page while `STAFF_DESK_ENABLED` is off. */
export function DeskOff() {
  return (
    <EmptyState
      headingAs="h1"
      icon={<Power className="h-6 w-6" />}
      title="The Desk is switched off"
      body="No new booking or payment can start here. Use Inquiries until an admin switches it on."
      action={
        <ButtonLink href="/admin/inquiries" variant="outline">
          Go to Inquiries
        </ButtonLink>
      }
    />
  );
}
