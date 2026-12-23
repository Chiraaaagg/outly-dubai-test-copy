/**
 * The staff Desk part of the disposable shop: one Desk agent, one Desk manager and
 * the `staff_desk.limits` row (doc 31 §2.11, §2.12). Called by setup.ts; a browser
 * fixture may call it too.
 *
 * Synthetic people only. Passwords and authenticator secrets are made fresh on every
 * run and written, with a live session cookie each, to the one file named by
 * SHOP_DESK_LOGIN_FILE (mode 600, outside the repository). They are never printed.
 * Without that variable the accounts exist but nobody can sign in with them.
 *
 * The caller has already run the target guard (scripts/lib/target-guard); it runs
 * here again because these are accounts that can take payments.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { assertDisposableDbLive } from "../lib/target-guard";

/** Each person keeps an ordinary role and gets the Desk role on top, as in production. */
const PEOPLE = [
  { key: "agent", email: "zz-desk-agent@outlyy.test", fullName: "ZZ Desk Agent", roles: ["agent", "desk_agent"] },
  { key: "manager", email: "zz-desk-manager@outlyy.test", fullName: "ZZ Desk Manager", roles: ["agent_lead", "desk_approver"] },
] as const;

export type DeskStaffIds = Record<(typeof PEOPLE)[number]["key"], string>;

export async function seedDeskStaff(guard: Parameters<typeof assertDisposableDbLive>[1] = {}): Promise<DeskStaffIds> {
  const { prisma } = await import("../../src/server/lib/db");
  await assertDisposableDbLive(prisma, guard);
  const { uuidv7 } = await import("../../src/server/lib/ids");
  const { encryptSecret, generateTotpSecret, hashPassword, randomToken } = await import("../../src/server/lib/crypto");
  const { sessionCookieName } = await import("../../src/server/lib/session");
  const { authService } = await import("../../src/server/services/auth.service");
  const { deskLimitsSchema } = await import("../../src/server/staffdesk/desk-limits");
  const { STAFF_DESK_LIMITS_KEY } = await import("../../src/server/staffdesk/contracts");

  const loginFile = process.env.SHOP_DESK_LOGIN_FILE;
  const ids: Partial<DeskStaffIds> = {};
  const logins: Record<string, { email: string; password: string; totpSecret: string; cookie: string }> = {};

  for (const person of PEOPLE) {
    const password = randomToken(18);
    const totpSecret = generateTotpSecret();
    const access = { passwordHash: hashPassword(password), totpEnabled: true, totpSecretEncrypted: encryptSecret(totpSecret), status: "active" as const, deletedAt: null };
    const { id } = await prisma.adminUser.upsert({
      where: { email: person.email },
      create: { id: uuidv7(), email: person.email, fullName: person.fullName, ...access },
      update: access,
      select: { id: true },
    });
    const roles = await prisma.role.findMany({ where: { code: { in: [...person.roles] } }, select: { id: true } });
    if (roles.length !== person.roles.length) throw new Error("desk staff: the Desk roles are missing; run the migrations and the seed first (scripts/db.mjs)");
    await prisma.adminUserRole.deleteMany({ where: { adminUserId: id } });
    await prisma.adminUserRole.createMany({ data: roles.map((r) => ({ adminUserId: id, roleId: r.id })) });
    ids[person.key] = id;
    if (loginFile) {
      const { token } = await authService.createSession(id, { userAgent: "shop-desk-staff" });
      logins[person.key] = { email: person.email, password, totpSecret, cookie: `${sessionCookieName()}=${token}` };
    }
  }

  // The pilot amounts of the plan. The wallet floor is 0 here only: in production the owner sets it, and nothing sells without it.
  const limits = deskLimitsSchema.parse({
    maxOrderSellAedMinor: 350_000,
    approvalFromTotalAedMinor: 250_000,
    maxNetPerBookingMinor: 50_000,
    maxNetPerStaffPerDayMinor: 250_000,
    minWalletAfterMinor: 0,
    maxItemsPerOrder: 1,
    maxDeskUncapturedHolds: 3,
    maxDeskRiskyPaymentsPer15Min: 5,
    staffReadsPerMinute: 6,
    pilotStaffIds: Object.values(ids),
  });
  await prisma.setting.upsert({ where: { key: STAFF_DESK_LIMITS_KEY }, create: { key: STAFF_DESK_LIMITS_KEY, value: limits }, update: { value: limits } });

  if (loginFile) {
    writeFileSync(loginFile, `${JSON.stringify(logins, null, 2)}\n`, { mode: 0o600 });
    chmodSync(loginFile, 0o600);
  }
  console.log(JSON.stringify({ desk: { agent: ids.agent, manager: ids.manager, limits: STAFF_DESK_LIMITS_KEY, signIn: loginFile ? "written to SHOP_DESK_LOGIN_FILE" : "none (SHOP_DESK_LOGIN_FILE not set)" } }));
  return ids as DeskStaffIds;
}
