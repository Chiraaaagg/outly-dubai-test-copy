"use client";

import { useEffect } from "react";
import { PageHeader } from "@/app/admin/_components/ui";
import { ButtonLink } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/primitives";

/**
 * Error boundary of the Desk pages. It cannot see whether a payment is open, so
 * it never says that nothing was charged or booked.
 */
export default function DeskError({ error, reset, retry }: { error: Error & { digest?: string }; reset: () => void; retry?: () => void }) {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error("[desk error]", error);
  }, [error]);
  return (
    <>
      <PageHeader title="Desk" />
      <ErrorState
        title="This page did not load"
        body={`Try again. If a payment or link was open, check the booking before you take other money.${error.digest ? ` Reference: ${error.digest}` : ""}`}
        // `retry` asks the server again; `reset` alone would only draw the failed page once more.
        onRetry={retry ?? reset}
        action={
          <ButtonLink href="/admin/desk" variant="outline" size="sm">
            Back to the Desk
          </ButtonLink>
        }
      />
    </>
  );
}
