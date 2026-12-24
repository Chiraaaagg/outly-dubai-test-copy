import { hasPermission, type Actor } from "@/server/lib/actor";
import { ROLE_NAMES, type RoleCode } from "@/server/lib/permissions";
import { hasFullRights } from "@/server/services/approval.service";
import { authService } from "@/server/services/auth.service";
import { currentFxRow } from "@/server/services/fx-refresh.service";
import { settingsService } from "@/server/services/settings.service";
import { readDeskLimits } from "@/server/staffdesk/desk-limits";
import { requirePage } from "../../_lib/guard";
import { PageHeader } from "../../_components/ui";
import { DeskLimitsForm, type DeskLimitsView } from "./desk-limits-form";
import { FxPanel, type FxView } from "./fx-panel";
import { SettingsForms } from "./settings-forms";

/**
 * /admin/settings — SLA, routing, follow-up ladder and price tolerance
 * (§10 §2.13, §17). Values propagate within a minute (settings cache TTL).
 * The live INR-per-AED rate is shown read-only; `pricing.edit` adds a manual
 * refresh (doc 22 §32.16).
 */
export const dynamic = "force-dynamic";

function dubaiTime(iso: string): string {
  return `${new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", dateStyle: "medium", timeStyle: "short" })} GST`;
}

const DESK_ROLES: readonly RoleCode[] = ["desk_agent", "desk_approver", "admin"];

/** Desk limits and the people who could take a Desk payment. Only for administrators with full rights. */
async function deskLimitsView(actor: Actor) {
  const [limits, users] = await Promise.all([readDeskLimits(), authService.listUsers(actor)]);
  const current: DeskLimitsView | null = limits && {
    maxOrderSell: limits.maxOrderSellAedMinor / 100,
    approvalFrom: limits.approvalFromTotalAedMinor / 100,
    maxNetPerBooking: limits.maxNetPerBookingMinor / 100,
    maxNetPerDay: limits.maxNetPerStaffPerDayMinor / 100,
    minWalletAfter: limits.minWalletAfterMinor / 100,
    holds: limits.maxDeskUncapturedHolds,
    riskyPayments: limits.maxDeskRiskyPaymentsPer15Min,
    readsPerMinute: limits.staffReadsPerMinute,
    linkMaxHours: limits.linkMaxHours,
    pilotStaffIds: limits.pilotStaffIds,
  };
  const staff = users.flatMap((u) => {
    const role = DESK_ROLES.find((code) => u.roles.includes(code));
    return role && u.status === "active" ? [{ id: u.id, name: u.fullName, role: ROLE_NAMES[role] }] : [];
  });
  return { current, staff };
}

export default async function AdminSettingsPage() {
  const { actor } = await requirePage("settings.edit");
  const [all, fx] = await Promise.all([settingsService.all(), currentFxRow()]);
  const desk = hasFullRights(actor) ? await deskLimitsView(actor) : null;
  const fxView: FxView | null = fx
    ? { inrPerAed: fx.inrPerAed, version: fx.version, source: fx.source, recordedAt: dubaiTime(fx.recordedAt), expiresAt: dubaiTime(fx.expiresAt), usable: fx.usable }
    : null;
  return (
    <>
      <PageHeader title="Settings" sub="Changes are audited and take effect within a minute on every instance. No deploy needed." />
      <div className="mb-4">
        <FxPanel current={fxView} canRefresh={hasPermission(actor, "pricing.edit")} />
      </div>
      <SettingsForms initial={all} />
      {desk && (
        <div className="mt-4">
          <DeskLimitsForm {...desk} />
        </div>
      )}
    </>
  );
}
