import { PageHeader } from "@/app/admin/_components/ui";
import { Skeleton } from "@/components/ui/primitives";

/** The title is the same for everyone here: who may see all is not known yet. */
export default function AllBookingsLoading() {
  return (
    <>
      <PageHeader title="Bookings" sub="Search by name, phone or reference, or pick a travel date." />
      <p role="status" className="sr-only">
        Loading bookings
      </p>
      <Skeleton className="h-56 rounded-[var(--radius-card)]" />
      <Skeleton className="mt-4 h-96 rounded-[var(--radius-card)]" />
    </>
  );
}
