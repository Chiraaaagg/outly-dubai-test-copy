"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseWith } from "@/server/lib/http";
import { authService } from "@/server/services/auth.service";
import { fiscalStaffService } from "@/server/services/fiscal-staff.service";
import { form, runAction, type ActionResult } from "./result";

/**
 * Boundary schemas (C3): validate the submitted form shape with zod before it
 * reaches the service, matching the repo convention (see bookings.ts). Bounds
 * are deliberately generous — larger than any value the service accepts — so
 * no previously-valid submission is rejected here; the services keep the exact
 * semantic rules (date/rate ranges, TRN format, step-up) and their field-level
 * messages. A failure throws the standard validation error, which `runAction`
 * maps to the `{ ok: false, fields }` envelope the forms already render.
 */
const resendExportInput = z
  .object({ period: z.string().trim().max(32).optional(), totpCode: z.string().trim().max(64).optional() })
  .strict();

const recordCbuaeRateInput = z
  .object({
    date: z.string().trim().max(32).optional(),
    aedPerInr: z.string().trim().max(64).optional(),
    totpCode: z.string().trim().max(64).optional(),
    confirmJump: z.boolean().optional(),
  })
  .strict();

const reissueInput = z
  .object({
    displayNumber: z.string().trim().max(64).optional(),
    legalName: z.string().trim().max(512).optional(),
    trn: z.string().trim().max(64).optional(),
    address: z.string().trim().max(1024).optional(),
    totpCode: z.string().trim().max(64).optional(),
  })
  .strict();

/**
 * Admin actions on the fiscal documents (Group C, owner decisions C-P1 and
 * C-P2): record the CBUAE rate of a date for INR-paid invoices, and reissue a
 * simplified invoice as a full tax invoice. Both need `payments.reconcile`
 * and a fresh authenticator code; the service checks both again and audits
 * every outcome.
 */

export type CbuaeRateActionResult = ActionResult<{ date: string; aedPerInr: string; replaced: string | null }>;
export type ReissueActionResult = ActionResult<{ cancelled: string; creditNote: string; invoice: string; creditNoteFileId: string; invoiceFileId: string }>;
export type ResendExportActionResult = ActionResult<{ period: string; generation: number }>;

export async function resendExportAction(_prev: ResendExportActionResult | null, fd: FormData): Promise<ResendExportActionResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("payments.reconcile");
    const input = parseWith(resendExportInput, { period: form.str(fd, "period"), totpCode: form.str(fd, "totpCode") });
    const out = await fiscalStaffService.resendExport(actor, input);
    revalidatePath("/admin/fiscal");
    return out;
  });
}

export async function recordCbuaeRateAction(_prev: CbuaeRateActionResult | null, fd: FormData): Promise<CbuaeRateActionResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("payments.reconcile");
    const input = parseWith(recordCbuaeRateInput, { date: form.str(fd, "date"), aedPerInr: form.str(fd, "aedPerInr"), totpCode: form.str(fd, "totpCode"), confirmJump: form.bool(fd, "confirmJump") });
    const out = await fiscalStaffService.recordCbuaeRate(actor, input);
    revalidatePath("/admin/fiscal");
    return out;
  });
}

export async function reissueFullTaxInvoiceAction(_prev: ReissueActionResult | null, fd: FormData): Promise<ReissueActionResult> {
  return runAction(async () => {
    const { actor } = await authService.requireCookies("payments.reconcile");
    const input = parseWith(reissueInput, {
      displayNumber: form.str(fd, "displayNumber"),
      legalName: form.str(fd, "legalName"),
      trn: form.str(fd, "trn"),
      address: form.str(fd, "address"),
      totpCode: form.str(fd, "totpCode"),
    });
    const out = await fiscalStaffService.reissueFullTaxInvoice(actor, input);
    revalidatePath("/admin/fiscal");
    return { cancelled: out.cancelled.displayNumber, creditNote: out.creditNote.displayNumber, invoice: out.invoice.displayNumber, creditNoteFileId: out.creditNote.fileId, invoiceFileId: out.invoice.fileId };
  });
}
