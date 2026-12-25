import { PageHeader } from "@/app/admin/_components/ui";
import { Skeleton } from "@/components/ui/primitives";

export default function DeskSalesLoading() {
  return (
    <>
      <PageHeader title="Sales to review" sub="Every paid Desk sale. Nothing waits for this." />
      <p role="status" className="sr-only">
        Loading the sales
      </p>
      <Skeleton className="h-11 rounded-[var(--radius-control)]" />
      <Skeleton className="mt-4 h-28 rounded-[var(--radius-card)]" />
      <Skeleton className="mt-4 h-72 rounded-[var(--radius-card)]" />
    </>
  );
}
