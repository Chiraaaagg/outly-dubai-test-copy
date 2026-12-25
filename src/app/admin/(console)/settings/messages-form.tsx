"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { AFTER_TICKET_LINE_MAX } from "@/lib/ticket-lines";
import { updateSettingAction, type UpdateSettingResult } from "../../_actions/settings";
import { FormField, INPUT_CLASS, Panel } from "../../_components/ui";

/** The section "Messages" (doc 34 §3.6): the selling line of the WhatsApp ticket message. */
export function MessagesForm({ line }: { line: string }) {
  const [state, action, pending] = useActionState<UpdateSettingResult | null, FormData>(updateSettingAction, null);
  const error = state && !state.ok ? state.fields?.line : undefined;
  // Not `<form action>`: React would reset the typed line after a refusal.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
  return (
    <Panel title="Messages" sub="What we add to messages to clients.">
      <form onSubmit={submit} className="space-y-4">
        <input type="hidden" name="key" value="messages" />
        {state && !state.ok && !error && (
          <Alert tone="danger" title={state.message}>
            {state.recovery}
          </Alert>
        )}
        {state?.ok && (
          <Alert tone="success" title="Saved">
            Live within a minute.
          </Alert>
        )}
        <FormField label="Line after the ticket" htmlFor="after-ticket" hint="Added to the WhatsApp ticket message only, not to the email. Leave empty for none." error={error}>
          <textarea
            id="after-ticket"
            name="line"
            rows={2}
            maxLength={AFTER_TICKET_LINE_MAX}
            defaultValue={line}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "after-ticket-error" : "after-ticket-hint"}
            className={`${INPUT_CLASS} py-2.5`}
          />
        </FormField>
        <div className="flex justify-end">
          <Button type="submit" variant="secondary" loading={pending} loadingLabel="Saving…">
            Save messages
          </Button>
        </div>
      </form>
    </Panel>
  );
}
