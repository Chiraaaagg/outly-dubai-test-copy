/**
 * The time people see: a customer, or staff in the console. An instant item stores the supplier slot
 * reference (`<timeSlotId>@HH:mm`, traveldesk.quote.ts `slotRefOf`); only its
 * time is shown. Any other stored text (an agent's "21:00 sailing") is shown
 * as it is.
 */
export function customerTimeslot(timeslot: string | null): string | null {
  if (!timeslot) return null;
  return /^\d{1,9}@(\d{2}:\d{2})$/.exec(timeslot)?.[1] ?? timeslot;
}
