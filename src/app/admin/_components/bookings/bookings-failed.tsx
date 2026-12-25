"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { ErrorState } from "@/components/ui/primitives";

export function BookingsFailed() {
  const router = useRouter();
  const pressed = useRef(false);
  // This is gone once the list is there, and the focus with it: the search is where work goes on.
  useEffect(
    () => () => {
      if (pressed.current) window.setTimeout(() => document.activeElement === document.body && document.getElementById("f-q")?.focus(), 0);
    },
    [],
  );
  return <ErrorState title="The bookings did not load" body="Your filters are kept." onRetry={() => {
        pressed.current = true;
        router.refresh();
      }}
    />;
}
