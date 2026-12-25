"use client";

import { useEffect, useId, useRef, useState } from "react";
import { addTeamNote } from "@/app/admin/_actions/desk-notes";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { NOTE_MAX, NOTES_SHOWN, type TeamNote } from "@/server/staffdesk/after-sale-contracts";
import { fmtDayTime } from "../format";
import { refusalText } from "../home/reach";
import { useRunner, type Refusal } from "./use-desk-file";

/** What went wrong with the note. Without an answer, or with an unknown error, trying again is the only advice. */
export function noteError(refusal: Refusal): string {
  if (refusal.code === "unreachable" || refusal.code === "error") return "The note was not saved. Try again.";
  return `The note was not saved. ${refusal.fields?.text ? `${refusal.fields.text}.` : refusalText(refusal)}`;
}

/**
 * Notes for the team (doc 34 §3.2): add only, in every phase of the booking. What is typed lives
 * here, so it outlasts the page's quiet refreshes, a failed save and folding the block.
 */
export function TeamNotes({ fileId, notes }: { fileId: string; notes: TeamNote[] }) {
  const { run } = useRunner();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const body = useId();
  const focus = () => form.current?.querySelector("textarea")?.focus();
  useEffect(() => {
    if (open) focus();
  }, [open]);

  const save = async () => {
    // Before the button switches off: a switched-off control loses the focus.
    focus();
    if (!text.trim()) return;
    setSpoken("");
    setError(null);
    setSaving(true);
    const result = await run("note", () => addTeamNote({ fileId, text }));
    // The second press of a double press: the first one answers.
    if (!result) return;
    setSaving(false);
    if (!result.ok) return setError(noteError(result));
    setText("");
    setSpoken("Note saved.");
  };

  const shown = notes.slice(0, NOTES_SHOWN);
  const older = notes.length > NOTES_SHOWN;
  const [newest] = shown;
  return (
    <section aria-label="Notes for the team" className="min-w-0 rounded-[var(--radius-card)] border border-ink-200 bg-paper">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? body : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-12 w-full items-center justify-between gap-4 rounded-[var(--radius-card)] px-5 text-left text-sm font-semibold"
      >
        <span className="shrink-0">{newest ? `Notes for the team (${shown.length}${older ? "+" : ""})` : open ? "Notes for the team" : "Add a note for the team"}</span>
        {!open && newest ? <span className="min-w-0 truncate font-normal text-ink-600">{newest.text.split("\n")[0]}</span> : null}
      </button>
      <p role="status" className="sr-only">
        {spoken}
      </p>
      {open ? (
        <div id={body} className="space-y-4 border-t border-ink-200 px-5 py-4">
          {newest ? (
            <ol className="space-y-3 text-sm">
              {shown.map((n) => (
                <li key={n.id}>
                  <p className="break-words text-ink-600">
                    {n.who}, <time dateTime={n.at}>{fmtDayTime(n.at)}</time>
                  </p>
                  <p className="mt-0.5 break-words whitespace-pre-line text-ink-900">{n.text}</p>
                </li>
              ))}
            </ol>
          ) : null}
          {older ? <p className="text-sm text-ink-600">Older notes are on the lead page.</p> : null}
          <form
            ref={form}
            noValidate
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field
              as="textarea"
              label="Note"
              required
              hint="Only our team sees this. It is never sent to the client."
              rows={4}
              maxLength={NOTE_MAX}
              readOnly={saving}
              value={text}
              onValueChange={(v) => {
                setText(v);
                setError(null);
              }}
              error={error ?? undefined}
              aria-describedby={`${body}-count`}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void save();
                }
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p id={`${body}-count`} className="text-sm text-ink-600 tnum">
                {text.length} of {NOTE_MAX}
              </p>
              <Button type="submit" variant="secondary" className="max-sm:w-full" disabled={!text.trim()} loading={saving} loadingLabel="Saving">
                Save note
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}
