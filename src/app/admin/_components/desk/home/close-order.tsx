"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { closeDeskOrder } from "@/app/admin/_actions/desk";
import { FormField, INPUT_CLASS, Panel } from "@/app/admin/_components/ui";
import { Button } from "@/components/ui/button";
import { holdFocus, reach, refusalText } from "./reach";

/**
 * "Close desk order" on a booking's page, for admins: frees a client whose
 * payment was stopped for a person, once that payment was cleared. The page
 * keeps this mounted for every Desk order, so the answer stays on screen after
 * the order stops being closable.
 */
export function CloseDeskOrder({ orderId, canClose }: { orderId: string; canClose: boolean }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [closed, setClosed] = useState(false);
  const running = useRef(false);
  const answer = useRef<HTMLParagraphElement>(null);

  if (!canClose && !closed) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (running.current || closed) return;
    running.current = true;
    const giveBackFocus = holdFocus();
    setClosing(true);
    setError(null);
    const r = await reach(() => closeDeskOrder(orderId, code));
    running.current = false;
    setClosing(false);
    // A code works once: the next try needs a new one.
    setCode("");
    if (!r.ok) {
      setError(r.fields ? (Object.values(r.fields)[0] ?? refusalText(r)) : refusalText(r));
      return giveBackFocus();
    }
    setClosed(true);
    // The form with the pressed button is gone; its answer takes the focus.
    answer.current?.focus();
    router.refresh();
  };

  return (
    <Panel title="Close desk order" sub={closed ? undefined : "The stopped payment was cleared. Close this order so the client can pay for a new one."}>
      {closed ? null : (
        <form method="post" onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <FormField label="Authenticator code" htmlFor="close-order-code" error={error ?? undefined}>
            <input
              id="close-order-code"
              name="totpCode"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "close-order-code-error" : undefined}
              className={`${INPUT_CLASS} max-w-40`}
            />
          </FormField>
          <Button type="submit" variant="secondary" loading={closing} loadingLabel="Closing">
            Close desk order
          </Button>
        </form>
      )}
      <p ref={answer} tabIndex={-1} role="status" className="text-sm font-semibold text-ink-900 outline-none">
        {closed ? "Closed. A new payment can be started." : ""}
      </p>
    </Panel>
  );
}
