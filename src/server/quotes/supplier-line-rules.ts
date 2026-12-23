import { dubaiDayStartUtc } from "@/lib/utils";
import type { QuoteRefusalReason, SupplierQuoteResult } from "./contracts";

/**
 * What a fresh supplier answer means for one line: seats, cut-off and refund terms.
 * Moved out of quote.service.ts so the website's quote and the staff Desk's quote
 * (desk-quote.service.ts) read a supplier answer in the same way. Pure: no database,
 * no clock of its own, and it never writes.
 */

/**
 * The least time a customer must have between the quote and the earliest
 * supplier cutoff to pay before it (CR-B2-9). Provisional operating value,
 * five minutes; an ops parameter the owner may adjust once payment latencies
 * are measured (B3). A line with less time left is refused `past_cutoff`.
 */
export const MIN_PAYMENT_WINDOW_MS = 5 * 60_000;

/** Start of a supplier slot in minutes after Dubai midnight, from the supplier's `<timeSlotId>@HH:mm` reference; null when it has none. */
export function slotStartMinutes(slotRef: string | null): number | null {
  const m = slotRef ? /@([01]\d|2[0-3]):([0-5]\d)$/.exec(slotRef) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * The customer's own deadline: `hours` before the slot starts in Dubai. A
 * line without a known start time counts from the start of the service day,
 * the earliest it can begin.
 */
export function customerFreeCancellationUntil(serviceDate: string, hours: number, startMinutes: number | null = null): Date | null {
  if (hours <= 0) return null;
  return new Date(dubaiDayStartUtc(serviceDate).getTime() + (startMinutes ?? 0) * 60_000 - hours * 3600_000);
}

/**
 * The full-refund deadline the snapshot records and the customer is shown
 * (CR-B2-6): the earlier of our own deadline and the supplier's, so Outly
 * never promises a refund the supplier would not give. null when there is
 * none, or when it has already passed.
 *
 * Both deadlines count back from the activity start (doc 29 §8.7: TravelDesk
 * counts its window from the activity start, and the owner made ours the
 * same; conflict C12 reversed). A supplier deadline earlier than the page's
 * promise is a tightened policy and refuses the line before this runs
 * (`supplierPolicyTightened`, N1).
 */
export function freeCancellationDeadline(input: { serviceDate: string; hours: number; startMinutes: number | null; supplierUntilUtc: string; now: Date }): Date | null {
  const ours = customerFreeCancellationUntil(input.serviceDate, input.hours, input.startMinutes);
  if (!ours) return null;
  const until = Math.min(ours.getTime(), Date.parse(input.supplierUntilUtc));
  return until > input.now.getTime() ? new Date(until) : null;
}

/**
 * Whether the supplier's fresh full-refund deadline is earlier than the
 * page's "up to N hours" before the activity starts (N1; doc 29 §8.7). The
 * start is the quoted slot's; without one, the start of the service day, the
 * earliest the activity can begin.
 */
export function supplierPolicyTightened(serviceDate: string, hours: number, supplierUntilUtc: string, startMinutes: number | null = null): boolean {
  const promise = customerFreeCancellationUntil(serviceDate, hours, startMinutes);
  return promise !== null && Date.parse(supplierUntilUtc) < promise.getTime();
}

export type SupplierLineVerdict =
  | { ok: true; freeCancellationUntilUtc: string | null; nonRefundableAfterConfirm: boolean }
  | {
      ok: false;
      reason: Extract<QuoteRefusalReason, "sold_out" | "availability_unknown" | "past_cutoff" | "policy_exceeds_supplier">;
      /** The approved refund terms no longer hold: the caller re-runs the product's readiness. */
      policyChanged: boolean;
    };

/** The line rules on a supplier answer that said yes. The first one that fails is the answer. */
export function applySupplierLineRules(input: {
  supplier: Extract<SupplierQuoteResult, { ok: true }>;
  /** Guests who need a seat. */
  seats: number;
  serviceDate: string;
  /** The page's own promise, in hours; 0 for none. */
  freeCancellationHours: number;
  now: Date;
}): SupplierLineVerdict {
  const { supplier, seats, serviceDate, freeCancellationHours: hours, now } = input;
  const refuse = (reason: Extract<SupplierLineVerdict, { ok: false }>["reason"], policyChanged = false): SupplierLineVerdict => ({ ok: false, reason, policyChanged });

  if (supplier.capacity !== "unlimited" && supplier.seatsLeft !== null && supplier.seatsLeft < seats) return refuse("sold_out");
  // Batch 7: a date-only row with no seat count given is not a refusal (the supplier checks seats at reserve, before capture).
  if (supplier.capacity === "unknown" && supplier.seatsLeft === null && supplier.seatsUnstated !== true) return refuse("availability_unknown");
  // Too close to the cutoff to pay before it (CR-B2-9).
  if (supplier.cutoffUtc && Date.parse(supplier.cutoffUtc) - now.getTime() < MIN_PAYMENT_WINDOW_MS) return refuse("past_cutoff");

  // TKT-7 with the fresh supplier facts, not only the approved snapshot.
  // Doc 29 Batch 5: issued tickets are never refundable, so a ticket line with a free-cancellation promise is refused.
  if (supplier.openDatedTicket === true && hours !== 0) return refuse("policy_exceeds_supplier", true);
  // Doc 29 Batch 7 (B7-02): a date-only line counts every refund window from 00:00 on the service date.
  const refundStart = supplier.availabilitySlot ? null : slotStartMinutes(supplier.slotRef);
  let freeUntil: Date | null = null;
  if (hours > 0) {
    const supplierUntil = supplier.supplierFreeCancellationUntilUtc;
    if (supplier.issuesTicketsAtConfirm !== "no" || !supplierUntil || Number.isNaN(Date.parse(supplierUntil)) || supplierPolicyTightened(serviceDate, hours, supplierUntil, refundStart)) {
      return refuse("policy_exceeds_supplier", true);
    }
    freeUntil = freeCancellationDeadline({ serviceDate, hours, startMinutes: refundStart, supplierUntilUtc: supplierUntil, now });
  }
  return { ok: true, freeCancellationUntilUtc: freeUntil ? freeUntil.toISOString() : null, nonRefundableAfterConfirm: !freeUntil };
}
