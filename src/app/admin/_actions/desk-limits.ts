"use server";

import { revalidatePath } from "next/cache";
import { authService } from "@/server/services/auth.service";
import { readDeskLimits, updateDeskLimits } from "@/server/staffdesk/desk-limits";
import { form, runAction, type ActionResult } from "./result";

/**
 * The Desk limits form on Settings (plan 31 §2.11, §2.12). The form shows whole
 * dirhams; the stored row holds fils. The service checks full rights, the values
 * and a fresh authenticator code, and writes the audit row. A blank amount stays
 * undefined, so the service refuses it: nothing here fills in a money value.
 */

export type UpdateDeskLimitsResult = ActionResult<{ saved: true }>;

function fils(fd: FormData, key: string): number | undefined {
  const aed = form.num(fd, key);
  return aed === undefined ? undefined : Math.round(aed * 100);
}

export async function updateDeskLimitsAction(_prev: UpdateDeskLimitsResult | null, fd: FormData): Promise<UpdateDeskLimitsResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("settings.edit");
    const current = await readDeskLimits();
    await updateDeskLimits(
      actor,
      {
        maxOrderSellAedMinor: fils(fd, "maxOrderSellAedMinor"),
        approvalFromTotalAedMinor: fils(fd, "approvalFromTotalAedMinor"),
        maxNetPerBookingMinor: fils(fd, "maxNetPerBookingMinor"),
        maxNetPerStaffPerDayMinor: fils(fd, "maxNetPerStaffPerDayMinor"),
        minWalletAfterMinor: fils(fd, "minWalletAfterMinor"),
        maxDeskUncapturedHolds: form.num(fd, "maxDeskUncapturedHolds"),
        maxDeskRiskyPaymentsPer15Min: form.num(fd, "maxDeskRiskyPaymentsPer15Min"),
        staffReadsPerMinute: form.num(fd, "staffReadsPerMinute"),
        linkMaxHours: form.num(fd, "linkMaxHours"),
        pilotStaffIds: form.all(fd, "pilotStaffIds"),
        // Not on the form in release 1: one line per sale, and links in AED only.
        maxItemsPerOrder: current?.maxItemsPerOrder ?? 1,
        linkCurrencies: current?.linkCurrencies ?? ["AED"],
      },
      form.str(fd, "totpCode"),
    );
    revalidatePath("/admin/settings");
    return { saved: true as const };
  });
}
