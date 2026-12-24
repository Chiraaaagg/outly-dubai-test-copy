"use client";

import { useActionState, useEffect, useRef, useState, useTransition, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { Sheet } from "@/components/ui/sheet";
import { createUserAction, resetCredentialsAction, updateUserAction, type CreateUserResult, type ResetCredentialsResult, type UpdateUserResult } from "../../_actions/users";
import { DataTable, FormField, INPUT_CLASS, StatusPill, fmtDateTime, type DataColumn } from "../../_components/ui";

export interface UserRow {
  id: string;
  email: string;
  fullName: string;
  status: "active" | "suspended";
  totpEnabled: boolean;
  whatsappDisplayName: string | null;
  photoUrl: string | null;
  lastLoginAt: string | null;
  roles: string[];
  /** Can this account actually receive a routed inquiry? */
  routable: boolean;
  availability: {
    status: "available" | "busy" | "away" | "offline";
    maxConcurrent: number;
    skills: string[];
    languages: string[];
    shift: string;
    title: string | null;
  } | null;
}

interface RoleOption {
  code: string;
  label: string;
}

const AVAILABILITY_TONE = { available: "success", busy: "warning", away: "neutral", offline: "neutral" } as const;

/** Why an account will never be handed an inquiry — shown on the "not routable" pill. */
export function reasonNotRoutable(u: UserRow): string {
  if (u.status !== "active") return "The account is suspended.";
  if (!u.totpEnabled) return "Two-factor enrolment is not finished, so lead routing and the assign picker skip this user.";
  if (u.roles.some((r) => r === "desk_agent" || r === "desk_approver")) return "Has a Desk role but no role that receives website inquiries. Nothing to fix if that is intended.";
  return "No role that receives inquiries (agent, agent lead, ops or admin).";
}

/** The schema's own words for an empty list are not for people. */
const NO_ROLE = "Choose at least one role. To remove someone, keep a role and set Account status to Suspended.";

export function UsersClient({ users, roleOptions }: { users: UserRow[]; roleOptions: RoleOption[] }) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [resetting, setResetting] = useState<UserRow | null>(null);
  const roleLabel = (code: string) => roleOptions.find((r) => r.code === code)?.label ?? code;

  const columns: DataColumn<UserRow>[] = [
    {
      key: "name",
      header: "Name",
      cell: (u) => (
        <div>
          <p className="font-semibold text-ink-900">{u.fullName}</p>
          <p className="text-xs text-ink-500">{u.email}</p>
        </div>
      ),
    },
    {
      key: "roles",
      header: "Roles",
      cell: (u) => (
        <div className="flex flex-wrap gap-1">
          {u.roles.map((r) => (
            <StatusPill key={r} tone={r === "admin" ? "accent" : "neutral"}>
              {roleLabel(r)}
            </StatusPill>
          ))}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (u) => (
        <div className="flex flex-wrap gap-1">
          <StatusPill tone={u.status === "active" ? "success" : "danger"}>{u.status}</StatusPill>
          <StatusPill tone={u.totpEnabled ? "info" : "warning"}>{u.totpEnabled ? "2FA on" : "2FA pending"}</StatusPill>
          {!u.routable && (
            <StatusPill tone="danger" className="cursor-help" title={reasonNotRoutable(u)}>
              not routable
            </StatusPill>
          )}
        </div>
      ),
    },
    {
      key: "availability",
      header: "Availability",
      cell: (u) =>
        u.availability ? (
          <div className="space-y-0.5">
            <StatusPill tone={AVAILABILITY_TONE[u.availability.status]}>{u.availability.status}</StatusPill>
            <p className="text-xs text-ink-500">
              {u.availability.shift} · max {u.availability.maxConcurrent}
              {u.availability.languages.length ? ` · ${u.availability.languages.join(", ")}` : ""}
            </p>
          </div>
        ) : (
          <span className="text-ink-400">—</span>
        ),
    },
    { key: "lastLogin", header: "Last sign-in", cell: (u) => <span className="tnum text-ink-700">{fmtDateTime(u.lastLoginAt)}</span> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      cell: (u) => (
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={() => setEditing(u)}>
            Edit
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setResetting(u)}>
            Reset
          </Button>
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="mb-3 flex justify-end">
        <Button variant="secondary" size="md" onClick={() => setCreating(true)}>
          New user
        </Button>
      </div>
      <DataTable columns={columns} rows={users} rowKey={(u) => u.id} caption="Staff accounts" empty="No users yet." />

      <Sheet open={creating} onClose={() => setCreating(false)} title="New user" description="A one-time password is shown once after saving. Hand it over securely; they set up two-factor on first sign-in." variant="drawer">
        <CreateUserForm roleOptions={roleOptions} onDone={() => setCreating(false)} />
      </Sheet>

      <Sheet open={editing !== null} onClose={() => setEditing(null)} title={editing ? `Edit ${editing.fullName}` : "Edit user"} variant="drawer">
        {editing && <EditUserForm key={editing.id} user={editing} roleOptions={roleOptions} onDone={() => setEditing(null)} />}
      </Sheet>

      <Sheet open={resetting !== null} onClose={() => setResetting(null)} title={resetting ? `Reset credentials for ${resetting.fullName}` : "Reset credentials"} variant="dialog">
        {resetting && <ResetCredentialsForm key={resetting.id} user={resetting} />}
      </Sheet>
    </>
  );
}

/* --------------------------------------------------------------- forms */

function ErrorBanner({ state, id }: { state: { ok: false; message: string; recovery?: string } | null; id?: string }) {
  if (!state) return null;
  return (
    <Alert tone="danger" title={state.message} className="mb-4" id={id}>
      {state.recovery}
    </Alert>
  );
}

/** The error half of every result these forms get back from their actions. */
type FailedResult = Extract<CreateUserResult | UpdateUserResult | ResetCredentialsResult, { ok: false }>;

/**
 * The UNAUTHORIZED messages `requireFreshTotp` (auth.service.ts) uses when the
 * code itself is wrong: it did not match, or it was already used. Any other
 * UNAUTHORIZED, such as an expired admin session ("Sign in required"), is not
 * about the code. users-client.test.ts pins these against the service source.
 */
export const TOTP_CODE_REFUSALS: ReadonlySet<string> = new Set([
  "That authenticator code didn't match. Codes change every 30 seconds.",
  "That code was already used. Wait for the next one.",
]);

/**
 * Errors that are really about the authenticator code, so the code field is
 * marked invalid and takes focus:
 * - TOTP_REQUIRED: no code was sent;
 * - UNAUTHORIZED with one of the TOTP_CODE_REFUSALS messages;
 * - a `totpCode` field error (schema or service validation).
 * Not CONFLICT: the code was accepted and the save failed for another reason
 * (a duplicate email, a concurrent admin change). The code is still spent, so
 * the field is cleared and the banner says to use a new one (withSpentCodeNote),
 * but the field itself was not wrong.
 */
export function isTotpError(state: { ok: boolean; code?: string; message?: string; fields?: Record<string, string> } | null): boolean {
  if (!state || state.ok) return false;
  if (state.fields?.totpCode) return true;
  if (state.code === "TOTP_REQUIRED") return true;
  return state.code === "UNAUTHORIZED" && state.message !== undefined && TOTP_CODE_REFUSALS.has(state.message);
}

/** CONFLICT comes after the code was checked and spent; say so, so the retry asks for a new one. */
function withSpentCodeNote(state: FailedResult): FailedResult {
  if (state.code !== "CONFLICT") return state;
  return { ...state, recovery: `${state.recovery ? `${state.recovery} ` : ""}You'll need a new authenticator code: the one you entered can't be used again.` };
}

/**
 * After a failed save, clear the authenticator code (the service spends it
 * before it saves, so it cannot be used again) and, when the failure was about
 * the code, move focus to the field so the admin can type a fresh one.
 * Keyed on `state` only, so a parent re-render never wipes a code being typed.
 * The forms submit through onSubmit, not `action={...}`, so React does not
 * reset them: every other value the admin typed stays as it was.
 */
function useSpentCodeReset(state: FailedResult | { ok: true } | null) {
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state || state.ok) return;
    // No code field (an edit with no role or status change): nothing to clear.
    const codeInput = formRef.current?.elements.namedItem("totpCode");
    if (!(codeInput instanceof HTMLInputElement)) return;
    codeInput.value = "";
    if (isTotpError(state)) codeInput.focus();
  }, [state]);
  return formRef;
}

