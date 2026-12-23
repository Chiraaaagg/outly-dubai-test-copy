"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { openLead } from "@/app/admin/_actions/desk";
import { Button } from "@/components/ui/button";
import { holdFocus, reach, refusalText } from "./reach";

/** Opens an existing lead on the Desk and goes to its booking. Used by the search, the phone match and the lead's page. */
export function useOpenLead() {
  const router = useRouter();
  const running = useRef(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async (inquiryId: string) => {
    if (running.current) return;
    running.current = true;
    const giveBackFocus = holdFocus();
    setOpening(true);
    setError(null);
    const r = await reach(() => openLead(inquiryId));
    // On success the button stays busy until the booking screen replaces this page.
    if (r.ok) return router.push(`/admin/desk/${r.data.fileId}`);
    running.current = false;
    setOpening(false);
    setError(refusalText(r));
    giveBackFocus();
  };
  return { open, opening, error };
}

/** "Book with TravelDesk" on a lead's page. */
export function OpenLeadButton({ inquiryId }: { inquiryId: string }) {
  const { open, opening, error } = useOpenLead();
  return (
    <div>
      <Button variant="outline" loading={opening} loadingLabel="Opening" onClick={() => void open(inquiryId)}>
        Book with TravelDesk
      </Button>
      <p role="alert" className="max-w-64 text-sm font-semibold text-danger not-empty:mt-1.5">
        {error}
      </p>
    </div>
  );
}
