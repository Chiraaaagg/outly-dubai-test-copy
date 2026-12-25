"use client";

import { Check } from "lucide-react";
import { startTransition, useActionState, useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { AFTER_TICKET_LINE_MAX } from "@/lib/ticket-lines";
import { updateSettingAction, type UpdateSettingResult } from "../../_actions/settings";
import { FormField, INPUT_CLASS, Panel } from "../../_components/ui";

const noChange = () => () => {};

/** The section "Messages" (doc 34 §3.6): the selling line of the WhatsApp ticket message. */
export function MessagesForm({ line }: { line: string }) {
  const [state, action, pending] = useActionState<UpdateSettingResult | null, FormData>(updateSettingAction, null);
  // What was said about the last save is over once the line changes, or is saved again.
  const [typing, setTyping] = useState(false);
  const said = typing || pending ? null : state;
  const error = said && !said.ok ? said.fields?.line : undefined;
  // Pressed before the page is ready, the browser would send the form itself: nothing saved, and the text in the address.
  const ready = useSyncExternalStore(noChange, () => true, () => false);
  // The button was switched off while it saved, and lost the focus.
  useEffect(() => {
    if (state && document.activeElement === document.body) document.getElementById(state.ok || !state.fields?.line ? "messages-save" : "after-ticket")?.focus();
  }, [state]);
  // Not `<form action>`: React would reset the typed line after a refusal.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setTyping(false);
    startTransition(() => action(fd));
  };
  return (
    <Panel title="Messages" sub="What we add to messages to clients.">
      <form onSubmit={submit} className="space-y-4">
        <input type="hidden" name="key" value="messages" />
        {said && !said.ok && !error && (
          <Alert tone="danger" title={said.message}>
            {said.recovery}
          </Alert>
        )}
        {said?.ok && (
          <Alert tone="success" title="Saved" icon={<Check className="h-4.5 w-4.5" />}>
            Live within a minute.
          </Alert>
        )}
        <FormField label="Line after the ticket" htmlFor="after-ticket" hint="Added to the WhatsApp ticket message only, not to the email. Leave empty for none." error={error}>
          <textarea
            id="after-ticket"
            name="line"
            rows={2}
            readOnly={pending}
            maxLength={AFTER_TICKET_LINE_MAX}
            defaultValue={line}
            onChange={() => setTyping(true)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "after-ticket-error" : "after-ticket-hint"}
            className={`${INPUT_CLASS} py-2.5`}
          />
        </FormField>
        <div className="flex justify-end">
          <Button id="messages-save" type="submit" variant="secondary" disabled={!ready} loading={pending} loadingLabel="Saving…">
            Save messages
          </Button>
        </div>
      </form>
    </Panel>
  );
}
