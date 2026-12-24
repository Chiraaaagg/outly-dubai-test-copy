import { PageHeader } from "@/app/admin/_components/ui";
import { Skeleton } from "@/components/ui/primitives";

export default function DeskLoading() {
  return (
    <>
      <PageHeader title="Desk" sub="Book an activity for a client." />
      <p role="status" className="sr-only">
        Loading the Desk
      </p>
      <Skeleton className="h-44 rounded-[var(--radius-card)]" />
      <Skeleton className="mt-8 h-48 rounded-[var(--radius-card)]" />
    </>
  );
}
