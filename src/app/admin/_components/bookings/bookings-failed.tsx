"use client";

import { useRouter } from "next/navigation";
import { ErrorState } from "@/components/ui/primitives";

export function BookingsFailed() {
  const router = useRouter();
  return <ErrorState title="The bookings did not load" body="Your filters are kept." onRetry={() => router.refresh()} />;
}
