import type { Permission } from "@/server/lib/permissions";
import type { InquiryStatus } from "@/lib/types";
import { canTransition, STATUS_LABELS } from "@/server/domain/inquiry-state";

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
 *   their own inquiry. Show the readiness checklist, read-only, with the
 *   note when the status can be converted (ConvertNeedsLeadPanel).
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

/**
 * Statuses the service converts from: the ones that may move to `won`
 * (quoted, negotiating, payment pending). Same check as convertToOrder.
 */
export function isConvertibleStatus(status: InquiryStatus): boolean {
  return canTransition(status, "won");
}

/**
 * The read-only readiness panel replaces the convert form for `needs_lead`.
 * A won inquiry always shows its order, through the form.
 */
export function showsNeedsLeadPanel(access: ConvertAccess, status: InquiryStatus): boolean {
  return access === "needs_lead" && status !== "won";
}

/**
 * The "needs a lead" note itself: only where a lead could convert now, so not
 * on a new, assigned or contacted inquiry, and never on a lost, spam or won one.
 */
export function showsNeedsLeadNote(access: ConvertAccess, status: InquiryStatus): boolean {
  return access === "needs_lead" && isConvertibleStatus(status);
}

export const CONVERT_NEEDS_LEAD_TEXT = "Converting to a paid order needs an agent lead, ops or an admin. Ask one of them to record the payment and convert it.";

/** The blocker for `not_owner`: who converts, and who updates this inquiry. */
export const CONVERT_NOT_OWNER_TEXT = "Only an agent lead, ops or an admin can convert, and only the assigned agent or a lead can update this inquiry";

/** The status blocker, in the same words as the convert form (status-actions.tsx). */
export function statusBlocker(status: InquiryStatus): string | null {
  return isConvertibleStatus(status) ? null : `Only a quoted, negotiating or payment-pending inquiry can be converted (this one is ${STATUS_LABELS[status].toLowerCase()})`;
}

/** Plain text in the panel, not a tooltip on a disabled button, so screen readers and keyboard users get it. */
export function ConvertNeedsLeadNote() {
  return <p className="text-sm text-ink-700">{CONVERT_NEEDS_LEAD_TEXT}</p>;
}

/**
 * What a plain agent sees in "Convert to order" (review MED-3): the same
 * readiness checklist the form shows (status, service dates, confirmed
 * prices), read-only with no button, so they can get the inquiry ready before
 * handing it to a lead; plus the note when a lead could convert it now.
 * Plain text and a list, so screen readers read it in order.
 */
export function ConvertNeedsLeadPanel({ status, blockers }: { status: InquiryStatus; blockers: readonly string[] }) {
  const convertible = isConvertibleStatus(status);
  const statusReason = statusBlocker(status);
  const all = [...(statusReason ? [statusReason] : []), ...blockers];
  return (
    <div className="space-y-2">
      {convertible && <ConvertNeedsLeadNote />}
      {all.length > 0 ? (
        <>
          <p className="text-xs font-semibold text-ink-700">{convertible ? "Before a lead can convert it:" : "Not ready to convert yet:"}</p>
          <ul className="space-y-0.5 text-xs text-ink-600">
            {all.map((b) => (
              <li key={b}>· {b}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-xs text-ink-600">Every item has a service date and a confirmed price. It is ready for a lead to convert.</p>
      )}
    </div>
  );
}
