import "server-only";
import { Errors } from "../lib/errors";
import type { Actor } from "../lib/actor";
import { staffActorType } from "../lib/permissions";
import { adminRepo } from "../repositories/admin.repo";
import type { ResolvedSession } from "../services/auth.service";
import type { DeskActor } from "./contracts";

/**
 * Who acts on the Desk. Always a person with a session: the system actor and a customer
 * are refused, so a staff booking can never be written in nobody's name (plan 2.24 #6).
 */

/** The signed-in person, as every Desk service takes them. */
export function deskActorFrom(session: Pick<ResolvedSession, "actor" | "sessionId">): DeskActor {
  const { actor, sessionId } = session;
  if ((actor.type !== "admin" && actor.type !== "agent") || !actor.id || !sessionId) throw Errors.unauthorized();
  return { ...actor, id: actor.id, sessionId };
}

/**
 * A staff member read fresh from the database, for work done in their name while they are
 * away: the client's press on a payment link acts for its issuer, with the session the link
 * was issued in. Null when they no longer exist, are not active or have no authenticator.
 * The caller still checks the permission it needs.
 */
export async function loadDeskActor(staffId: string, sessionId: string, ctx: Pick<Actor, "ipHash" | "userAgent"> = {}): Promise<DeskActor | null> {
  const u = await adminRepo.findById(staffId);
  if (!u || u.status !== "active" || !u.totpEnabled) return null;
  return {
    type: staffActorType(u.roles),
    id: u.id,
    email: u.email,
    displayName: u.whatsappDisplayName ?? u.fullName,
    roles: u.roles,
    permissions: new Set(u.permissions),
    sessionId,
    ...ctx,
  };
}
