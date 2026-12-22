import "server-only";
import type { NextRequest } from "next/server";
import { cache } from "react";
import { Prisma } from "@prisma/client";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { env } from "../lib/env";
import { AppError, Errors } from "../lib/errors";
import { log } from "../lib/logger";
import { uuidv7 } from "../lib/ids";
import {
  encryptSecret,
  generateTotpSecret,
  hashIp,
  hashPassword,
  openTotpSecret,
  randomToken,
  sha256Hex,
  totpUri,
  verifyPassword,
  verifyTotp,
} from "../lib/crypto";
import { enforceRateLimit } from "../lib/rate-limit";
import { clientIp, userAgent } from "../lib/http";
import { audit } from "../lib/audit";
import type { Actor } from "../lib/actor";
import { requirePermission } from "../lib/actor";
import type { Permission } from "../lib/permissions";
import { adminRepo, type AdminUserRecord } from "../repositories/admin.repo";
import {
  pendingTokenFromCookies,
  pendingTokenFromRequest,
  sessionTokenFromCookies,
  sessionTokenFromRequest,
  signPendingToken,
  signSessionToken,
  verifyPendingToken,
  verifySessionToken,
} from "../lib/session";

/**
 * Admin and agent authentication (§13.2.2):
 *   email + password → mandatory TOTP → 8-hour absolute session.
 * No permission is granted until `totp_enabled` — a user without MFA can only
 * reach the enrolment step. Login rate-limited 5/email/15min and by IP;
 * lockout after 10 consecutive failures. Every login attempt is audited.
 */

const LOCK_AFTER = 10;
const LOCK_MINUTES = 15;
const MIN_PASSWORD_LENGTH = 12;
/** Well-formed scrypt string (16-byte salt, 64-byte digest) so the unknown-email path runs a full verify — same cost as a real one. */
const DUMMY_HASH =
  "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

export interface ResolvedSession {
  actor: Actor;
  user: AdminUserRecord;
  sessionId: string;
  expiresAt: Date;
}

function actorFromUser(user: AdminUserRecord, ctx?: { ipHash?: string; userAgent?: string }): Actor {
  const isAgentOnly = user.roles.every((r) => r === "agent" || r === "agent_lead");
  return {
    type: isAgentOnly ? "agent" : "admin",
    id: user.id,
    email: user.email,
    displayName: user.whatsappDisplayName ?? user.fullName,
    roles: user.roles,
    permissions: new Set(user.totpEnabled && user.status === "active" ? user.permissions : []),
    ...ctx,
  };
}

async function resolveFromToken(token: string | undefined, ctx?: { ipHash?: string; userAgent?: string }): Promise<ResolvedSession | null> {
  if (!token) return null;
  const claims = await verifySessionToken(token);
  if (!claims) return null;
  const found = await adminRepo.findSessionWithUser(claims.sid);
  if (!found) return null;
  const { session, user } = found;
  if (session.revokedAt || session.expiresAt < new Date() || session.adminUserId !== claims.sub) return null;
  if (!user || user.status !== "active") return null;
  return { actor: actorFromUser(user, ctx), user, sessionId: session.id, expiresAt: session.expiresAt };
}

/**
 * Per-request memo for Server Components: the admin root layout, the console
 * layout and the page guard all resolve the same cookie in one render.
 * React's `cache()` dedupes them to a single database round trip.
 */
const resolveCookiesCached = cache(async (): Promise<ResolvedSession | null> => resolveFromToken(await sessionTokenFromCookies()));

/* ----------------------------------------------- privileged re-auth (L1) */

/**
 * Does this user patch touch privilege (roles or active/suspended status)?
 * Those are the changes that need a fresh TOTP re-auth; a pure profile edit
 * (name, avatar, availability) does not. Pure; exported for the unit test.
 */
export function updateTouchesPrivilege(patch: { roles?: string[]; status?: string }): boolean {
  return patch.roles !== undefined || patch.status !== undefined;
}

