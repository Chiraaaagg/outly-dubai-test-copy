import type { Currency } from "@/lib/types";

/**
 * The AED value of a Desk sale: the figure the approval limit and the largest sale are
 * tested on (plan 2.26). Pure.
 *
 *  - AED: the total itself.
 *  - INR: the higher of two figures. One is what the same lines cost on the website in AED.
 *    The other is the rupee total at the stored rate, rounded up. The stored rate carries a
 *    small buffer that makes a plain conversion come out low, and rupee prices are authored,
 *    not converted, so neither figure alone is safe against a limit.
 *  - No usable rate: no value, and the sale is refused. There is no fallback rate.
 */

export type AedValue = { ok: true; aedMinor: bigint } | { ok: false; reason: "fx_missing" };

export interface AedValueInput {
  currency: Currency;
  /** The whole order in `currency`, minor units. */
  totalMinor: bigint;
  /** The same lines at their AED website price, fils. */
  authoredAedMinor: bigint;
  /** Rupees per dirham as stored in `pricing.fx_inr_per_aed`, e.g. "24.10". Not used for AED. */
  inrPerAed: string | null;
}

/** "24.10" is 2410n. Null when it is not a positive decimal with at most two places, the form the database accepts too. */
function rateHundredths(inrPerAed: string | null): bigint | null {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(inrPerAed ?? "");
  if (!m?.[1]) return null;
  const rate = BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  return rate > 0n ? rate : null;
}

export function aedValueOf(input: AedValueInput): AedValue {
  if (input.currency === "AED") return { ok: true, aedMinor: input.totalMinor };
  const rate = rateHundredths(input.inrPerAed);
  if (rate === null) return { ok: false, reason: "fx_missing" };
  // Paise times 100, over rupees per dirham times 100, is fils. Rounded up: the strict direction.
  const converted = (input.totalMinor * 100n + rate - 1n) / rate;
  return { ok: true, aedMinor: converted > input.authoredAedMinor ? converted : input.authoredAedMinor };
}
