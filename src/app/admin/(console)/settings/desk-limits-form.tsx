"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { updateDeskLimitsAction, type UpdateDeskLimitsResult } from "../../_actions/desk-limits";
import { FormField, INPUT_CLASS, Panel } from "../../_components/ui";

/** Amounts in dirhams, as shown. Null: nothing valid is stored, so the Desk cannot sell. */
export interface DeskLimitsView {
  maxOrderSell: number;
  approvalFrom: number;
  maxNetPerBooking: number;
  maxNetPerDay: number;
  minWalletAfter: number;
  holds: number;
  riskyPayments: number;
  readsPerMinute: number;
  linkMaxHours: number;
  pilotStaffIds: string[];
}

/** The plan's proposals, offered as a starting point. The wallet amount has none on purpose. */
const PROPOSED = { maxOrderSell: 3500, approvalFrom: 2500, maxNetPerBooking: 500, maxNetPerDay: 2500, holds: 3, riskyPayments: 5, readsPerMinute: 6, linkMaxHours: 24 };

/**
 * Limits for the staff Desk. Shown to administrators with full rights only; the
 * service checks that again and asks for a fresh authenticator code. This is a
 * settings change, not a booking step.
 */
export function DeskLimitsForm({ current, staff }: { current: DeskLimitsView | null; staff: { id: string; name: string; role: string }[] }) {
  const [state, action, pending] = useActionState<UpdateDeskLimitsResult | null, FormData>(updateDeskLimitsAction, null);
  const f = state && !state.ok ? state.fields ?? {} : {};
  const v = current ?? PROPOSED;
  // Not `<form action>`: React would reset the typed amounts after a wrong code.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
  const number = (name: string, label: string, value: number | undefined, opts: { hint?: string; min?: number; max?: number; step?: string } = {}) => (
    <FormField label={label} htmlFor={`dl-${name}`} hint={opts.hint} error={f[name]}>
      <input
        id={`dl-${name}`}
        name={name}
        type="number"
        required
        min={opts.min ?? 0}
        max={opts.max}
        step={opts.step ?? "0.01"}
        defaultValue={value}
        aria-describedby={f[name] ? `dl-${name}-error` : opts.hint ? `dl-${name}-hint` : undefined}
        className={INPUT_CLASS}
      />
    </FormField>
  );

  return (
    <Panel title="Desk limits" sub="Apply to every Desk sale from the next press.">
      <form onSubmit={submit} className="space-y-4">
        {state && !state.ok && (
          <Alert tone="danger" title={state.message}>
            {state.recovery}
          </Alert>
        )}
        {state?.ok && <Alert tone="success" title="Desk limits saved" />}
        {!current && !state?.ok && (
          <Alert tone="warning" title="No limits saved yet">
            The Desk cannot take payments until you save them.
          </Alert>
        )}
        {current && !staff.some((s) => current.pilotStaffIds.includes(s.id)) && (
          <Alert tone="warning" title="Nobody can take payments yet">
            Tick at least one person under Who can take payments, then save.
          </Alert>
        )}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {number("approvalFromTotalAedMinor", "Manager approves from (AED)", v.approvalFrom, { min: 1, max: 2500, hint: "2,500 or less" })}
          {number("maxOrderSellAedMinor", "Largest sale (AED)", v.maxOrderSell, { min: 1 })}
          {number("maxNetPerBookingMinor", "Largest cost per booking (AED)", v.maxNetPerBooking, { min: 1 })}
          {number("maxNetPerStaffPerDayMinor", "Cost per person per day (AED)", v.maxNetPerDay, { min: 1 })}
          {number("minWalletAfterMinor", "Keep in TravelDesk wallet (AED)", current?.minWalletAfter, { hint: "No sale takes the wallet below this" })}
          {number("linkMaxHours", "Payment link lasts (hours)", v.linkMaxHours, { min: 1, max: 24, step: "1", hint: "24 or less" })}
          {number("maxDeskUncapturedHolds", "Open card holds at once", v.holds, { max: 100, step: "1", hint: "0 stops new payments" })}
          {number("maxDeskRiskyPaymentsPer15Min", "Risky payments in 15 minutes", v.riskyPayments, { max: 100, step: "1" })}
          {number("staffReadsPerMinute", "Price checks per minute", v.readsPerMinute, { max: 600, step: "1" })}
        </div>

        <fieldset aria-describedby="dl-staff-hint">
          <legend className="text-sm font-semibold text-ink-800">Who can take payments</legend>
          <p id="dl-staff-hint" className="mt-1 text-sm text-ink-600">
            To add someone, give them the Desk agent or Desk manager role under Users first. Their name then shows here. A manager who only approves sales needs no tick.
          </p>
          {staff.length > 0 && (
            <div className="mt-1 grid gap-x-4 sm:grid-cols-2">
              {staff.map((s) => (
                <label key={s.id} className="flex min-h-11 items-center gap-2.5 text-sm text-ink-800">
                  <input type="checkbox" name="pilotStaffIds" value={s.id} defaultChecked={current?.pilotStaffIds.includes(s.id)} className="size-4" />
                  <span>
                    {s.name} <span className="text-ink-600">({s.role})</span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <FormField label="Authenticator code" htmlFor="dl-totp" error={f.totpCode}>
            <input id="dl-totp" name="totpCode" required inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} className={`${INPUT_CLASS} max-w-40`} />
          </FormField>
          <Button type="submit" variant="secondary" loading={pending} loadingLabel="Saving…">
            Save desk limits
          </Button>
        </div>
      </form>
    </Panel>
  );
}