/**
 * Would this patch remove the admin role from, or suspend, a user who is
 * currently an active admin? The last-admin guard only has to run then. Pure;
 * exported for the unit test.
 */
export function patchRemovesOrDemotesAdmin(before: { roles: readonly string[]; status: string }, patch: { roles?: string[]; status?: string }): boolean {
  const wasActiveAdmin = before.status === "active" && before.roles.includes("admin");
  if (!wasActiveAdmin) return false;
  const demoted = patch.roles !== undefined && !patch.roles.includes("admin");
  const suspended = patch.status === "suspended";
  return demoted || suspended;
}

/**
 * One replay guard for every use of an admin's authenticator code: the
 * sign-in step (`completeTotp`), the approval and FX step-up (`stepUp` in
 * approval.service.ts) and the privileged re-auth (`requireFreshTotp`). All
 * three burn the code under the same replay key and scope, so a code accepted
 * by one cannot be accepted again by another inside its window (final review
 * LOW-1).
 *
 * Attempt budgets are separate. `enforceRateLimit` counts every call, the
 * successful ones too, so one shared bucket let a busy admin's step-ups and
 * user-admin re-auths lock them out of signing in. The sign-in and the
 * step-up keep the `admin_totp:<id>` bucket they always shared; the re-auth
 * has its own `admin_reauth:<id>` bucket with the same budget. Pure; exported
 * for the unit test and approval.service.ts.
 */
export const ADMIN_TOTP_ATTEMPTS = { limit: 8, windowSeconds: 600 } as const;
/** `idempotency_keys.scope` of a burned admin TOTP code. */
export const ADMIN_TOTP_REPLAY_SCOPE = "admin_totp";
/** Postgres rate-limit bucket for sign-in and step-up TOTP attempts by one admin. */
export function adminTotpAttemptKey(userId: string): string {
  return `admin_totp:${userId}`;
}
/** Attempt budget of the privileged re-auth: its own bucket, same size as the sign-in's. */
export const ADMIN_REAUTH_ATTEMPTS = { limit: 8, windowSeconds: 600 } as const;
/** Postgres rate-limit bucket for privileged re-auth TOTP attempts by one admin. */
export function adminReauthAttemptKey(userId: string): string {
  return `admin_reauth:${userId}`;
}
/** Replay-guard key for one code of one admin (whitespace ignored, code hashed). */
export function adminTotpReplayKey(userId: string, code: string): string {
  return `totp:${userId}:${sha256Hex(code.replace(/\s+/g, "")).slice(0, 24)}`;
}
/** How long a burned code stays burned: longer than its ±1-step validity window. */
const ADMIN_TOTP_REPLAY_MS = 120_000;

/**
 * Fresh TOTP re-authentication for a privileged admin mutation (audit L1):
 * admin user-create, role/status change, and password+TOTP reset. The actor
 * must supply a current code from their own authenticator; it is verified the
 * same way a sign-in is (`openTotpSecret` + `verifyTotp`), charged to its own
 * attempt bucket, and burned through the shared admin TOTP replay guard above,
 * so a code already used to sign in or for a step-up is refused here, and the
 * reverse. Fails closed: a missing code is refused, not waved through.
 * Exported for the unit test.
 */
