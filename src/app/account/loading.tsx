import { RowSkeleton } from "@/components/ui/skeleton";

/**
 * Account pages while their records load (preview spec P22, FR-49): the tabs
 * stay (the layout renders them), the page area shows three row skeletons
 * with the account row's box, announced once.
 */
export default function AccountLoading() {
  return <RowSkeleton count={3} label="Loading your account" />;
}
