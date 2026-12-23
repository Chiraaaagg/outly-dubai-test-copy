import { PageHeader } from "@/app/admin/_components/ui";
import { Skeleton } from "@/components/ui/primitives";

export default function DeskSalesLoading() {
  return (
    <>
      <PageHeader title="Sales to review" />
      <p role="status" className="sr-only">
        Loading the sales
      </p>
      <Skeleton className="h-64 rounded-[var(--radius-card)]" />
    </>
  );
}
