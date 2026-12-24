import "server-only";
import { prisma, type Tx } from "../lib/db";

/**
 * Settings row `refunds.partial_steps` (doc 32): whether a new quote may promise
 * partial refunds after the free window. Only the exact value `true` switches it
 * on; a missing row or anything else is off. Read straight from the database, so
 * switching off counts for the next quote.
 *
 * It decides what is promised, never what is honoured: an order sold with steps
 * keeps them, whatever the setting says later.
 */
export const PARTIAL_REFUND_STEPS_KEY = "refunds.partial_steps";

export async function partialRefundStepsOn(db: Pick<Tx, "setting"> = prisma): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: PARTIAL_REFUND_STEPS_KEY }, select: { value: true } });
  return row?.value === true;
}
