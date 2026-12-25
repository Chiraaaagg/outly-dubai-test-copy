"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { openChangeRequest } from "@/app/admin/_actions/change-requests";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Sheet } from "@/components/ui/sheet";
import { CHANGE_DETAILS_MAX, CHANGE_DETAILS_MIN, CHANGE_KINDS, type ChangeKind, type ChangeRequestView, type ChangeSlot } from "@/server/staffdesk/after-sale-contracts";
import { failText } from "../../bookings/change-text";
import { dateKey } from "../format";
import { holdFocus, reach } from "../home/reach";

const KINDS = Object.keys(CHANGE_KINDS) as ChangeKind[];
/** Full screen on phones, the console's centred dialog from 640 px. */
const PHONE_FULL = "max-sm:m-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-none max-sm:rounded-none";

/** What the client wants changed (doc 34 section 3.3). It records the wish and promises nothing. */
export function ChangeSheet({ slot, onClose, onSaved }: { slot: Pick<ChangeSlot, "orderItemId" | "what">; onClose: () => void; onSaved: (request: ChangeRequestView) => void }) {
  const router = useRouter();
  const [kind, setKind] = useState<ChangeKind | "">("");
  const [wantedDate, setWantedDate] = useState("");
  const [details, setDetails] = useState("");
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [dateProblem, setDateProblem] = useState<string | undefined>();
  const form = useRef<HTMLFormElement>(null);
  // Refs, not state: the second press of a double press comes before the next render.
  const lock = useRef(false);
  const arrow = useRef(false);
  const short = details.trim().length < CHANGE_DETAILS_MIN;
  // Not `change-<id>`: that is the panel's place on the booking page (change-panel.tsx), and a button finds its form by the id.
  const formId = `change-form-${slot.orderItemId}`;

  const save = async () => {
    setTried(true);
    setProblem(null);
    setDateProblem(undefined);
    if (!kind) return form.current?.querySelector<HTMLElement>("[role=radio]")?.focus();
    if (short) return form.current?.querySelector("textarea")?.focus();
    if (lock.current) return;
    lock.current = true;
    const giveBackFocus = holdFocus();
    setSaving(true);
    const result = await reach(() => openChangeRequest({ orderItemId: slot.orderItemId, kind, wantedDate: kind === "date" && wantedDate ? wantedDate : undefined, details: details.trim() }));
    lock.current = false;
    setSaving(false);
    if (result.ok && result.data.mine) return onSaved(result.data);
    // One request at a time: a colleague was first, and what was typed here is not in theirs.
    setProblem(result.ok ? `${result.data.askedBy} already recorded a change for this booking, so yours was not recorded. Copy your text into a note for the team.` : failText(result, "The request was not recorded."));
    if (result.ok) router.refresh();
    else setDateProblem(result.fields?.wantedDate);
    giveBackFocus();
  };

  return (
    <Sheet
      open
      // Closed while it records, nobody would learn that it failed.
      onClose={() => {
        if (!lock.current) onClose();
      }}
      variant="dialog"
      className={PHONE_FULL}
      title="Client asks for a change"
      description={slot.what}
      footer={
        <>
          {problem ? (
            <p role="alert" className="mb-3 text-sm font-semibold text-[var(--color-danger)]">
              {problem}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              Back
            </Button>
            <Button type="submit" form={formId} loading={saving} loadingLabel="Recording">
              Record request
            </Button>
          </div>
        </>
      }
    >
      <form
        id={formId}
        ref={form}
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {/* The Sheet keeps arrow keys from reaching the document, where the radio group listens, so the choice follows the focus here. */}
        <div
          onKeyDownCapture={(e) => void (arrow.current = e.key.startsWith("Arrow"))}
          onKeyUpCapture={() => void (arrow.current = false)}
          onFocusCapture={(e) => {
            if (arrow.current && e.target.getAttribute("role") === "radio") setKind(e.target.getAttribute("value") as ChangeKind);
          }}
        >
          <RadioCardGroup label="What should change" value={kind} onValueChange={(v) => setKind(v as ChangeKind)}>
            {KINDS.map((k) => (
              <RadioCard key={k} value={k} label={CHANGE_KINDS[k]} />
            ))}
          </RadioCardGroup>
          {tried && !kind ? (
            <p role="alert" className="mt-2 text-sm font-semibold text-[var(--color-danger)]">
              Choose what should change.
            </p>
          ) : null}
        </div>
        {kind === "date" ? <Field label="New date" type="date" min={dateKey()} value={wantedDate} onValueChange={setWantedDate} error={dateProblem} /> : null}
        <Field
          as="textarea"
          label="What the client asked for"
          required
          rows={4}
          maxLength={CHANGE_DETAILS_MAX}
          value={details}
          onValueChange={setDetails}
          error={tried && short ? `Write at least ${CHANGE_DETAILS_MIN} characters.` : undefined}
        />
      </form>
    </Sheet>
  );
}
