/**
 * The partial refund steps after free cancellation ends (doc 32). TravelDesk's
 * ticket lists the tour's own steps, for example 100% up to 72 hours before,
 * 75% up to 48 hours, 50% up to 24 hours. The 100% step stays where it always
 * was (`freeCancellationUntilUtc`); this module owns the steps below it.
 *
 * Pure and safe for the browser. Every doubt ends in no promise: a policy that
 * cannot be read gives no steps, and the booking keeps the older rule.
 */

/** One rule of the supplier's policy: cancelled more than this many hours before the start, this much comes back. */
export interface RefundRule {
  moreThanHours: number;
  refundPercent: number;
}

export interface RefundStep {
  /** 1 to 99. The full refund is not a step here. */
  percent: number;
  moreThanHours: number;
  /** The step's deadline, UTC. A request at or after it no longer gets this step. */
  untilUtc: string;
}

/** Stored beside `freeCancellationUntilUtc` on the quote line and the order item. Absent on orders sold before it existed. */
export interface RefundSteps {
  v: 1;
  /** What the hours count back from: the booked start, or 00:00 Dubai of the service day when no start is known. */
  basis: "slot_start" | "day_start";
  startUtc: string;
  /** Soonest deadline first, highest percent first; never empty. */
  steps: RefundStep[];
}

/** An hour count above this is a typing mistake, not a policy (one year). */
const MAX_HOURS = 24 * 366;

/**
 * The steps a line may promise, or null for none.
 *  - One unreadable rule (not whole numbers, below 0, above 100) and nothing is promised.
 *  - Two rules for the same hours: the lower percent.
 *  - A rule nearer the start never pays more than one further away.
 *  - A step already over, or not later than the full refund deadline, is left out.
 */
export function partialRefundSteps(input: { rules: readonly RefundRule[] | null; startUtc: string; basis: RefundSteps["basis"]; fullUntilUtc: string | null; now: Date }): RefundSteps | null {
  const { rules, basis, now } = input;
  const start = Date.parse(input.startUtc);
  const full = input.fullUntilUtc === null ? Number.NEGATIVE_INFINITY : Date.parse(input.fullUntilUtc);
  if (!rules || Number.isNaN(start) || Number.isNaN(full)) return null;
  const readable = (r: RefundRule) =>
    Number.isInteger(r.moreThanHours) && r.moreThanHours >= 0 && r.moreThanHours <= MAX_HOURS && Number.isInteger(r.refundPercent) && r.refundPercent >= 0 && r.refundPercent <= 100;
  if (!rules.every(readable)) return null;

  const lowest = new Map<number, number>();
  for (const r of rules) lowest.set(r.moreThanHours, Math.min(r.refundPercent, lowest.get(r.moreThanHours) ?? 100));

  // From the furthest rule to the nearest. The same percent again only moves its deadline nearer the start.
  const nearest = new Map<number, number>();
  let percent = 100;
  for (const [hours, p] of [...lowest].sort((a, b) => b[0] - a[0])) {
    percent = Math.min(percent, p);
    nearest.set(percent, hours);
  }
  const steps = [...nearest]
    .filter(([p]) => p >= 1 && p <= 99)
    .map(([p, moreThanHours]) => ({ percent: p, moreThanHours, until: start - moreThanHours * 3600_000 }))
    .filter((s) => s.until > full && s.until > now.getTime())
    .sort((a, b) => a.until - b.until)
    .map((s): RefundStep => ({ percent: s.percent, moreThanHours: s.moreThanHours, untilUtc: new Date(s.until).toISOString() }));
  return steps.length ? { v: 1, basis, startUtc: new Date(start).toISOString(), steps } : null;
}

/** Steps read back from a stored snapshot; null for anything not exactly as `partialRefundSteps` writes it. */
export function readRefundSteps(value: unknown): RefundSteps | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Partial<RefundSteps>;
  if (v.v !== 1 || (v.basis !== "slot_start" && v.basis !== "day_start") || typeof v.startUtc !== "string" || !Array.isArray(v.steps) || v.steps.length === 0) return null;
  const start = Date.parse(v.startUtc);
  let percent = 100;
  let until = Number.NEGATIVE_INFINITY;
  const steps: RefundStep[] = [];
  for (const s of v.steps as unknown[]) {
    if (typeof s !== "object" || s === null) return null;
    const { percent: p, moreThanHours: h, untilUtc } = s as Partial<RefundStep>;
    if (!Number.isInteger(p) || !Number.isInteger(h) || typeof untilUtc !== "string") return null;
    const at = Date.parse(untilUtc);
    // Also refuses NaN: every comparison with it is false.
    if (!(p! >= 1 && p! < percent && h! >= 0 && at > until && at === start - h! * 3600_000)) return null;
    percent = p!;
    until = at;
    steps.push({ percent: p!, moreThanHours: h!, untilUtc });
  }
  return { v: 1, basis: v.basis, startUtc: v.startUtc, steps };
}

/** The step a request made at `now` gets, or null when the last one has passed. The deadline itself is too late. */
export function currentRefundStep(steps: RefundSteps | null | undefined, now: Date): RefundStep | null {
  return steps?.steps.find((s) => now.getTime() < Date.parse(s.untilUtc)) ?? null;
}

/** What comes back of what the client paid for the item, in whole minor units of its own currency; never rounded up. */
export function partialRefundMinor(payableMinor: bigint, percent: number): bigint {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new RangeError("refund percent out of range");
  return payableMinor <= 0n ? 0n : (payableMinor * BigInt(percent)) / 100n;
}

/** "up to 75% back until Y, then up to 50% back until Z", each deadline worded by the caller. The client gets what the operator returns, so each percent is a most. */
export function refundStepsPhrase(steps: readonly RefundStep[], when: (untilUtc: string) => string): string {
  return steps.map((s) => `up to ${s.percent}% back until ${when(s.untilUtc)}`).join(", then ");
}