export async function requireFreshTotp(actor: Actor, code: string | undefined): Promise<void> {
  const userId = actor.id;
  if (!userId) throw Errors.unauthorized();
  const normalized = code?.replace(/\s+/g, "") ?? "";
  const ctx = { ipHash: actor.ipHash, userAgent: actor.userAgent };
  if (!normalized) throw Errors.totpRequired();
  await enforceRateLimit({ key: adminReauthAttemptKey(userId), ...ADMIN_REAUTH_ATTEMPTS });
  const user = await adminRepo.findTotpSecret(userId);
  if (!user || user.deletedAt || user.status !== "active" || !user.totpEnabled || !user.totpSecretEncrypted) {
    throw Errors.totpEnrolmentRequired();
  }
  const opened = openTotpSecret(user.totpSecretEncrypted);
  if (!verifyTotp(opened.secret, normalized)) {
    await audit({ type: "admin", id: userId, roles: [], permissions: new Set(), ...ctx }, "auth.reauth_failed", { type: "admin_user", id: userId });
    throw Errors.unauthorized("That authenticator code didn't match. Codes change every 30 seconds.");
  }
  // Shared replay guard (LOW-1): the same key and scope as the sign-in and the
  // step-up, so a code burned by any of them is refused here, and the reverse.
  try {
    await prisma.idempotencyKey.create({
      data: { key: adminTotpReplayKey(userId, normalized), scope: ADMIN_TOTP_REPLAY_SCOPE, requestHash: "used", completedAt: new Date(), expiresAt: new Date(Date.now() + ADMIN_TOTP_REPLAY_MS) },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      await audit({ type: "admin", id: userId, roles: [], permissions: new Set(), ...ctx }, "auth.totp_replayed", { type: "admin_user", id: userId });
      throw Errors.unauthorized("That code was already used. Wait for the next one.");
    }
    throw error;
  }
  // Like the step-up: only after the code matched and was burned; conditional and never throws.
  if (opened.legacy) await authService.rewrapLegacyTotp(userId, user.totpSecretEncrypted, opened.secret, ctx);
}

/**
 * Last-admin guard (audit L1): refuse a change that would leave no active,
 * MFA-enabled administrator. Counts admins other than `userId`; TOTP-enabled
 * because an admin who has not enrolled holds no permissions and cannot
 * administer (actorFromUser).
 *
 * Runs against the caller-supplied client so it can execute inside the same
 * write transaction as the demotion/suspension: the count and the write must
 * be one atomic, SERIALIZABLE unit. An unlocked count followed by a separate
 * write is a TOCTOU race — two concurrent requests each demoting one of the
 * last two admins would both see `others === 1`, both pass, and leave zero
 * active admins. Under SERIALIZABLE the two transactions form a read/write
 * dependency cycle (each reads the other's admin row while writing its own),
 * so the database aborts one; the loser retries and then sees `others === 0`.
 */
async function assertNotLastActiveAdmin(db: Pick<Tx, "adminUser">, userId: string): Promise<void> {
  const others = await db.adminUser.count({
    where: { id: { not: userId }, deletedAt: null, status: "active", totpEnabled: true, roles: { some: { role: { code: "admin" } } } },
  });
  if (others === 0) throw Errors.conflict("Cannot remove or demote the last active administrator");
}

/**
 * SQLSTATE 40001 (serialization_failure) or 40P01 (deadlock_detected), as a
 * standalone token, or the Postgres message text for either. The token must
 * not touch a letter, digit, underscore or hyphen on either side, so an id or
 * a longer number that merely contains the digits does not match.
 */
const SERIALIZATION_FAILURE = /(?<![\w-])(?:40001|40P01)(?![\w-])|could not serialize access|deadlock detected/i;

/**
 * A transaction lost a serialization or deadlock race (SQLSTATE 40001 or
 * 40P01). Prisma normally reports that as P2034. A failure raised at COMMIT
 * (or through a raw query) can surface under another known code (P2028,
 * P2010) with the SQLSTATE only in the metadata or message, and an engine
 * path can raise an unknown-request error carrying the raw SQLSTATE; both are
 * the same retryable race and must not become a 500.
 */
function isSerializationFailure(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2034") return true;
    const metaCode = (error.meta as { code?: unknown } | undefined)?.code;
    if (metaCode === "40001" || metaCode === "40P01") return true;
    return SERIALIZATION_FAILURE.test(error.message);
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) return SERIALIZATION_FAILURE.test(error.message);
  return false;
}

