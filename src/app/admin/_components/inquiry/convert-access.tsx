import type { Permission } from "@/server/lib/permissions";
import type { InquiryStatus } from "@/lib/types";

/**
 * Who may convert an inquiry to a paid order, as the console shows it.
 *
 * Mirrors the service rule (inquiryService.convertToOrder): inquiries.convert,
 * plus payments.mark_paid (audit L3, segregation of duties: a plain agent
 * converts nothing that records a payment), plus the update rule (a lead, or
 * the assigned agent). The service stays authoritative; this only stops the
 * console from offering an action that would come back 403.
 *
 * - `allowed`: show the convert form.
 * - `needs_lead`: everything but payments.mark_paid, i.e. a plain agent on
 *   their own inquiry. Show the note instead of the form.
 * - `not_owner`: may convert, but not this inquiry.
 * - `no_permission`: no inquiries.convert at all.
 */
export type ConvertAccess = "allowed" | "needs_lead" | "not_owner" | "no_permission";

export function convertAccess(has: (p: Permission) => boolean, mine: boolean): ConvertAccess {
  if (!has("inquiries.convert")) return "no_permission";
  if (!(has("inquiries.update") && (has("inquiries.assign") || mine))) return "not_owner";
  if (!has("payments.mark_paid")) return "needs_lead";
  return "allowed";
}

/** A won inquiry always shows its order; otherwise `needs_lead` replaces the form with the note. */
export function showsNeedsLeadNote(access: ConvertAccess, status: InquiryStatus): boolean {
  return access === "needs_lead" && status !== "won";
}

export const CONVERT_NEEDS_LEAD_TEXT = "Converting to a paid order needs an agent lead, ops or an admin. Ask one of them to record the payment and convert it.";

/** Plain text in the panel, not a tooltip on a disabled button, so screen readers and keyboard users get it. */
export function ConvertNeedsLeadNote() {
  return <p className="text-sm text-ink-700">{CONVERT_NEEDS_LEAD_TEXT}</p>;
}
