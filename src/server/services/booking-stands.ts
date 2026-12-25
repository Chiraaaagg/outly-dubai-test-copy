import "server-only";
import { Prisma } from "@prisma/client";

/**
 * Which supplier bookings stand, so that their ticket is good: every
 * `confirmed` one, and a `cancel_refused` one that had been confirmed before.
 *
 * TravelDesk refuses a cancellation under its policy, and the booking then
 * reads `cancel_refused`. Two kinds end there:
 *  - a confirmed booking the client or our team wanted to cancel. It stays
 *    booked, and the client keeps the ticket;
 *  - a hold that was never confirmed and that we tried to give back (the
 *    payment saga's release). There is no ticket for it.
 * The proof is the stored move into `confirmed`: the booking engine writes
 * that event with every such move, and events are never changed or deleted.
 * `confirmed_at` is no proof, because it is also set when a booking starts to
 * wait for an external supplier.
 *
 * Whether TravelDesk may have cancelled it meanwhile is another question
 * (`cancelMayHaveLanded` in manual-cancellation.ts); readers of tickets ask both.
 */
const CONFIRMED_EVENT = { kind: "state_change", toState: "confirmed" } satisfies Prisma.SupplierBookingEventWhereInput;

/** Select this as `events` next to `state`, for `bookingStands`. */
export const WAS_CONFIRMED = { where: CONFIRMED_EVENT, take: 1, select: { id: true } } satisfies Prisma.SupplierBooking$eventsArgs;

export const bookingStands = (b: { state: string; events: readonly unknown[] }): boolean => b.state === "confirmed" || (b.state === "cancel_refused" && b.events.length > 0);

/** The same as a filter. It is an `OR`: put it under `AND` where the query has one of its own. */
export const BOOKING_STANDS = { OR: [{ state: "confirmed" }, { state: "cancel_refused", events: { some: CONFIRMED_EVENT } }] } satisfies Prisma.SupplierBookingWhereInput;

/** The same in SQL, for `supplier_bookings b`. */
export const BOOKING_STANDS_SQL = Prisma.sql`(b.state = 'confirmed' OR (b.state = 'cancel_refused' AND EXISTS (
  SELECT 1 FROM supplier_booking_events e WHERE e.supplier_booking_id = b.id AND e.kind = 'state_change' AND e.to_state = 'confirmed')))`;
