"use client";

import { useState } from "react";
import type { ActionResult } from "@/app/admin/_actions/result";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import type { DeskFileView } from "@/server/staffdesk/contracts";
import { ClientPhone, phoneProblem } from "../home/client-phone";
import { refusalText } from "../home/reach";

export interface ClientInput {
  name: string;
  phoneE164: string;
  email?: string;
}

/** Name, phone and email of the client. A refused save keeps everything that was typed. */
export function ClientForm({ client, onSave, onDone }: { client: DeskFileView["client"]; onSave: (c: ClientInput) => Promise<ActionResult<void> | null>; onDone: () => void }) {
  const [name, setName] = useState(client.name);
  const [phone, setPhone] = useState(client.phoneFull ?? "");
  const [email, setEmail] = useState(client.email ?? "");
  const [errors, setErrors] = useState<{ name?: string; phone?: string; email?: string }>({});
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const typed = email.trim();
    const problems = {
      name: name.trim().length < 2 ? "Type the client's name." : undefined,
      phone: phoneProblem(phone) ?? undefined,
      email: typed && !/^\S+@\S+\.\S+$/.test(typed) ? "Check the address, or leave it empty." : undefined,
    };
    setErrors(problems);
    setRefused(null);
    if (problems.name || problems.phone || problems.email) return;
    setSaving(true);
    const result = await onSave({ name: name.trim(), phoneE164: phone, ...(typed ? { email: typed } : {}) });
    setSaving(false);
    if (!result) return;
    if (result.ok) return onDone();
    const f = result.fields;
    if (f?.name || f?.phoneE164 || f?.email) setErrors({ name: f.name, phone: f.phoneE164, email: f.email });
    else setRefused(refusalText(result));
  };

  return (
    <form
      noValidate
      className="grid max-w-lg gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="Name" required autoComplete="off" value={name} onValueChange={setName} error={errors.name} />
      <ClientPhone value={phone} onChange={setPhone} error={errors.phone} />
      <Field label="Email" hint="Needed to email the ticket" type="email" autoComplete="off" value={email} onValueChange={setEmail} error={errors.email} />
      {refused ? (
        <p role="alert" className="text-sm font-semibold text-[var(--color-danger)]">
          {refused}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" loading={saving} loadingLabel="Saving">
          Save client
        </Button>
        <Button type="button" variant="ghost" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
