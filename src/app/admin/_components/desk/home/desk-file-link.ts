import "server-only";
import { hasPermission, type Actor } from "@/server/lib/actor";
import { prisma } from "@/server/lib/db";
import { env } from "@/server/lib/env";

/**
 * What a lead's page and a booking's page show of the Desk. The links show only
 * while the Desk is on and to people who may use it; the Desk page itself
 * decides who may open the file.
 */
export function showsDesk(actor: Actor): boolean {
  return env().STAFF_DESK_ENABLED && hasPermission(actor, "desk.use");
}

/** True when the lead is already on the Desk. The file's id is the lead's id. */
export async function isOnDesk(inquiryId: string): Promise<boolean> {
  return (await prisma.deskFile.findUnique({ where: { inquiryId }, select: { inquiryId: true } })) !== null;
}

/** The states in which a Desk order still blocks a new payment for its client (plan 2.5). */
const BLOCKING = new Set(["pending_payment", "paid", "supplier_pending"]);

/**
 * Whether "Close desk order" is offered: the order was sold on the Desk, still
 * blocks a new payment, and its stopped payment was cleared by a person. Read
 * from what the server returned; `closeOrder` checks all of it again, and the
 * operator's side too.
 */
export function deskOrderCanClose(d: { order: { status: string; desk: unknown }; sagas: { state: string; attentionRequiredAt: string | null }[] }): boolean {
  const stopped = d.sagas.filter((s) => s.state === "attention");
  return Boolean(d.order.desk) && BLOCKING.has(d.order.status) && stopped.length > 0 && stopped.every((s) => s.attentionRequiredAt === null);
}
