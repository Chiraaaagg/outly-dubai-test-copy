import { Alert } from "@/components/ui/primitives";
import { DESK_REFUSALS, type DeskSellStop } from "@/server/staffdesk/contracts";

const WAY_ON: Record<DeskSellStop, string> = {
  limits_missing: "Until then nobody can take a payment.",
  not_pilot_user: "You can prepare a booking and hand it over to a colleague who is.",
};

/** Said once on the Desk home and once beside the price, so nobody finds out at the payment. */
export function SellStop({ stop, className }: { stop: DeskSellStop; className?: string }) {
  return (
    <Alert tone="info" title={DESK_REFUSALS[stop]} className={className}>
      {WAY_ON[stop]}
    </Alert>
  );
}
