import { Power } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/** Every Desk page while `STAFF_DESK_ENABLED` is off. `inquiries`: this person can open Inquiries, so it is a way on for them. */
export function DeskOff({ inquiries }: { inquiries: boolean }) {
  return (
    <EmptyState
      headingAs="h1"
      icon={<Power className="h-6 w-6" />}
      title="The Desk is switched off"
      body={inquiries ? "No new booking or payment can start here. Use Inquiries until an admin switches it on." : "No new booking or payment can start here until an admin switches it on."}
      action={
        <ButtonLink href={inquiries ? "/admin/inquiries" : "/admin"} variant="outline">
          {inquiries ? "Go to Inquiries" : "Go to the dashboard"}
        </ButtonLink>
      }
    />
  );
}
