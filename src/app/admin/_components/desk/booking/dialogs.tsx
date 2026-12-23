"use client";

import { useEffect, useState } from "react";
import { cancelPayment, colleagues, handOver, moveToManual, withdrawApproval } from "@/app/admin/_actions/desk";
import type { ActionResult } from "@/app/admin/_actions/result";
import { Button } from "@/components/ui/button";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Sheet } from "@/components/ui/sheet";
import { DESK_REFUSALS } from "@/server/staffdesk/contracts";
import { reach, refusalText } from "../home/reach";
import type { Runner } from "./use-desk-file";

type Person = { id: string; name: string; manager: boolean };

function Problem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="mt-4 text-sm font-semibold text-[var(--color-danger)]">
      {text}
    </p>
  ) : null;
}

export function HandOverDialog({ fileId, runner, onClose }: { fileId: string; runner: Runner; onClose: () => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [to, setTo] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let over = false;
    void (async () => {
      const result = await reach(() => colleagues(fileId));
      if (over) return;
      setPeople(result.ok ? result.data : []);
      if (!result.ok) setProblem(refusalText(result));
    })();
    return () => {
      over = true;
    };
  }, [fileId]);

  const go = async () => {
    setProblem(null);
    const result = await runner.run("handover", () => handOver(fileId, to));
    if (result?.ok) onClose();
    else if (result) setProblem(refusalText(result));
  };
  return (
    <Sheet
      open
      onClose={onClose}
      variant="dialog"
      title="Hand over this booking"
      description="The link, payment and approval stay the same. The client notices nothing."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!to || runner.busy !== null} loading={runner.busy === "handover"} loadingLabel="Handing over" onClick={() => void go()}>
            Hand over
          </Button>
        </div>
      }
    >
      {people === null ? (
        <p className="text-sm text-ink-600">Loading colleagues</p>
      ) : people.length ? (
        <RadioCardGroup label="Who takes it?" value={to} onValueChange={setTo}>
          {people.map((p) => (
            <RadioCard key={p.id} value={p.id} label={p.name} description={p.manager ? "Can approve" : undefined} />
          ))}
        </RadioCardGroup>
      ) : problem ? null : (
        <p className="text-sm text-ink-700">No colleague can take it right now.</p>
      )}
      <Problem text={problem} />
    </Sheet>
  );
}

export function WithdrawDialog({ fileId, runner, onClose }: { fileId: string; runner: Runner; onClose: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const go = async () => {
    setProblem(null);
    const result = await runner.run("withdraw", () => withdrawApproval(fileId));
    if (result?.ok) onClose();
    else if (result) setProblem(refusalText(result));
  };
  return (
    <Sheet
      open
      onClose={onClose}
      variant="dialog"
      title="Withdraw this approval?"
      description="No payment or link can use it any more."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Back
          </Button>
          <Button disabled={runner.busy !== null} loading={runner.busy === "withdraw"} loadingLabel="Withdrawing" onClick={() => void go()}>
            Withdraw approval
          </Button>
        </div>
      }
    >
      <p className="text-sm text-ink-700">The booking needs a new approval before the client can pay.</p>
      <Problem text={problem} />
    </Sheet>
  );
}

export const MANUAL_REASONS = ["Wants to pay cash", "Wants a bank transfer", "Wants to pay by UPI", "No phone or no data"] as const;

/** Closes the open payment first; the booking moves only once the payment company says the page is closed. */
export async function cancelThenMove(fileId: string, reason: string, paymentOpen: boolean): Promise<ActionResult<void>> {
  if (paymentOpen) {
    const closed = await cancelPayment(fileId);
    if (!closed.ok) return closed;
    if (closed.data.result !== "cancelled")
      return { ok: false, code: "payment_unsettled", message: DESK_REFUSALS.payment_unsettled, recovery: "Move it to the manual form once the page is closed." };
  }
  return moveToManual(fileId, reason);
}

export function ManualDialog({ fileId, paymentOpen, runner, onClose }: { fileId: string; paymentOpen: boolean; runner: Runner; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const go = async () => {
    setProblem(null);
    const result = await runner.run("manual", () => cancelThenMove(fileId, reason, paymentOpen));
    if (result?.ok) onClose();
    else if (result) setProblem(refusalText(result));
  };
  return (
    <Sheet
      open
      onClose={onClose}
      variant="dialog"
      title="Client cannot pay by card"
      description={paymentOpen ? "We close this payment page first. Then a team lead, operations or an admin finishes the booking in the manual form." : "A team lead, operations or an admin finishes the booking in the manual form."}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Back
          </Button>
          <Button disabled={!reason || runner.busy !== null} loading={runner.busy === "manual"} loadingLabel="Moving" onClick={() => void go()}>
            Move to manual form
          </Button>
        </div>
      }
    >
      <RadioCardGroup label="Why?" value={reason} onValueChange={setReason}>
        {MANUAL_REASONS.map((r) => (
          <RadioCard key={r} value={r} label={r} />
        ))}
      </RadioCardGroup>
      <Problem text={problem} />
    </Sheet>
  );
}