/**
 * With `onToggle` the checkboxes are controlled by `selected` (the edit form
 * tracks roles in state, so the boxes always show exactly what will be posted).
 * Without it they are uncontrolled and `selected` is only the initial value.
 */
function RoleCheckboxes({ roleOptions, selected, error, onToggle }: { roleOptions: RoleOption[]; selected?: string[]; error?: string; onToggle?: (code: string, checked: boolean) => void }) {
  return (
    <fieldset className="space-y-1.5" aria-describedby="roles-hint">
      <legend className="text-sm font-semibold text-ink-800">Roles</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {roleOptions.map((r) => (
          <label key={r.code} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-ink-200 px-3 text-sm hover:bg-shell/60">
            <input
              type="checkbox"
              name="roles"
              value={r.code}
              {...(onToggle
                ? { checked: selected?.includes(r.code) ?? false, onChange: (e: ChangeEvent<HTMLInputElement>) => onToggle(r.code, e.target.checked) }
                : { defaultChecked: selected?.includes(r.code) })}
              className="h-4 w-4 accent-[var(--color-sun-500)]"
            />
            {r.label}
          </label>
        ))}
      </div>
      <p id="roles-hint" className="text-xs text-ink-500">
        Desk agent sells on the Desk. Desk manager sells and approves. To let them take payments, save here, then tick their name in Settings under Who can take payments. Leave Agent unticked for someone who only works on the Desk.
      </p>
      {error && (
        <p className="text-xs font-semibold text-[var(--color-danger)]" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/**
 * Fresh authenticator code for a privileged user mutation (L1). Same field the
 * fiscal / traveldesk / products admin forms use: the service verifies it and
 * fails closed if it is missing, so the UI only has to collect and forward it.
 */
export function TotpField({
  id,
  error,
  hint = "6 digits",
  invalid = false,
  describedBy,
}: {
  id: string;
  /** A `totpCode` field error: shown under the field in place of the hint. */
  error?: string;
  hint?: string;
  /** The last result was a banner error about the code (see isTotpError). */
  invalid?: boolean;
  /** Id of that banner, so the reason is read out with the field. */
  describedBy?: string;
}) {
  // FormField renders the error in place of the hint, with these ids.
  const describedByIds = [error ? `${id}-error` : hint ? `${id}-hint` : undefined, invalid ? describedBy : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <FormField label="Authenticator code" htmlFor={id} hint={hint} error={error} required>
      <input
        id={id}
        name="totpCode"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        aria-invalid={invalid || !!error}
        aria-describedby={describedByIds}
        className={INPUT_CLASS}
      />
    </FormField>
  );
}

export function CreateUserForm({ roleOptions, onDone }: { roleOptions: RoleOption[]; onDone: () => void }) {
  const [state, action, pending] = useActionState<CreateUserResult | null, FormData>(createUserAction, null);
  const fields = state && !state.ok ? state.fields ?? {} : {};
  const failed = state && !state.ok ? withSpentCodeNote(state) : null;
  const totpError = isTotpError(state);

  // Submitted through onSubmit, not `action={...}`: a function form action
  // makes React 19 reset the form after every result, so a wrong code would
  // wipe the name, email and roles the admin typed. Only the spent code is
  // cleared (useSpentCodeReset).
  const [, startTransition] = useTransition();
  const formRef = useSpentCodeReset(state);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };

  if (state?.ok) {
    return (
      <div className="space-y-4">
        <Alert tone="success" title="User created">
          Share this one-time password now, it is not shown again. They sign in at /admin/login and set up two-factor on first sign-in. If they work on the Desk, tick their name next in Settings under Who can take payments.
        </Alert>
        <div className="rounded-[var(--radius-control)] border border-ink-200 bg-shell/60 p-3.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Temporary password</p>
          <p className="mt-1 break-all font-mono text-lg font-semibold text-ink-900">{state.data.temporaryPassword}</p>
        </div>
        <Button variant="secondary" block onClick={onDone}>
          Done
        </Button>
      </div>
    );
  }

  return (
    // method="post": if the form is submitted before hydration, the browser
    // must not fall back to a GET that puts the fields in the URL.
    <form ref={formRef} method="post" onSubmit={submit} className="space-y-4">
      <ErrorBanner state={failed} id="c-error" />
      <FormField label="Full name" htmlFor="c-fullName" required error={fields.fullName}>
        <input id="c-fullName" name="fullName" required className={INPUT_CLASS} data-autofocus />
      </FormField>
      <FormField label="Work email" htmlFor="c-email" required error={fields.email}>
        <input id="c-email" name="email" type="email" required className={INPUT_CLASS} />
      </FormField>
      <RoleCheckboxes roleOptions={roleOptions} selected={["agent"]} error={fields.roles && fields.roles !== "Unknown role" ? "Choose at least one role." : fields.roles} />
      <FormField label="Customer-facing name" htmlFor="c-wa" hint="Shown to customers on the confirmation page. Defaults to the first name." error={fields.whatsappDisplayName}>
        <input id="c-wa" name="whatsappDisplayName" className={INPUT_CLASS} />
      </FormField>
      <FormField label="Title" htmlFor="c-title" hint='e.g. "Dubai trip specialist"' error={fields.title}>
        <input id="c-title" name="title" className={INPUT_CLASS} />
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="Shift" htmlFor="c-shift" error={fields.shift}>
          <select id="c-shift" name="shift" defaultValue="IST" className={INPUT_CLASS}>
            <option value="IST">IST (India)</option>
            <option value="GST">GST (UAE)</option>
          </select>
        </FormField>
        <FormField label="Languages" htmlFor="c-languages" hint="Comma-separated" error={fields.languages}>
          <input id="c-languages" name="languages" defaultValue="English, Hindi" className={INPUT_CLASS} />
        </FormField>
      </div>
      <FormField label="Skills" htmlFor="c-skills" hint="Comma-separated: hindi, luxury, groups, abu-dhabi, uae-shift, senior" error={fields.skills}>
        <input id="c-skills" name="skills" className={INPUT_CLASS} />
      </FormField>
      <FormField label="Initial password" htmlFor="c-password" hint="Leave blank to generate a one-time password (recommended). Minimum 12 characters." error={fields.password}>
        <input id="c-password" name="password" type="password" autoComplete="new-password" className={INPUT_CLASS} />
      </FormField>
      <TotpField id="c-totp" error={fields.totpCode} invalid={totpError} describedBy="c-error" hint="6 digits from your authenticator. Creating a staff account is a privileged action." />
      <Button type="submit" block loading={pending} loadingLabel="Creating…">
        Create user
      </Button>
    </form>
  );
}

/** Same set of role codes, order ignored. */
function sameRoles(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((r) => b.includes(r));
}

export function EditUserForm({ user, roleOptions, onDone }: { user: UserRow; roleOptions: RoleOption[]; onDone: () => void }) {
  const [state, action, pending] = useActionState<UpdateUserResult | null, FormData>(updateUserAction, null);
  const fields = state && !state.ok ? state.fields ?? {} : {};
  const a = user.availability;

  // L1: a role or status change is privileged and needs a fresh authenticator
  // code; a plain profile edit (name, photo, availability…) does not. Track
  // both against the row's current values so we only post statusEdited /
  // rolesEdited — and only show the code field — when they actually change.
  //
  // The status select and the role checkboxes are controlled from this state,
  // and the form is submitted through onSubmit rather than `action={...}`: a
  // function form action makes React 19 reset the form after every submission,
  // which snapped uncontrolled boxes back to the saved roles while this state
  // kept the edit, so a later save silently posted the original roles. With no
  // automatic reset, what the admin sees after a failed save is what is posted.
  const [status, setStatus] = useState<UserRow["status"]>(user.status);
  const [roles, setRoles] = useState<string[]>(user.roles);
  const [, startTransition] = useTransition();
  const statusChanged = status !== user.status;
  const rolesChanged = !sameRoles(roles, user.roles);
  const privilegeChange = statusChanged || rolesChanged;

  const toggleRole = (code: string, checked: boolean) => setRoles((prev) => (checked ? [...prev.filter((c) => c !== code), code] : prev.filter((c) => c !== code)));

  // The edited flags are derived from the exact form data being posted, never
  // from separate state, so they can never disagree with the roles and status
  // that actually go to the server.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const postedRoles = fd.getAll("roles").map(String);
    const postedStatus = String(fd.get("status") ?? user.status);
    fd.set("rolesEdited", sameRoles(postedRoles, user.roles) ? "false" : "true");
    fd.set("statusEdited", postedStatus !== user.status ? "true" : "false");
    startTransition(() => action(fd));
  };

  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  // The service spends the authenticator code (replay guard) before it saves,
  // so after a failed save that code cannot be used again: the field is
  // cleared on every error result, and focused when the error was the code.
  const formRef = useSpentCodeReset(state);

  // A 409 on a role or status change comes after the code was spent.
  const errorState = state && !state.ok ? (privilegeChange ? withSpentCodeNote(state) : state) : null;
  const totpError = privilegeChange && isTotpError(state);

  return (
    // method="post": if the form is submitted before hydration, the browser
    // must not fall back to a GET that puts the fields in the URL.
    <form ref={formRef} method="post" onSubmit={submit} className="space-y-4">
      <input type="hidden" name="userId" value={user.id} />
      <ErrorBanner state={errorState} id="e-error" />
      <FormField label="Full name" htmlFor="e-fullName" error={fields.fullName}>
        <input id="e-fullName" name="fullName" defaultValue={user.fullName} className={INPUT_CLASS} data-autofocus />
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="Account status" htmlFor="e-status" hint="Suspending signs them out everywhere. A Desk manager can hand their open Desk bookings to a colleague." error={fields.status}>
          <select id="e-status" aria-describedby={fields.status ? "e-status-error" : "e-status-hint"} name="status" value={status} onChange={(e) => setStatus(e.target.value as UserRow["status"])} className={INPUT_CLASS}>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
        </FormField>
        <FormField label="Availability" htmlFor="e-avail" error={fields.availabilityStatus}>
          <select id="e-avail" name="availabilityStatus" defaultValue={a?.status ?? "available"} className={INPUT_CLASS}>
            <option value="available">Available</option>
            <option value="busy">Busy</option>
            <option value="away">Away</option>
            <option value="offline">Offline</option>
          </select>
        </FormField>
      </div>
      <RoleCheckboxes roleOptions={roleOptions} selected={roles} error={roles.length === 0 ? NO_ROLE : fields.roles} onToggle={toggleRole} />
      <FormField label="Customer-facing name" htmlFor="e-wa" error={fields.whatsappDisplayName}>
        <input id="e-wa" name="whatsappDisplayName" defaultValue={user.whatsappDisplayName ?? ""} className={INPUT_CLASS} />
      </FormField>
      <FormField label="Photo URL" htmlFor="e-photo" hint="Real photo of the agent (PRD §1)." error={fields.photoUrl}>
        <input id="e-photo" name="photoUrl" type="url" defaultValue={user.photoUrl ?? ""} className={INPUT_CLASS} />
      </FormField>
      <FormField label="Title" htmlFor="e-title" error={fields.title}>
        <input id="e-title" name="title" defaultValue={a?.title ?? ""} className={INPUT_CLASS} />
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="Shift" htmlFor="e-shift" error={fields.shift}>
          <select id="e-shift" name="shift" defaultValue={a?.shift ?? "IST"} className={INPUT_CLASS}>
            <option value="IST">IST (India)</option>
            <option value="GST">GST (UAE)</option>
          </select>
        </FormField>
        <FormField label="Max concurrent" htmlFor="e-max" hint="Open inquiries at once" error={fields.maxConcurrent}>
          <input id="e-max" name="maxConcurrent" type="number" min={1} max={100} defaultValue={a?.maxConcurrent ?? 8} className={INPUT_CLASS} />
        </FormField>
      </div>
      <FormField label="Languages" htmlFor="e-languages" hint="Comma-separated" error={fields.languages}>
        <input id="e-languages" name="languages" defaultValue={a?.languages.join(", ") ?? ""} className={INPUT_CLASS} />
      </FormField>
      <FormField label="Skills" htmlFor="e-skills" hint="Comma-separated" error={fields.skills}>
        <input id="e-skills" name="skills" defaultValue={a?.skills.join(", ") ?? ""} className={INPUT_CLASS} />
      </FormField>
      {/* Mounted with the form and only its text changes, so screen readers announce when the code field appears. */}
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {privilegeChange ? "Changing a role or the account status needs your authenticator code. An authenticator code field is now shown before the Save changes button." : ""}
      </p>
      {privilegeChange && <TotpField id="e-totp" error={fields.totpCode} invalid={totpError} describedBy="e-error" hint="6 digits. Required to change a role or the account status." />}
      <Button type="submit" block loading={pending} loadingLabel="Saving…">
        Save changes
      </Button>
    </form>
  );
}

export function ResetCredentialsForm({ user }: { user: UserRow }) {
  const [state, action, pending] = useActionState<ResetCredentialsResult | null, FormData>(resetCredentialsAction, null);
  const failed = state && !state.ok ? withSpentCodeNote(state) : null;
  const totpError = isTotpError(state);

  // onSubmit, not `action={...}`, so a failed reset keeps "Also reset
  // two-factor" as the admin left it; only the spent code is cleared.
  const [, startTransition] = useTransition();
  const formRef = useSpentCodeReset(state);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };

  if (state?.ok) {
    return (
      <div className="space-y-4">
        <Alert tone="success" title="Credentials reset">
          All their sessions were signed out. Share this one-time password now, it is not shown again.
          {state.data.resetTotp && " Two-factor was cleared; they enrol again on next sign-in."}
        </Alert>
        <div className="rounded-[var(--radius-control)] border border-ink-200 bg-shell/60 p-3.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Temporary password</p>
          <p className="mt-1 break-all font-mono text-lg font-semibold text-ink-900">{state.data.temporaryPassword}</p>
        </div>
      </div>
    );
  }

  return (
    // method="post": no GET fallback before hydration.
    <form ref={formRef} method="post" onSubmit={submit} className="space-y-4">
      <input type="hidden" name="userId" value={user.id} />
      <ErrorBanner state={failed} id="r-error" />
      <p className="text-sm text-ink-700">
        This sets a new one-time password for <strong>{user.email}</strong>, clears any lockout and signs them out of every device.
      </p>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-ink-200 px-3 text-sm">
        <input type="checkbox" name="resetTotp" className="h-4 w-4 accent-[var(--color-sun-500)]" />
        Also reset two-factor (lost phone)
      </label>
      <TotpField id="r-totp" error={failed?.fields?.totpCode} invalid={totpError} describedBy="r-error" hint="6 digits from your authenticator. Resetting credentials is a privileged action." />
      <Button type="submit" variant="danger" block loading={pending} loadingLabel="Resetting…">
        Reset credentials
      </Button>
    </form>
  );
}
