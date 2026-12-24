import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { audit } from "../lib/audit";
import type { Actor } from "../lib/actor";
import { Errors } from "../lib/errors";
import { parseWith } from "../lib/http";
import { APPROVAL_FROM_MAX_AED_MINOR, PAY_LINK_MAX_HOURS, STAFF_DESK_LIMITS_KEY, type DeskLimits } from "./contracts";

/**
 * The Desk limits: one `settings` row, `staff_desk.limits` (plan 2.12). Amounts are whole
 * AED fils.
 *
 *  - Read straight from the database, never through the 60-second settings cache: a
 *    lowered limit counts for the very next press.
 *  - Fails closed. A missing row, a missing field or a value out of range answers null,
 *    and every caller refuses with `limits_missing`. There are no money defaults in code,
 *    so a typo can never open a larger sale. Only `linkCurrencies` and `linkMaxHours`
 *    have defaults, and those are the narrowest choice and the hard cap.
 *  - The owner's approval rule is a ceiling here and in the database (CHECK on 250000):
 *    the setting may ask for approval earlier, never later.
 */

const fils = z.number().int().max(1_000_000_000);

export const deskLimitsSchema = z
  .object({
    maxOrderSellAedMinor: fils.positive(),
    approvalFromTotalAedMinor: fils.positive().max(APPROVAL_FROM_MAX_AED_MINOR),
    maxNetPerBookingMinor: fils.positive(),
    maxNetPerStaffPerDayMinor: fils.positive(),
    /** Required on purpose: the owner sets it when the wallet is funded. */
    minWalletAfterMinor: fils.min(0),
    maxItemsPerOrder: z.number().int().min(1).max(5),
    /** 0 stops new payments without touching the switch. */
    maxDeskUncapturedHolds: z.number().int().min(0).max(100),
    maxDeskRiskyPaymentsPer15Min: z.number().int().min(0).max(100),
    staffReadsPerMinute: z.number().int().min(0).max(600),
    pilotStaffIds: z.array(z.string().uuid()).max(200),
    linkCurrencies: z
      .array(z.enum(["AED", "INR"]))
      .min(1)
      .refine((c) => new Set(c).size === c.length, "each currency once")
      .default(["AED"]),
    linkMaxHours: z.number().int().min(1).max(PAY_LINK_MAX_HOURS).default(PAY_LINK_MAX_HOURS),
  })
  // A misspelt field is an error, not a silently ignored limit.
  .strict();

/** The limits in a raw settings value, or null when it is missing or not valid in full. */
export function parseDeskLimits(value: unknown): DeskLimits | null {
  const parsed = deskLimitsSchema.safeParse(value ?? null);
  return parsed.success ? parsed.data : null;
}

/** The limits in force now, or null: then nothing can be sold (`limits_missing`). Pass the transaction inside one. */
export async function readDeskLimits(db: Pick<Tx, "setting"> = prisma): Promise<DeskLimits | null> {
  const row = await db.setting.findUnique({ where: { key: STAFF_DESK_LIMITS_KEY }, select: { value: true } });
  return parseDeskLimits(row?.value);
}

/**
 * Replaces the limits. Only an administrator with full rights and a fresh
 * authenticator code; this and `closeOrder` are the only Desk operations that ask
 * for one, because neither is a booking step. The audit row, with the values before
 * and after, is written in the same transaction.
 */
export async function updateDeskLimits(actor: Actor, next: unknown, totpCode: string | undefined): Promise<DeskLimits> {
  // Loaded here, not at the top: the booking engine reads the limits and must not pull in sign-in and approvals.
  const [{ hasFullRights }, { requireFreshTotp }] = await Promise.all([import("../services/approval.service"), import("../services/auth.service")]);
  if (!hasFullRights(actor)) throw Errors.forbidden();
  // Before the code: a typing mistake in a field must not use one up.
  const limits: DeskLimits = parseWith(deskLimitsSchema, next);
  await requireFreshTotp(actor, totpCode);
  await prisma.$transaction(async (tx) => {
    const [before] = await tx.$queryRaw<{ value: Prisma.JsonValue }[]>`SELECT value FROM settings WHERE key = ${STAFF_DESK_LIMITS_KEY} FOR UPDATE`;
    const data = { value: limits as unknown as Prisma.InputJsonValue, updatedBy: actor.id };
    await tx.setting.upsert({ where: { key: STAFF_DESK_LIMITS_KEY }, create: { key: STAFF_DESK_LIMITS_KEY, ...data }, update: data });
    await audit(actor, "desk.limits_changed", { type: "setting", id: STAFF_DESK_LIMITS_KEY }, { before: before?.value ?? null, after: limits }, tx);
  }, TX_OPTIONS);
  return limits;
}