export const authService = {
  /* ---------------------------------------------------------------- login */

  async login(input: { email: string; password: string; ip?: string; userAgent?: string }) {
    const email = input.email.toLowerCase().trim();
    const e = env();
    await enforceRateLimit({ key: `admin_login:email:${sha256Hex(email).slice(0, 16)}`, limit: e.ADMIN_LOGIN_RATE_LIMIT_PER_15MIN, windowSeconds: 900 });
    if (input.ip) await enforceRateLimit({ key: `admin_login:ip:${hashIp(input.ip)}`, limit: 20, windowSeconds: 900 });

    const creds = await adminRepo.findCredentialsByEmail(email);
    const ctx = { ipHash: hashIp(input.ip), userAgent: input.userAgent };
    const genericFail = () => Errors.unauthorized("Email or password is incorrect");

    if (!creds) {
      // Constant-ish time: still run a hash verify so timing does not reveal existence.
      verifyPassword(input.password, DUMMY_HASH);
      log.warn("admin.login.unknown_email", { emailHash: sha256Hex(email).slice(0, 12) });
      throw genericFail();
    }
    if (creds.status !== "active") {
      // Same message and same cost as an unknown email — the response must not reveal that the account exists (§13.2).
      verifyPassword(input.password, DUMMY_HASH);
      await audit({ type: "admin", id: creds.id, roles: [], permissions: new Set(), ...ctx }, "auth.login_suspended", { type: "admin_user", id: creds.id });
      throw genericFail();
    }
    if (creds.lockedUntil && creds.lockedUntil > new Date()) {
      throw Errors.unauthorized("Too many failed attempts. Try again in a few minutes.");
    }

    if (!verifyPassword(input.password, creds.passwordHash)) {
      const failed = creds.failedLoginCount + 1;
      await prisma.adminUser.update({
        where: { id: creds.id },
        data: {
          failedLoginCount: failed,
          lockedUntil: failed >= LOCK_AFTER ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null,
        },
      });
      await audit({ type: "admin", id: creds.id, roles: [], permissions: new Set(), ...ctx }, "auth.login_failed", { type: "admin_user", id: creds.id });
      throw genericFail();
    }

    await prisma.adminUser.update({ where: { id: creds.id }, data: { failedLoginCount: 0, lockedUntil: null } });
    const stage: "totp" | "enrol" = creds.totpEnabled ? "totp" : "enrol";
    const token = await signPendingToken({ sub: creds.id, stage });
    await audit({ type: "admin", id: creds.id, roles: [], permissions: new Set(), ...ctx }, "auth.password_ok", { type: "admin_user", id: creds.id }, { after: { stage } });
    return { stage, token };
  },

  /* ----------------------------------------------------------------- totp */

  /** Starts (or restarts) MFA enrolment for a pending user. */
  async beginTotpEnrolment(pendingToken: string | undefined) {
    const claims = pendingToken ? await verifyPendingToken(pendingToken) : null;
    if (!claims || claims.stage !== "enrol") throw Errors.unauthorized("Sign in again to set up two-factor authentication");
    const user = await adminRepo.findTotpSecret(claims.sub);
    if (!user || user.deletedAt || user.status !== "active") throw Errors.unauthorized();
    if (user.totpEnabled) throw Errors.conflict("Two-factor authentication is already enabled");
    const secret = generateTotpSecret();
    await prisma.adminUser.update({ where: { id: claims.sub }, data: { totpSecretEncrypted: encryptSecret(secret) } });
    return { secret, otpauthUri: totpUri(secret, user.email) };
  },

  /** Verifies a TOTP code for a pending login (either stage) and mints the session. */
  async completeTotp(input: { pendingToken?: string; code: string; ip?: string; userAgent?: string }) {
    const claims = input.pendingToken ? await verifyPendingToken(input.pendingToken) : null;
    if (!claims) throw Errors.unauthorized("Your sign-in expired. Start again.");
    await enforceRateLimit({ key: adminTotpAttemptKey(claims.sub), ...ADMIN_TOTP_ATTEMPTS });

    const user = await adminRepo.findTotpSecret(claims.sub);
    if (!user || user.deletedAt || user.status !== "active" || !user.totpSecretEncrypted) {
      throw Errors.totpEnrolmentRequired();
    }
    // Under TOTP_ENCRYPTION_KEY, or (temporarily) the legacy derived key: re-wrapped below once the code matches.
    const opened = openTotpSecret(user.totpSecretEncrypted);
    if (!verifyTotp(opened.secret, input.code)) {
      await audit({ type: "admin", id: claims.sub, roles: [], permissions: new Set(), ipHash: hashIp(input.ip), userAgent: input.userAgent }, "auth.totp_failed", { type: "admin_user", id: claims.sub });
      throw Errors.unauthorized("That code didn't match. Codes change every 30 seconds.");
    }

    // Replay guard: a code that already minted a session cannot be used again
    // inside its validity window (RFC 6238 §5.2). Keyed on user + code, kept
    // for 2 minutes, so a sniffed code is worthless after first use.
    // Shared with the step-up and the privileged re-auth (LOW-1): see adminTotpReplayKey.
    try {
      await prisma.idempotencyKey.create({
        data: { key: adminTotpReplayKey(claims.sub, input.code), scope: ADMIN_TOTP_REPLAY_SCOPE, requestHash: "used", completedAt: new Date(), expiresAt: new Date(Date.now() + ADMIN_TOTP_REPLAY_MS) },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        await audit({ type: "admin", id: claims.sub, roles: [], permissions: new Set(), ipHash: hashIp(input.ip), userAgent: input.userAgent }, "auth.totp_replayed", { type: "admin_user", id: claims.sub });
        throw Errors.unauthorized("That code was already used. Wait for the next one.");
      }
      throw error;
    }
    void prisma.idempotencyKey.deleteMany({ where: { scope: ADMIN_TOTP_REPLAY_SCOPE, expiresAt: { lt: new Date() } } }).catch(() => {});

    if (claims.stage === "enrol" && !user.totpEnabled) {
      await prisma.adminUser.update({ where: { id: claims.sub }, data: { totpEnabled: true } });
    }
    if (opened.legacy) {
      await authService.rewrapLegacyTotp(claims.sub, user.totpSecretEncrypted, opened.secret, { ipHash: hashIp(input.ip), userAgent: input.userAgent });
    }

    return authService.createSession(claims.sub, { ip: input.ip, userAgent: input.userAgent });
  },

  /**
   * Lazy TOTP re-wrap (recheck P3-2). Call only after a code verified
   * against `secret`, which `openTotpSecret` opened from `stored` with the
   * temporary legacy key: stores it under TOTP_ENCRYPTION_KEY, conditional on
   * the row still holding `stored`, and audits ids only. Never throws: a
   * failed re-wrap leaves the legacy value, which the next sign-in retries.
   */
  async rewrapLegacyTotp(userId: string, stored: string, secret: string, ctx: { ipHash?: string; userAgent?: string } = {}): Promise<boolean> {
    try {
      const r = await prisma.adminUser.updateMany({ where: { id: userId, totpSecretEncrypted: stored }, data: { totpSecretEncrypted: encryptSecret(secret) } });
      if (r.count !== 1) return false;
      await audit({ type: "admin", id: userId, roles: [], permissions: new Set(), ...ctx }, "auth.totp_rewrapped", { type: "admin_user", id: userId });
      return true;
    } catch {
      log.warn("admin.totp_rewrap_failed", { userId });
      return false;
    }
  },

  /* -------------------------------------------------------------- session */

  async createSession(userId: string, ctx: { ip?: string; userAgent?: string }) {
    const hours = env().AUTH_ADMIN_SESSION_HOURS || 8;
    const expiresAt = new Date(Date.now() + hours * 3600_000);
    const sid = uuidv7();
    const refresh = randomToken(32);
    await prisma.adminSession.create({
      data: { id: sid, adminUserId: userId, refreshHash: sha256Hex(refresh), userAgent: ctx.userAgent, ipHash: hashIp(ctx.ip), expiresAt },
    });
    await prisma.adminUser.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    await audit({ type: "admin", id: userId, roles: [], permissions: new Set(), ipHash: hashIp(ctx.ip), userAgent: ctx.userAgent }, "auth.login", { type: "admin_session", id: sid });
    const token = await signSessionToken({ sid, sub: userId }, expiresAt);
    return { token, expiresAt, sessionId: sid };
  },

  async logout(sessionToken: string | undefined) {
    const claims = sessionToken ? await verifySessionToken(sessionToken) : null;
    if (!claims) return;
    await prisma.adminSession.updateMany({ where: { id: claims.sid, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit({ type: "admin", id: claims.sub, roles: [], permissions: new Set() }, "auth.logout", { type: "admin_session", id: claims.sid });
  },

  async revokeAllSessions(actor: Actor, userId: string) {
    requirePermission(actor, "users.manage");
    await prisma.adminSession.updateMany({ where: { adminUserId: userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(actor, "auth.revoke_all", { type: "admin_user", id: userId });
  },

  /* ------------------------------------------------------------- resolve */

  /** Route handlers. */
  async resolveRequest(req: NextRequest): Promise<ResolvedSession | null> {
    // Audit rows carry this hash, so it must come from the trusted-proxy contract, never a raw client header.
    return resolveFromToken(sessionTokenFromRequest(req), { ipHash: hashIp(clientIp(req)), userAgent: userAgent(req) });
  },

  /** Server Components / Server Actions. */
  async resolveCookies(): Promise<ResolvedSession | null> {
    return resolveCookiesCached();
  },

  async requireRequest(req: NextRequest, permission?: Permission): Promise<ResolvedSession> {
    const s = await authService.resolveRequest(req);
    if (!s) throw Errors.unauthorized();
    if (permission) requirePermission(s.actor, permission);
    return s;
  },

  async requireCookies(permission?: Permission): Promise<ResolvedSession> {
    const s = await authService.resolveCookies();
    if (!s) throw Errors.unauthorized();
    if (permission) requirePermission(s.actor, permission);
    return s;
  },

  async pendingStageFromRequest(req: NextRequest) {
    const claims = await verifyPendingToken(pendingTokenFromRequest(req) ?? "");
    return claims?.stage ?? null;
  },

  async pendingStageFromCookies() {
    const claims = await verifyPendingToken((await pendingTokenFromCookies()) ?? "");
    return claims?.stage ?? null;
  },

  /* -------------------------------------------------------- user admin */

  async listUsers(actor: Actor) {
    requirePermission(actor, "users.manage");
    return adminRepo.list();
  },

  async createUser(
    actor: Actor,
    input: { email: string; fullName: string; password?: string; roles: string[]; whatsappDisplayName?: string; shift?: string; languages?: string[]; skills?: string[]; title?: string; totpCode?: string },
  ) {
    requirePermission(actor, "users.manage");
    // L1: creating a staff account is privileged — require a fresh TOTP re-auth.
    await requireFreshTotp(actor, input.totpCode);
    const email = input.email.toLowerCase().trim();
    const existing = await prisma.adminUser.findUnique({ where: { email } });
    if (existing && !existing.deletedAt) throw Errors.conflict("An account with that email already exists");
    const roles = await adminRepo.roleIdsByCode(input.roles);
    if (roles.length !== input.roles.length) throw Errors.validation({ roles: "Unknown role" });
    if (input.password !== undefined && input.password.length < MIN_PASSWORD_LENGTH) {
      throw Errors.validation({ password: `Use at least ${MIN_PASSWORD_LENGTH} characters` });
    }
    const password = input.password ?? randomToken(12);
    const id = uuidv7();
    await prisma.$transaction(async (tx) => {
      await tx.adminUser.create({
        data: {
          id,
          email,
          fullName: input.fullName.trim(),
          passwordHash: hashPassword(password),
          whatsappDisplayName: input.whatsappDisplayName?.trim() || input.fullName.trim().split(" ")[0],
          roles: { create: roles.map((r) => ({ roleId: r.id })) },
          availability: {
            create: {
              shift: input.shift ?? "IST",
              languages: input.languages ?? ["English", "Hindi"],
              skills: input.skills ?? [],
              title: input.title ?? "Dubai trip specialist",
              status: "available",
            },
          },
        },
      });
      await audit(actor, "users.create", { type: "admin_user", id }, { after: { email, roles: input.roles } }, tx);
    }, TX_OPTIONS);
    // Returned once, never stored in clear. Caller shows it to the admin to hand over.
    return { id, temporaryPassword: password };
  },

  async updateUser(
    actor: Actor,
    userId: string,
    patch: { fullName?: string; status?: "active" | "suspended"; roles?: string[]; whatsappDisplayName?: string; photoUrl?: string; shift?: string; languages?: string[]; skills?: string[]; title?: string; maxConcurrent?: number; availabilityStatus?: "available" | "busy" | "away" | "offline"; totpCode?: string },
  ) {
    requirePermission(actor, "users.manage");
    // `before` is the audit snapshot and the 404 check only. Whether the
    // last-admin guard runs is decided INSIDE the write transaction below, from
    // the target's roles and status as that transaction sees them.
    const before = await adminRepo.findById(userId);
    if (!before) throw Errors.notFound("User");
    // L1: a role or status change is privileged and needs a fresh TOTP re-auth.
    const privileged = updateTouchesPrivilege(patch);
    if (privileged) await requireFreshTotp(actor, patch.totpCode);
    // Resolve role ids before the write transaction (no DB write, and it can
    // throw a validation error that must not roll anything back).
    let roleIds: { id: string }[] | null = null;
    if (patch.roles) {
      const roles = await adminRepo.roleIdsByCode(patch.roles);
      if (roles.length !== patch.roles.length) throw Errors.validation({ roles: "Unknown role" });
      roleIds = roles;
    }

    // L1 (TOCTOU fix): a privileged change runs the last-admin decision, the
    // guard and every write it protects in ONE SERIALIZABLE transaction. The
    // guarded count reads the other active admins; the role delete/create or
    // the status flip writes this admin's rows. Concurrent demotions of the
    // last two admins then conflict at the database (SSI read/write cycle)
    // instead of both passing a stale count.
    //
    // A profile-only edit (name, photo, availability) cannot strip an admin, so
    // it keeps the default isolation: a concurrent sign-in or another admin
    // change must not turn a name or photo edit into a 409.
    try {
      return await prisma.$transaction(
        async (tx) => {
          if (privileged) {
            // Re-read the target's roles and status in this transaction. The
            // pre-transaction `before` may be stale (a concurrent request can
            // promote or reactivate the target in between), so it must not
            // decide whether the guard runs.
            const current = await tx.adminUser.findFirst({
              where: { id: userId, deletedAt: null },
              select: { status: true, roles: { select: { role: { select: { code: true } } } } },
            });
            if (!current) throw Errors.notFound("User");
            const currentRoles = current.roles.map((r) => r.role.code);
            if (patchRemovesOrDemotesAdmin({ roles: currentRoles, status: current.status }, patch)) await assertNotLastActiveAdmin(tx, userId);
          }
          if (roleIds) {
            await tx.adminUserRole.deleteMany({ where: { adminUserId: userId } });
            await tx.adminUserRole.createMany({ data: roleIds.map((r) => ({ adminUserId: userId, roleId: r.id })) });
          }
          await tx.adminUser.update({
            where: { id: userId },
            data: {
              fullName: patch.fullName?.trim(),
              status: patch.status,
              whatsappDisplayName: patch.whatsappDisplayName?.trim(),
              photoUrl: patch.photoUrl?.trim(),
              availability: {
                upsert: {
                  create: { shift: patch.shift ?? "IST", languages: patch.languages ?? [], skills: patch.skills ?? [], title: patch.title, maxConcurrent: patch.maxConcurrent ?? 8, status: patch.availabilityStatus ?? "available" },
                  update: { shift: patch.shift, languages: patch.languages, skills: patch.skills, title: patch.title, maxConcurrent: patch.maxConcurrent, status: patch.availabilityStatus },
                },
              },
            },
          });
          if (patch.status === "suspended") {
            await tx.adminSession.updateMany({ where: { adminUserId: userId, revokedAt: null }, data: { revokedAt: new Date() } });
          }
          // Audit in the same unit as the change (as createUser and
          // resetCredentials do): no committed change without its audit row.
          const after = await adminRepo.findById(userId, tx);
          await audit(actor, "users.update", { type: "admin_user", id: userId }, { before, after }, tx);
          return after;
        },
        privileged ? { ...TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : TX_OPTIONS,
      );
    } catch (error) {
      // A serialization failure means a concurrent change touched the same
      // admin set. Fail closed with a retryable conflict, never a 500: the
      // invariant held, the caller just has to re-check and try again.
      if (isSerializationFailure(error)) {
        throw new AppError({
          status: 409,
          code: "CONFLICT",
          message: "Another administrator change was in progress, so this one was not saved.",
          recovery: "Reload the user list, check the current roles and status, then try again.",
          retryable: true,
        });
      }
      throw error;
    }
  },

  /** Admin-initiated reset; also clears MFA so the user re-enrols on next login. */
  async resetCredentials(actor: Actor, userId: string, opts: { resetTotp?: boolean; totpCode?: string } = {}) {
    requirePermission(actor, "users.manage");
    // L1: a password (and optional TOTP) reset is privileged — require a fresh TOTP re-auth.
    await requireFreshTotp(actor, opts.totpCode);
    const password = randomToken(12);
    await prisma.$transaction(async (tx) => {
      await tx.adminUser.update({
        where: { id: userId },
        data: {
          passwordHash: hashPassword(password),
          failedLoginCount: 0,
          lockedUntil: null,
          ...(opts.resetTotp ? { totpEnabled: false, totpSecretEncrypted: null } : {}),
        },
      });
      await tx.adminSession.updateMany({ where: { adminUserId: userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit(actor, "users.reset_credentials", { type: "admin_user", id: userId }, { after: { resetTotp: Boolean(opts.resetTotp) } }, tx);
    }, TX_OPTIONS);
    return { temporaryPassword: password };
  },

  /** Self-service password change (re-auth with current password). */
  async changePassword(session: ResolvedSession, input: { currentPassword: string; newPassword: string }) {
    const creds = await adminRepo.findCredentialsByEmail(session.user.email);
    if (!creds || !verifyPassword(input.currentPassword, creds.passwordHash)) throw Errors.unauthorized("Current password is incorrect");
    if (input.newPassword.length < MIN_PASSWORD_LENGTH) throw Errors.validation({ newPassword: `Use at least ${MIN_PASSWORD_LENGTH} characters` });
    await prisma.adminUser.update({ where: { id: session.user.id }, data: { passwordHash: hashPassword(input.newPassword) } });
    await prisma.adminSession.updateMany({ where: { adminUserId: session.user.id, revokedAt: null, NOT: { id: session.sessionId } }, data: { revokedAt: new Date() } });
    await audit(session.actor, "auth.password_changed", { type: "admin_user", id: session.user.id });
  },
};
