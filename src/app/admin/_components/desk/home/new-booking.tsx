"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createBooking, leadForPhone } from "@/app/admin/_actions/desk";
import { Panel } from "@/app/admin/_components/ui";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Alert } from "@/components/ui/primitives";
import { supplierGuestName } from "@/lib/guest-name";
import type { DeskLead } from "@/server/staffdesk/contracts";
import { ClientPhone, phoneProblem } from "./client-phone";
import { LeadSearch } from "./lead-search";
import { useOpenLead } from "./open-lead";
import { holdFocus, reach, refusalText } from "./reach";

export interface ClientInput {
  name: string;
  phone: string;
  email: string;
}
export type ClientErrors = Partial<Record<keyof ClientInput, string>>;

const FIELDS = ["name", "phone", "email"] as const;
const PHONE_LOOKUP_MS = 400;

function nameProblem(name: string): string | null {
  if (name.trim().length < 2) return "Type the client's name.";
  // The operator prints this name on the ticket and takes Latin letters only.
  return supplierGuestName(name) === null ? "Write the name in English letters, as on the passport." : null;
}

/** The form's own check, before anything is sent. The server checks again. */
export function clientErrors(c: ClientInput): ClientErrors {
  const errors: ClientErrors = {};
  const name = nameProblem(c.name);
  const phone = phoneProblem(c.phone);
  if (name) errors.name = name;
  if (phone) errors.phone = phone;
  if (c.email.trim() && !/^\S+@\S+\.\S+$/.test(c.email.trim())) errors.email = "Check the address, or leave it empty.";
  return errors;
}

/** The server's field errors under this form's field names. */
export function serverErrors(fields: Record<string, string> | undefined): ClientErrors {
  const errors: ClientErrors = {};
  if (fields?.name) errors.name = fields.name;
  if (fields?.phoneE164) errors.phone = fields.phoneE164;
  if (fields?.email) errors.email = fields.email;
  return errors;
}

function newKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `desk-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

export function NewBooking() {
  const router = useRouter();
  const nameField = useRef<HTMLInputElement>(null);
  const [client, setClient] = useState<ClientInput>({ name: "", phone: "", email: "" });
  const [errors, setErrors] = useState<ClientErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const running = useRef(false);
  // One key per filled-in form: a second press, or a retry after a lost answer, gives the same booking.
  const key = useRef({ of: "", value: "" });

  useEffect(() => nameField.current?.focus({ preventScroll: true }), []);

  const set = (field: keyof ClientInput) => (value: string) => {
    setClient((c) => ({ ...c, [field]: value }));
    setErrors((e) => (e[field] ? { ...e, [field]: undefined } : e));
  };

  const show = (next: ClientErrors) => {
    setErrors(next);
    const first = FIELDS.find((f) => next[f]);
    if (first) document.getElementById(`client-${first}`)?.focus();
    return Boolean(first);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (running.current) return;
    setFailure(null);
    if (show(clientErrors(client))) return;

    running.current = true;
    const giveBackFocus = holdFocus();
    setStarting(true);
    const input = { name: client.name.trim(), phoneE164: client.phone, email: client.email.trim() || undefined };
    const of = JSON.stringify(input);
    if (key.current.of !== of) key.current = { of, value: newKey() };
    const r = await reach(() => createBooking({ ...input, idempotencyKey: key.current.value }));
    // On success the button stays busy until the booking screen replaces this page.
    if (r.ok) return router.push(`/admin/desk/${r.data.fileId}`);
    running.current = false;
    setStarting(false);
    if (show(serverErrors(r.fields))) return;
    setFailure(refusalText(r));
    giveBackFocus();
  };

  return (
    <Panel title="New booking" actions={<LeadSearch />}>
      <form noValidate method="post" onSubmit={submit} className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[1fr_1.15fr_1fr_auto]">
        <Field
          ref={nameField}
          id="client-name"
          label="Name"
          required
          autoComplete="off"
          maxLength={100}
          value={client.name}
          onValueChange={set("name")}
          onBlur={() => {
            const problem = client.name.trim() ? nameProblem(client.name) : null;
            if (problem) setErrors((e) => ({ ...e, name: problem }));
          }}
          error={errors.name}
        />
        <ClientPhone id="client-phone" value={client.phone} onChange={set("phone")} error={errors.phone} />
        <Field id="client-email" label="Email" type="email" autoComplete="off" maxLength={254} value={client.email} onValueChange={set("email")} error={errors.email} />
        <Button type="submit" loading={starting} loadingLabel="Starting" className="min-h-12 md:mt-[1.7rem]">
          Start booking
        </Button>
      </form>
      <PhoneMatch phone={client.phone} />
      {failure ? (
        <Alert tone="danger" className="mt-4">
          {failure}
        </Alert>
      ) : null}
    </Panel>
  );
}

/** The quiet offer for a phone that already has an open lead. The form works the same whether it is used or not. */
export function LeadOffer({ lead, opening, onOpen }: { lead: DeskLead; opening: boolean; onOpen: () => void }) {
  return (
    <span className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-700">
      <span>
        {lead.deskFile ? "This phone already has a booking on the Desk" : "This phone has an open lead"}: <strong className="text-ink-900">{lead.name}</strong>, {lead.reference}.
      </span>
      <Button type="button" variant="outline" size="sm" loading={opening} loadingLabel="Opening" onClick={onOpen}>
        {lead.deskFile ? "Open it" : "Use it"}
      </Button>
    </span>
  );
}

function PhoneMatch({ phone }: { phone: string }) {
  const { open, opening, error } = useOpenLead();
  const [match, setMatch] = useState<{ phone: string; lead: DeskLead } | null>(null);

  useEffect(() => {
    if (phoneProblem(phone)) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      const r = await reach(() => leadForPhone(phone));
      // A failed lookup says nothing: this is a hint, and the booking can start without it.
      if (current && r.ok) setMatch(r.data ? { phone, lead: r.data } : null);
    }, PHONE_LOOKUP_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [phone]);

  const lead = match?.phone === phone ? match.lead : null;
  return (
    <>
      <div role="status">{lead ? <LeadOffer lead={lead} opening={opening} onOpen={() => void open(lead.id)} /> : null}</div>
      <p role="alert" className="text-sm font-semibold text-danger not-empty:mt-1.5">
        {error}
      </p>
    </>
  );
}
