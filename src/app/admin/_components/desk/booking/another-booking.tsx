"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createBooking } from "@/app/admin/_actions/desk";
import { Button, ButtonLink } from "@/components/ui/button";
import type { DeskFileView } from "@/server/staffdesk/contracts";
import { holdFocus, reach, refusalText } from "../home/reach";

/** A booked file never sells again. The next activity is a new booking with the same client's details. */
export function AnotherBooking({ client }: { client: DeskFileView["client"] }) {
  const router = useRouter();
  const running = useRef(false);
  // One key for this button: a second press, or a retry after a lost answer, gives the same new booking.
  const key = useRef<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { name, phoneFull, email } = client;

  if (!phoneFull)
    return (
      <ButtonLink block variant="outline" href="/admin/desk">
        New booking
      </ButtonLink>
    );

  const start = async () => {
    if (running.current) return;
    running.current = true;
    const giveBackFocus = holdFocus();
    setStarting(true);
    setProblem(null);
    const idempotencyKey = (key.current ??= crypto.randomUUID());
    const r = await reach(() => createBooking({ name, phoneE164: phoneFull, email: email ?? undefined, idempotencyKey }));
    // On success the button stays busy until the new booking replaces this page.
    if (r.ok) return router.push(`/admin/desk/${r.data.fileId}`);
    running.current = false;
    setStarting(false);
    setProblem(refusalText(r));
    giveBackFocus();
  };

  return (
    <div className="border-t border-ink-200 pt-4">
      <Button block variant="outline" loading={starting} loadingLabel="Starting" onClick={() => void start()}>
        Start another booking for this client
      </Button>
      <p role="alert" className="text-sm font-semibold text-[var(--color-danger)] not-empty:mt-1.5">
        {problem}
      </p>
    </div>
  );
}
