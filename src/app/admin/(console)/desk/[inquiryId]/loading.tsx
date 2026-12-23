import { Skeleton } from "@/components/ui/primitives";

export default function DeskBookingLoading() {
  return (
    <>
      <p role="status" className="sr-only">
        Loading the booking
      </p>
      <Skeleton className="mb-5 h-9 w-56 max-w-full rounded-[var(--radius-control)]" />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22.5rem]">
        <Skeleton className="h-96 rounded-[var(--radius-card)]" />
        <Skeleton className="h-64 rounded-[var(--radius-card)]" />
      </div>
    </>
  );
}
