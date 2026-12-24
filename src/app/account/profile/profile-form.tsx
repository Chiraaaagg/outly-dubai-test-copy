"use client";

import { useState, useTransition } from "react";
import { Download, ShieldCheck, Trash2 } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { Button } from "@/components/ui/button";
import { Alert, Card } from "@/components/ui/primitives";
import { Field } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import type { Currency, Dietary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { requestDeletionAction, updatePreferencesAction, updateProfileAction, type ActionResult } from "../_actions";

/**
 * Profile form — three cards: details, communication preferences, your data.
 *
 * Preferences are per-channel switches, honoured as soon as they are saved
 * (consent rows, source "profile"); an opt-out that takes a business day is
 * not an opt-out.
 * Export is a plain link to `GET /api/me/export` (the browser handles the
 * download). Deletion is a two-step confirm that logs a request for ops —
 * we say plainly that it is a request, and that seven years of invoices
 * stay for tax reasons.
 *
 * Dietary chips reuse the inquiry form's pattern (21st.dev
 * @cnippet-dev/v-textarea-10: chips instead of selects).
 *
 * Batch 2 B2-5 (frontend review 140), markup only: the text fields and the
 * deletion note are the shared Field (label, "(optional)" mark, hint and an
 * announced error line tied to the control); the switches show a focus ring.
 * The actions, what they send and the wording are unchanged.
 *
 * Batch 6 B6-3 (frontend review 140, pick 28): the switches are the shared
 * `Switch` (ui/switch.tsx, adapted from halaska-studio): a 44px hit area,
 * OUTLYY's focus outline, an off track readable against white (ink-500, about
 * 5.6:1; was ink-300, 1.5:1). The card no longer says "immediately" beside a
 * Save button: changes apply once saved. What is sent is unchanged.
 */

const DIETARY_OPTIONS: { id: Dietary; label: string }[] = [
  { id: "veg", label: "Pure veg" },
  { id: "jain", label: "Jain" },
  { id: "halal", label: "Halal" },
  { id: "non-veg", label: "No restriction" },
];

export interface ProfileFormCustomer {
  fullName: string;
  email: string;
  phoneMasked: string | null;
  dietary?: Dietary;
  hotel: string;
  preferredCurrency: Currency;
}

export interface ProfileFormPreferences {
  whatsappTransactional: boolean;
  whatsappMarketing: boolean;
  email: boolean;
}

export function ProfileForm({
  customer,
  preferences,
}: {
  customer: ProfileFormCustomer;
  preferences: ProfileFormPreferences;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <DetailsCard customer={customer} />
      <PreferencesCard initial={preferences} />
      <DataCard />
    </div>
  );
}

/* ------------------------------------------------------------------ details */

function DetailsCard({ customer }: { customer: ProfileFormCustomer }) {
  const { toast, setCurrency } = useApp();
  const [pending, start] = useTransition();
  const [form, setForm] = useState({
    fullName: customer.fullName,
    email: customer.email,
    dietary: customer.dietary,
    hotel: customer.hotel,
    preferredCurrency: customer.preferredCurrency,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);

  const dirty =
    form.fullName !== customer.fullName ||
    form.email !== customer.email ||
    form.dietary !== customer.dietary ||
    form.hotel !== customer.hotel ||
    form.preferredCurrency !== customer.preferredCurrency;

  const save = () => {
    setMessage(null);
    setErrors({});
    start(async () => {
      const result: ActionResult = await updateProfileAction(form);
      if (result.ok) {
        setCurrency(form.preferredCurrency);
        toast({ tone: "success", title: "Details saved" });
      } else {
        setErrors(result.fields ?? {});
        setMessage(result.message);
      }
    });
  };

  return (
    <Card className="p-5" as="section">
      <h2 className="text-xl">Your details</h2>
      <p className="mt-1 text-sm text-ink-600">
        Pre-filled on your next inquiry so you only type the dates. Everything here is optional.
      </p>

      <form
        data-clarity-mask="true"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="mt-4 space-y-4"
        noValidate
      >
        {customer.phoneMasked ? (
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-ink-500">WhatsApp number</p>
            <p className="text-[0.95rem] font-semibold tnum text-ink-900">{customer.phoneMasked}</p>
            <p className="mt-0.5 text-xs text-ink-500">
              This is how you sign in and where we reply. To change it, message us on WhatsApp from the new number.
            </p>
          </div>
        ) : null}

        <Field
          id="pf-name"
          label="Full name"
          error={errors.fullName}
          value={form.fullName}
          autoComplete="name"
          maxLength={120}
          onValueChange={(value) => setForm({ ...form, fullName: value })}
        />

        <Field
          id="pf-email"
          label="Email"
          hint="Optional. For confirmations and invoices if you'd rather not have them on WhatsApp."
          error={errors.email}
          type="email"
          value={form.email}
          autoComplete="email"
          onValueChange={(value) => setForm({ ...form, email: value })}
        />

        <fieldset>
          <legend className="mb-1.5 text-sm font-bold text-ink-900">Food requirement</legend>
          <div className="flex flex-wrap gap-2">
            {DIETARY_OPTIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                aria-pressed={form.dietary === d.id}
                onClick={() => setForm({ ...form, dietary: form.dietary === d.id ? undefined : d.id })}
                className={cn(
                  "min-h-11 rounded-full border px-3.5 text-sm font-semibold transition-colors",
                  form.dietary === d.id
                    ? "border-ink-900 bg-ink-900 text-white"
                    : "border-ink-300 bg-paper text-ink-700 hover:border-ink-900",
                )}
              >
                {d.label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-ink-500">
            Applied to every inquiry; it changes which operator we quote.
          </p>
        </fieldset>

        <Field
          id="pf-hotel"
          label="Hotel or area"
          hint="Decides pickup coverage. Fine to leave blank until you've booked a hotel."
          error={errors.hotel}
          value={form.hotel}
          maxLength={200}
          onValueChange={(value) => setForm({ ...form, hotel: value })}
        />

        <fieldset>
          <legend className="mb-1.5 text-sm font-bold text-ink-900">Show prices in</legend>
          <div className="inline-flex rounded-full border border-ink-200 bg-paper p-0.5" role="group">
            {(["INR", "AED"] as const).map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={form.preferredCurrency === c}
                onClick={() => setForm({ ...form, preferredCurrency: c })}
                className={cn(
                  "min-h-11 rounded-full px-4 text-sm font-bold transition-colors",
                  form.preferredCurrency === c ? "bg-ink-900 text-white" : "text-ink-700 hover:bg-ink-100",
                )}
              >
                {/* "AED" without the Dirham sign: the sign only goes before a number (review 118 D3). */}
                {c === "INR" ? "₹ INR" : "AED"}
              </button>
            ))}
          </div>
        </fieldset>

        {message && (
          <Alert tone="danger" title="Not saved">
            {message}
          </Alert>
        )}

        <div className="flex items-center gap-3">
          <Button type="submit" size="md" loading={pending} loadingLabel="Saving…" disabled={!dirty}>
            Save details
          </Button>
          {!dirty && !pending && <span className="text-sm text-ink-500">Up to date</span>}
        </div>
      </form>
    </Card>
  );
}

/* -------------------------------------------------------------- preferences */

const PREF_ROWS: { key: keyof ProfileFormPreferences; label: string; hint: string }[] = [
  {
    key: "whatsappTransactional",
    label: "WhatsApp, about your trips",
    hint: "Replies to your inquiries, payment links, vouchers and day-of updates. Turning this off means we can only reach you by email.",
  },
  {
    key: "whatsappMarketing",
    label: "WhatsApp, offers and ideas",
    hint: "Seasonal inventory and price drops on things you've saved. At most one message a week; one tap turns it off.",
  },
  {
    key: "email",
    label: "Email",
    hint: "Confirmations, invoices and receipts.",
  },
];

function PreferencesCard({ initial }: { initial: ProfileFormPreferences }) {
  const { toast } = useApp();
  const [pending, start] = useTransition();
  const [prefs, setPrefs] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [message, setMessage] = useState<string | null>(null);

  const dirty = PREF_ROWS.some((r) => prefs[r.key] !== saved[r.key]);

  const save = () => {
    setMessage(null);
    start(async () => {
      const result = await updatePreferencesAction(prefs);
      if (result.ok) {
        setSaved(prefs);
        toast({ tone: "success", title: "Preferences saved" });
      } else {
        setMessage(result.message);
      }
    });
  };

  return (
    <Card className="p-5" as="section">
      <h2 className="text-xl">Communication preferences</h2>
      <p className="mt-1 text-sm text-ink-600">Saved changes apply to every message we send.</p>
      <div className="mt-4 space-y-1">
        {PREF_ROWS.map((row) => {
          const id = `pref-${row.key}`;
          return (
            <div
              key={row.key}
              className="flex min-h-11 items-start justify-between gap-4 border-b border-ink-200 py-3 last:border-0"
            >
              {/* Clicking the text toggles the switch too; the switch's name is the short label, the hint its description. */}
              <label htmlFor={id} className="min-w-0 cursor-pointer pt-1">
                <span id={`${id}-label`} className="block text-[0.95rem] font-bold text-ink-900">
                  {row.label}
                </span>
                <span id={`${id}-hint`} className="block text-xs leading-snug text-ink-600">
                  {row.hint}
                </span>
              </label>
              <Switch
                id={id}
                checked={prefs[row.key]}
                disabled={pending}
                onCheckedChange={(next) => setPrefs((p) => ({ ...p, [row.key]: next }))}
                aria-labelledby={`${id}-label`}
                aria-describedby={`${id}-hint`}
              />
            </div>
          );
        })}
      </div>

      {message && (
        <Alert tone="danger" title="Not saved" className="mt-4">
          {message}
        </Alert>
      )}

      <div className="mt-4 flex items-center gap-3">
        <Button size="md" onClick={save} loading={pending} loadingLabel="Saving…" disabled={!dirty}>
          Save preferences
        </Button>
        {!dirty && !pending && <span className="text-sm text-ink-500">Up to date</span>}
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- your data */

function DataCard() {
  const [pending, start] = useTransition();
  const [step, setStep] = useState<"idle" | "confirm" | "done">("idle");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const submit = () => {
    setMessage(null);
    start(async () => {
      const result = await requestDeletionAction({ reason: reason.trim() || undefined });
      if (result.ok) setStep("done");
      else setMessage(result.fields?.reason ?? result.message);
    });
  };

  return (
    <Card className="p-5 lg:col-span-2" as="section">
      <h2 className="flex items-center gap-2 text-xl">
        <ShieldCheck className="h-5 w-5 text-sun-500" aria-hidden="true" />
        Your data
      </h2>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-600">
        Export everything we hold about you, or ask us to delete it. A person actions deletion
        requests within a few working days. Invoices and paid bookings from the last seven years are
        kept for tax and legal reasons even after deletion, we can&apos;t remove those, and we&apos;d
        rather say so than pretend otherwise.
      </p>

      {step === "done" ? (
        <Alert tone="success" title="Deletion request logged" className="mt-4">
          We&apos;ve recorded it and someone from the team will confirm on WhatsApp once it&apos;s done.
          Nothing has been removed yet, so you can still sign in until then.
        </Alert>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          <a
            href="/api/me/export"
            download="outlyy-my-data.json"
            className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-ink-300 bg-white px-3 text-sm font-semibold text-ink-900 hover:border-ink-500 hover:bg-shell"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export my data
          </a>
          {step === "idle" && (
            <Button variant="danger" size="sm" onClick={() => setStep("confirm")}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Request deletion
            </Button>
          )}
        </div>
      )}

      {step === "confirm" && (
        <form
          data-clarity-mask="true"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="mt-4 rounded-[var(--radius-control)] border border-[color-mix(in_oklab,var(--color-danger)_30%,white)] bg-[var(--color-danger-bg)]/40 p-4"
        >
          <p className="text-sm font-bold text-ink-900">Delete this account and its inquiry history?</p>
          <p className="mt-1 text-sm text-ink-700">
            Open inquiries will be closed. If you just want fewer messages, the preferences above are
            the better tool.
          </p>
          <Field
            as="textarea"
            id="del-reason"
            label="Anything we should know?"
            className="mt-3"
            value={reason}
            maxLength={500}
            rows={2}
            onValueChange={setReason}
          />
          {message && (
            <Alert tone="danger" className="mt-3">
              {message}
            </Alert>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="submit" variant="danger" size="md" loading={pending} loadingLabel="Sending…">
              Yes, request deletion
            </Button>
            <Button type="button" variant="outline" size="md" onClick={() => setStep("idle")} disabled={pending}>
              Keep my account
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
