import "server-only";
import { Prisma, type DeskFile, type DeskPayLink, type DeskSaleApproval } from "@prisma/client";
import { z } from "zod";
import { supplierGuestName } from "@/lib/guest-name";
import { PAY_PATH } from "@/lib/pay-link";
import { refundStepsPhrase, type RefundSteps } from "@/lib/refund-steps";
import type { Currency, PaxCount } from "@/lib/types";
import { dubaiDayStartUtc, dubaiToday } from "@/lib/utils";
import { requirePermission, SYSTEM_ACTOR, type Actor } from "../lib/actor";
import { audit } from "../lib/audit";
import { sha256Hex } from "../lib/crypto";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { env } from "../lib/env";
import { Errors, isAppError } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { log } from "../lib/logger";
import { aedMinorToInrMinorConservative } from "../domain/margin";
import { MIN_PAYMENT_WINDOW_MS } from "../payments/checkout.service";
import { sagaFor, type PaymentGateway, type PaymentRail } from "../payments/contracts";
import { readExposureLimits, type ExposureLimits } from "../payments/exposure-limits";
import { UnsupportedMethodError } from "../payments/fake-gateways";
import { paymentGateways, railForCurrency, type GatewayRegistry } from "../payments/registry";
import { RESERVE_BUDGET_MS } from "../payments/saga";
import { cancelRequested, PAYMENT_CANCELLED, payLinkIdFor, revokeAuthorisations } from "../payments/staff-authorisation";
import { CHECKOUT_REQUESTED_MIN_LIFETIME_MS, StripeUnsupportedMethodError } from "../payments/stripe/stripe-gateway";
import type { MarginPolicy, MarginService, UnitDefinition } from "../quotes/contracts";
import { cancellationPolicySnapshotOf, storedRefundStepsSchema } from "../quotes/supplier-line-rules";
import { adminRepo } from "../repositories/admin.repo";
import { inquiryRepo } from "../repositories/inquiry.repo";
import { marginService } from "../services/margin.service";
import { itemPayableMinor, orderService, type CreateOrderItemInput } from "../services/order.service";
import { queueDeskSaleAlertInTx } from "../services/owner-alert";
import { canonicalJson, chargedMinorFor } from "../services/quote.service";
import { readinessService } from "../services/readiness.service";
import { bookingAccountId, bookingControl, reconcileKey } from "../services/supplier-booking.service";
import { aedValueOf } from "./aed-value";
import { deskApprovalState, deskDraftOf, deskEmailChecked, isFileId, loadDeskFile, lockDeskFile, type DeskDb } from "./desk-access";
import { dubaiDayTime, plainMoney, serviceDay } from "./desk-labels";
import { readDeskLimits } from "./desk-limits";
import { deskRefusal, deskRefusalCode } from "./desk-refusal";
import { deskOfferVerdict } from "./desk-search.service";
import { DESK_APPROVAL_TTL_MS, type DeskActor, type DeskChangedField, type DeskCommitInput, type DeskCommitResult, type DeskDeliveryChoice, type DeskDraft, type DeskLimits, type DeskRefusalCode } from "./contracts";
import { must } from "@/lib/invariant";

/**
 * From a checked price to an order and a card payment page (plan 2.3, 2.4, 2.5, 2.8, 2.12,
 * 2.26). One commit serves "Take payment" and a client's press on a payment link.
 *
 * Every gate runs before an order row or a payment page exists. The order:
 *
 *  1. The switch, the right to sell (`desk.commit`, always a person), the limits row, the
 *     pilot list, and access to the file.
 *  2. A payment that is already open: the same press again gets the same order and page.
 *  3. The quote: this file's, this person's (or the one a manager approved), still active
 *     with time left to pay. AED only at the desk.
 *  4. `deskGates`: the one place with sale limits. Approval and payment links use it too.
 *  5. In one transaction, under the desk-file lock, everything that can go stale is tested
 *     again: open payment, open link, draft, ticket delivery, approval, daily limit.
 *
 * The same transaction writes the order, the used quote, the used approval, the payment, the
 * saga, one authorisation per item, the review row and the audit row. The total always comes
 * from the stored quote lines, never from a caller. Only after the commit is the payment
 * page asked for, and it is handed out only if nobody cancelled in the meantime.
 *
 * Locks, in this order everywhere: desk file, staff user, payment saga, payment,
 * authorisations, supplier bookings. The approval and the link are read under the file lock.
 *
 * No step here asks for an authenticator code. The supplier cost is in no result, refusal
 * or audit row.
 */

const FILE = (fileId: string) => ({ type: "desk_file", id: fileId });
const CARD = "card";
const PAYMENT_CANCELLED_ACTION = "desk.payment_cancelled";
/** Sagas that hold the client's money, or may, without having captured it. */
const HOLDING_SAGA_STATES = ["authorized", "reserve_pending", "reserved", "capture_unknown"];
/** Sagas that are giving money back, or stopped. */
const CLOSING_SAGA_STATES = ["failed", "released", "refunded", "attention", "release_pending", "refund_pending"];
const RISKY_WINDOW_MS = 15 * 60_000;
/** Orders whose booking is made: the sale is finished, not in progress. */
const SOLD_ORDER_STATUSES = ["confirmed", "partially_confirmed", "completed"];
/** One supplier write, for the queue estimate: the website checkout's own figure. */
const MUTATION_P95_MS = 30_000;

/** Why a file whose client has paid takes no other sale or change: it is sold, or the booking is still being made. */
export function paidOrderRefusal(orderStatus: string): "already_sold" | "cancel_too_late" {
  return SOLD_ORDER_STATUSES.includes(orderStatus) ? "already_sold" : "cancel_too_late";
}

/* ------------------------------------------------------------------- draft */

/** The draft as a hash. Key order, zero units, empty ages and the hotel's display name do not count. */
export function draftHashOf(draft: DeskDraft): string {
  const lines = draft.lines.map((l) => ({
    productId: l.productId,
    variantId: l.variantId,
    mappingId: l.mappingId,
    serviceDate: l.serviceDate ?? null,
    slotRef: l.slotRef ?? null,
    units: Object.fromEntries(Object.entries(l.units ?? {}).filter(([, n]) => n > 0)),
    ages: Object.fromEntries(Object.entries(l.ages ?? {}).filter(([, a]) => a.length > 0).map(([unit, a]) => [unit, [...a].sort((x, y) => x - y)])),
    pickup: l.pickup?.hotelRef ?? null,
  }));
  return sha256Hex(canonicalJson({ lines }));
}

/* ------------------------------------------------------------------- quote */

const digits = z.string().regex(/^\d+$/);
/** The quote line as `storedLineJson` writes it: the fields a sale reads. */
const storedLineSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().min(1),
  mappingId: z.string().uuid(),
  approvedOfferHash: z.string().min(1),
  supplierEnvironment: z.enum(["test", "production"]).nullable(),
  supplierAccountId: z.string().nullable().optional(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slotRef: z.string().nullable(),
  units: z.record(z.string(), z.number().int().min(0)),
  unitDefinitions: z.array(z.object({ unitId: z.string(), supplierUnit: z.string(), price: z.object({ inr: z.number(), aed: z.number() }) }).passthrough()),
  chargedMinor: digits,
  discountAllocMinor: digits,
  taxAllocMinor: digits,
  supplierNetAedMinor: digits,
  supplierNetUsdMinor: digits.nullable().optional(),
  margin: z
    .object({
      policyVersion: z.number().int(),
      floorBps: z.number().int().min(0).max(9_999),
      grossMarginBps: z.number().int(),
      costLines: z.array(z.object({ name: z.string(), minor: digits })),
      fx: z.object({ version: z.number().int(), inrPerAed: z.string() }).passthrough().nullable().optional(),
    })
    .passthrough(),
  freeCancellationUntilUtc: z.string().nullable(),
  nonRefundableAfterConfirm: z.boolean(),
  // Doc 32. Absent on lines without partial refund steps and on older quotes.
  refundSteps: storedRefundStepsSchema,
  pickup: z.object({ hotelRef: z.string(), hotelName: z.string().nullable().optional() }).nullable().optional(),
});
export type DeskQuoteLine = z.infer<typeof storedLineSchema>;

const requestSchema = z.object({ deskFileId: z.string().uuid(), draftHash: z.string().min(1) });

export interface DeskQuoteFacts {
  id: string;
  fileId: string;
  draftHash: string;
  staffUserId: string;
  currency: Currency;
  /** active | used | expired | superseded */
  status: string;
  expiresAt: Date;
  lines: DeskQuoteLine[];
  /** Added up from the lines; equal to the stored total. */
  totalMinor: bigint;
  /** The value limits and the approval rule use. Equal to `totalMinor` for AED. */
  totalAedMinor: bigint;
  /** The rate behind `totalAedMinor`, as recorded with the price; null for AED. */
  fx: { inrPerAed: string; version: number | null } | null;
  /** Supplier cost. Never leaves the server for anyone without `desk.costs.view`. */
  netAedMinor: bigint;
}

const payableOf = (l: DeskQuoteLine) => BigInt(l.chargedMinor) - BigInt(l.discountAllocMinor) + BigInt(l.taxAllocMinor);

/** A staff quote with its amounts worked out from its lines. Null when it is unknown, not a Desk quote, or does not add up. */
export async function readDeskQuote(db: DeskDb, quoteId: string): Promise<DeskQuoteFacts | null> {
  const q = await db.quote.findUnique({ where: { id: quoteId } });
  if (!q || q.ownerKind !== "staff" || !q.staffUserId) return null;
  const request = requestSchema.safeParse(q.request);
  const lines = z.array(storedLineSchema).min(1).safeParse(q.lines);
  if (!request.success || !lines.success) return null;

  const payable = lines.data.map(payableOf);
  const totalMinor = payable.reduce((s, n) => s + n, 0n);
  if (totalMinor !== q.totalMinor || payable.some((n) => n <= 0n)) return null;
  const authoredAedMinor = lines.data.reduce((s, l) => s + chargedMinorFor(l.unitDefinitions as unknown as UnitDefinition[], l.units, "AED"), 0n);
  const fx = q.currency === "AED" ? null : (lines.data[0]?.margin.fx ?? null);
  const value = aedValueOf({ currency: q.currency, totalMinor, authoredAedMinor, inrPerAed: fx?.inrPerAed ?? null });
  if (!value.ok) return null;
  return {
    id: q.id,
    fileId: request.data.deskFileId,
    draftHash: request.data.draftHash,
    staffUserId: q.staffUserId,
    currency: q.currency,
    status: q.status,
    expiresAt: q.expiresAt,
    lines: lines.data,
    totalMinor,
    totalAedMinor: value.aedMinor,
    fx: fx ? { inrPerAed: fx.inrPerAed, version: fx.version } : null,
    netAedMinor: lines.data.reduce((s, l) => s + BigInt(l.supplierNetAedMinor), 0n),
  };
}

/* ------------------------------------------------------------------- terms */

export interface DeskLineTerms {
  serviceDate: string;
  /** "HH:mm" in Dubai, or null without a start time. */
  start: string | null;
  party: Record<string, number>;
  termsHash: string;
  freeCancellationUntil: string | null;
  nonRefundableAfterConfirm: boolean;
  /** Doc 32: the partial refund steps; absent when there are none, and in terms stored before they existed. */
  refundSteps?: RefundSteps;
  /** The supplier's hotel id. Never a name: approvals and links outlive an erasure. */
  pickupHotelRef: string | null;
}
/**
 * What the client was told, and what a manager approves: the approval baseline, and the
 * `snapshot` of an approval and of a link. JSON-safe. No cost and no names.
 */
export interface DeskTerms {
  currency: Currency;
  totalMinor: number;
  lines: DeskLineTerms[];
}

export function deskTermsOf(quote: Pick<DeskQuoteFacts, "currency" | "totalMinor" | "lines">): DeskTerms {
  return {
    currency: quote.currency,
    totalMinor: Number(quote.totalMinor),
    lines: quote.lines.map((l) => ({
      serviceDate: l.serviceDate,
      // The supplier's slot id may change while the time stays; the client was told the time.
      start: l.slotRef === null ? null : (/(?:^|@)(\d{2}:\d{2})$/.exec(l.slotRef)?.[1] ?? l.slotRef),
      party: Object.fromEntries(Object.entries(l.units).filter(([, n]) => n > 0)),
      termsHash: l.approvedOfferHash,
      freeCancellationUntil: l.freeCancellationUntilUtc,
      nonRefundableAfterConfirm: l.nonRefundableAfterConfirm,
      ...(l.refundSteps ? { refundSteps: l.refundSteps } : {}),
      pickupHotelRef: l.pickup?.hotelRef ?? null,
    })),
  };
}

type Side = Partial<DeskLineTerms> | undefined;
const money = (t: Partial<DeskTerms> | null) => (typeof t?.totalMinor === "number" && t.currency ? plainMoney(t.totalMinor, t.currency) : "Not known");
const guests = (l: Side) => Object.values(l?.party ?? {}).reduce((s, n) => s + n, 0);

/** The steps as the client was told them: percent and deadline. "" for none, so terms stored before doc 32 compare as before. */
const stepsKey = (r: RefundSteps | null | undefined) => (r?.steps ?? []).map((s) => `${s.percent}@${Date.parse(s.untilUtc)}`).join("|");

/** The one statement for a booking with several lines: their steps when all lines have the same, else none. Never a step one line does not have. */
export function commonRefundSteps(lines: readonly (RefundSteps | null | undefined)[]): RefundSteps | null {
  const first = lines[0] ?? null;
  return lines.every((l) => stepsKey(l) === stepsKey(first)) ? first : null;
}

/** What comes back and until when, the full refund first. None when the line cannot be cancelled. */
function refundTiers(l: Side): { percent: number; until: number }[] {
  if (!l || l.nonRefundableAfterConfirm) return [];
  const free = l.freeCancellationUntil ? [{ percent: 100, until: Date.parse(l.freeCancellationUntil) }] : [];
  return [...free, ...(l.refundSteps?.steps ?? []).map((s) => ({ percent: s.percent, until: Date.parse(s.untilUtc) }))];
}

/**
 * Whether `b` gives back at least as much as `a` at every moment. Better terms are not a
 * change (doc 32): they are the ones the order stores. A tier that ended is not covered.
 */
const refundsNoWorse = (a: Side, b: Side) => refundTiers(a).every((told) => refundTiers(b).some((now) => now.percent >= told.percent && now.until >= told.until));

/** "Free until X, then up to 75% back until Y, then up to 50% back until Z", as far as the line offers each: the words of the payment page. */
function refundWords(l: Side): string {
  const free = l?.freeCancellationUntil ? `Free until ${dubaiDayTime(l.freeCancellationUntil)}` : "";
  const steps = refundStepsPhrase(l?.refundSteps?.steps ?? [], dubaiDayTime);
  const words = [free, steps].filter(Boolean).join(", then ") || "No refund after booking";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The compared fields of one line: whether `b` still holds what `a` says, and the words for each side. */
const LINE_FIELDS: { field: Exclude<DeskChangedField["field"], "total">; same(a: Side, b: Side): boolean; show(l: Side, other: Side): string }[] = [
  {
    // A quote exists only when its party fits, so the number of free seats is never a change. Sold out is a refusal, not a quote.
    field: "seats",
    same: (a, b) => canonicalJson(a?.party ?? {}) === canonicalJson(b?.party ?? {}),
    show: (l) => `${guests(l)} ${guests(l) === 1 ? "guest" : "guests"}`,
  },
  {
    field: "slot",
    same: (a, b) => a?.serviceDate === b?.serviceDate && (a?.start ?? null) === (b?.start ?? null),
    show: (l) => (l?.serviceDate ? `${serviceDay(l.serviceDate)}${l.start ? `, ${l.start}` : ""}` : "Not known"),
  },
  { field: "terms", same: (a, b) => a?.termsHash === b?.termsHash, show: () => "" },
  {
    field: "cancellation",
    // The one field with a direction: `a` is what the client was told or a manager approved, `b` the new check.
    same: refundsNoWorse,
    show: refundWords,
  },
  {
    field: "pickup",
    same: (a, b) => (a?.pickupHotelRef ?? null) === (b?.pickupHotelRef ?? null),
    show: (l, other) => (!l?.pickupHotelRef ? "No pickup" : other?.pickupHotelRef ? "" : "Hotel pickup"),
  },
];

/**
 * What changed from `a` to `b`, in words for staff; empty when nothing did. `a` is the older
 * side: better refund terms in `b` are not a change, worse ones are. The one comparison of
 * the Desk. `a` may be a stored snapshot that holds more, such as a link's summary (ignored),
 * or less: missing lines or a missing total count as changed.
 */
export function diffDeskTerms(a: DeskTerms, b: DeskTerms): DeskChangedField[] {
  const before = (a ?? null) as Partial<DeskTerms> | null;
  const after = (b ?? null) as Partial<DeskTerms> | null;
  const changes: DeskChangedField[] = [];
  if (before?.currency !== after?.currency || before?.totalMinor !== after?.totalMinor || before?.totalMinor === undefined) {
    changes.push({ field: "total", from: money(before), to: money(after) });
  }
  const old = Array.isArray(before?.lines) ? before.lines : [];
  const now = Array.isArray(after?.lines) ? after.lines : [];
  for (const { field, same, show } of LINE_FIELDS) {
    for (let i = 0; i < Math.max(old.length, now.length); i++) {
      if (old[i] && now[i] && same(old[i], now[i])) continue;
      changes.push({ field, from: show(old[i], now[i]) || "As before", to: show(now[i], old[i]) || "Changed" });
      break;
    }
  }
  return changes;
}

export function sameDeskTerms(a: DeskTerms, b: DeskTerms): boolean {
  return diffDeskTerms(a, b).length === 0;
}

/* ------------------------------------------------------------------ limits */

/** The owner's rule: from the limit up a manager approves first. Exactly the limit needs one. */
export function needsApproval(totalAedMinor: number | bigint, limits: Pick<DeskLimits, "approvalFromTotalAedMinor">): boolean {
  return BigInt(totalAedMinor) >= BigInt(limits.approvalFromTotalAedMinor);
}

/** A payment that was ever tied to money: the order it belongs to is not a fresh attempt any more. */
const BOUND_PAYMENT = { OR: [{ gatewayPaymentId: { not: null } }, { authorizedAt: { not: null } }, { capturedAt: { not: null } }] } satisfies Prisma.PaymentWhereInput;

/**
 * The supplier cost, in fils, that counts against one person today (Dubai): what they
 * authorised today, unless it was revoked or the payment failed, and the cost held by their
 * live links of any day. A link whose order already counts is not counted twice.
 */
export async function dailyCommittedNet(db: DeskDb, staffId: string, now: Date, opts: { exceptPayLinkId?: string | null } = {}): Promise<bigint> {
  const from = dubaiDayStartUtc(dubaiToday(now));
  const counted = {
    authorisedAt: { gte: from, lt: new Date(from.getTime() + 86_400_000) },
    revokedAt: null,
    order: { status: { not: "payment_failed" } },
  } satisfies Prisma.StaffBookingAuthorisationWhereInput;
  const sold = await db.staffBookingAuthorisation.aggregate({ where: { authorisedBy: staffId, ...counted }, _sum: { expectedNetAedMinor: true } });
  const held = await db.deskPayLink.aggregate({
    where: {
      issuedBy: staffId,
      closedAt: null,
      expiresAt: { gt: now },
      ...(opts.exceptPayLinkId ? { id: { not: opts.exceptPayLinkId } } : {}),
      authorisations: { none: { OR: [counted, { order: { payments: { some: BOUND_PAYMENT } } }] } },
    },
    _sum: { reservedNetAedMinor: true },
  });
  return (sold._sum.expectedNetAedMinor ?? 0n) + (held._sum.reservedNetAedMinor ?? 0n);
}

/**
 * Puts everything that counts against one person's day in a line. Take it after `lockDeskFile`, never before.
 * NO KEY: a row that names the person (an approval) holds a share of their key, and two such sales must not deadlock.
 */
export async function lockStaffUser(tx: Tx, staffId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "admin_users" WHERE "id" = ${staffId}::uuid FOR NO KEY UPDATE`;
}

/** The binding daily limit: inside the transaction that sells, after `lockStaffUser`. */
export async function assertDailyLimit(tx: DeskDb, input: { staffId: string; netAedMinor: bigint; limits: DeskLimits; now: Date; exceptPayLinkId?: string | null }): Promise<void> {
  const committed = await dailyCommittedNet(tx, input.staffId, input.now, { exceptPayLinkId: input.exceptPayLinkId });
  if (committed + input.netAedMinor > BigInt(input.limits.maxNetPerStaffPerDayMinor)) throw deskRefusal("over_daily_limit");
}

/* ------------------------------------------------------------------- links */

/**
 * The file's live link, or null. A row that can take no money any more (past its time, or a
 * payment was tied to one of its orders) is closed on the way, so it never blocks the
 * booking. Call under `lockDeskFile`.
 */
export async function freeEndedLink(tx: Tx, fileId: string, now: Date): Promise<{ id: string } | null> {
  const link = await tx.deskPayLink.findFirst({ where: { inquiryId: fileId, closedAt: null }, select: { id: true, expiresAt: true } });
  if (!link) return null;
  const spent = await linkSpent(tx, link.id);
  if (!spent && link.expiresAt.getTime() > now.getTime()) return { id: link.id };
  const closeReason = spent ? "spent" : "expired";
  const closed = await tx.deskPayLink.updateMany({ where: { id: link.id, closedAt: null }, data: { closedAt: now, closeReason, tokenCiphertext: null } });
  if (closed.count) await audit(SYSTEM_ACTOR, "desk.link_ended", FILE(fileId), { after: { linkId: link.id, reason: closeReason } }, tx);
  return null;
}

async function linkSpent(db: DeskDb, linkId: string): Promise<boolean> {
  return (await db.payment.count({ where: { ...BOUND_PAYMENT, order: { staffAuthorisations: { some: { payLinkId: linkId } } } } })) > 0;
}

/* ---------------------------------------------------------------- approval */

export interface SaleApproval {
  kind: "direct" | "approved" | "self_approved";
  approvalId: string | null;
  /** The order or the link being made marks it used. False for a sale on a link: the link used it when it was made. */
  use: boolean;
}

/** Whether this person is active and still holds the permission: for a right that is used later, in their name. */
export async function staffStillMay(tx: Tx, staffId: string, permission: string): Promise<boolean> {
  const staff = await adminRepo.findById(staffId, tx);
  return staff !== null && staff.status === "active" && staff.permissions.some((p) => p === permission);
}

/** Whether this live approval covers this quote: the same draft, currency, amounts and terms. */
const covers = (a: DeskSaleApproval, quote: DeskQuoteFacts) =>
  a.draftHash === quote.draftHash &&
  a.currency === quote.currency &&
  a.totalMinor === quote.totalMinor &&
  a.totalAedMinor === quote.totalAedMinor &&
  (a.quoteId === quote.id || sameDeskTerms(a.snapshot as unknown as DeskTerms, deskTermsOf(quote)));

/**
 * The one approval rule (plan 2.8), for a payment at the desk and for a new payment link.
 * Call it under `lockDeskFile`; the caller marks the approval used. Writes the approval row
 * only for a manager's own sale.
 */
export async function saleApprovalFor(tx: Tx, input: Pick<DeskCommitInput, "actor" | "approveOwn">, file: DeskFile, quote: DeskQuoteFacts, limits: DeskLimits, now: Date): Promise<SaleApproval> {
  if (!needsApproval(quote.totalAedMinor, limits)) return { kind: "direct", approvalId: null, use: false };

  const fileId = file.inquiryId;
  await tx.$queryRaw`SELECT "id" FROM "desk_sale_approvals" WHERE "inquiry_id" = ${fileId}::uuid ORDER BY "id" FOR UPDATE`;
  const { requestOpen, live, latest } = await deskApprovalState(tx, file, now);
  if (live && covers(live, quote)) {
    // A manager who was switched off, or lost the role, approves nothing any more.
    if (!(await staffStillMay(tx, live.approvedBy, "desk.approve"))) throw deskRefusal("approval_ended");
    // A manager who approved a colleague's request and then sells on it is their own approver, for the review list.
    return { kind: live.selfApproved || live.approvedBy === input.actor.id ? "self_approved" : "approved", approvalId: live.id, use: true };
  }
  if (!input.approveOwn) {
    if (requestOpen) throw deskRefusal("needs_approval");
    if (live) throw deskRefusal("approval_changed");
    // One that an earlier link used did its work; it did not run out. The next sale asks for its own.
    throw deskRefusal(latest && !latest.usedPayLinkId ? "approval_ended" : "needs_approval");
  }

  requirePermission(input.actor, "desk.approve");
  if (requestOpen) throw deskRefusal("approval_request_open");
  const terms = deskTermsOf(quote);
  if (file.approvalBaseline && file.changeReviewedQuoteId !== quote.id && !sameDeskTerms(file.approvalBaseline as unknown as DeskTerms, terms)) throw deskRefusal("change_not_reviewed");
  const approvalId = uuidv7();
  await tx.deskSaleApproval.create({
    data: {
      id: approvalId,
      inquiryId: fileId,
      quoteId: quote.id,
      draftHash: quote.draftHash,
      currency: quote.currency,
      totalMinor: quote.totalMinor,
      totalAedMinor: quote.totalAedMinor,
      snapshot: terms as unknown as Prisma.InputJsonValue,
      approvedBy: input.actor.id,
      approvedAt: now,
      sessionId: input.actor.sessionId,
      expiresAt: new Date(now.getTime() + DESK_APPROVAL_TTL_MS),
      selfApproved: true,
      changeReviewedAt: file.changeReviewedAt,
    },
  });
  await audit(input.actor, "desk.sale_self_approved", FILE(fileId), { after: { approvalId, quoteId: quote.id, currency: quote.currency, totalMinor: Number(quote.totalMinor) } }, tx);
  return { kind: "self_approved", approvalId, use: true };
}

/**
 * A lead that became an order on the old form is sold already, so the Desk sells nothing on it. The
 * conversion refuses open Desk money in the same way. A lead won by its own Desk order may buy again.
 */
export async function refuseConvertedLead(db: DeskDb, fileId: string): Promise<void> {
  const { convertedOrderId } = await db.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { convertedOrderId: true } });
  if (!convertedOrderId) return;
  const order = await db.order.findUnique({ where: { id: convertedOrderId }, select: { reference: true, rail: true, paymentCollection: true } });
  if (order && !(order.rail === "assisted" && order.paymentCollection === "gateway")) throw Errors.conflict(`This lead is already order ${order.reference}. Start a new booking.`);
}

/**
 * The approval behind a sale on a link. The link used it up when it was made, but sells on it
 * only while the person who gave it may still approve.
 */
export async function linkApprovalFor(tx: Tx, link: Pick<DeskPayLink, "approvalId" | "issuedBy">): Promise<SaleApproval> {
  if (!link.approvalId) return { kind: "direct", approvalId: null, use: false };
  const a = await tx.deskSaleApproval.findUniqueOrThrow({ where: { id: link.approvalId }, select: { selfApproved: true, approvedBy: true } });
  if (!(await staffStillMay(tx, a.approvedBy, "desk.approve"))) throw deskRefusal("approval_ended");
  return { kind: a.selfApproved || a.approvedBy === link.issuedBy ? "self_approved" : "approved", approvalId: link.approvalId, use: false };
}

/* ------------------------------------------------------------ dependencies */

/** The supplier account behind a quote line, with its control row and the wallet as last read. */
export interface DeskLineSupplier {
  supplierId: string;
  code: string;
  environment: "test" | "production";
  accountId: string;
  paused: boolean;
  maxBookingNetMinor: number;
  minFundsAfterMinor: number;
  /** AED fils at the last reconcile; null when it is not known. */
  fundsMinor: bigint | null;
}

export interface DeskCommitDeps {
  enabled(): boolean;
  linksEnabled(): boolean;
  /** Fresh from the database on every call; null refuses every sale. */
  limits(db: DeskDb): Promise<DeskLimits | null>;
  /** The full registry, never the website's view of it. */
  gateways: GatewayRegistry;
  /** Whether the option can still be booked, on the same supplier offer and terms as the quote. */
  bookable(line: DeskQuoteLine): Promise<boolean>;
  supplier(line: DeskQuoteLine): Promise<DeskLineSupplier | null>;
  /** Whether `bookings` more reservations fit the account's queue before its deadlines. */
  queueFits(supplier: DeskLineSupplier, now: Date, bookings: number): Promise<boolean>;
  exposureLimits(): Promise<Pick<ExposureLimits, "outlyFundedWindowDays" | "outlyFundedCapMinor">>;
  margin: Pick<MarginService, "currentPolicy" | "evaluate">;
  /** Where the provider sends the client afterwards. Never carries a token. */
  returnUrl(from: "desk" | "link"): string;
  /** Moves the payment saga on now instead of at the next job run. */
  advance(sagaId: string): Promise<unknown>;
  now(): Date;
}

export interface DeskGatesInput {
  /** `commit`: a payment, at the desk or from a link. `approve`: a manager's yes. `issue`: a new payment link. */
  purpose: "commit" | "approve" | "issue";
  quote: DeskQuoteFacts;
  limits: DeskLimits;
  /** Whose day and place on the pilot list count: the seller, or the person who asked for the approval. */
  chargedStaffId: string;
  now: Date;
  /** The link this sale comes from: its own held cost does not count against it. */
  exceptPayLinkId?: string | null;
}

/* ----------------------------------------------------------------- service */

export function createDeskCommit(deps: DeskCommitDeps) {
  /** The gateway for the quote's currency, when it can hold a card payment before it takes the money. */
  function cardGateway(currency: Currency): { rail: PaymentRail; gateway: PaymentGateway } {
    const rail = railForCurrency(currency);
    if (!rail) throw deskRefusal("currency_off");
    let gateway: PaymentGateway;
    try {
      gateway = deps.gateways.forRail(rail);
    } catch (e) {
      if (isAppError(e) && e.code === "NOT_CONFIGURED") throw deskRefusal("payment_page_unavailable");
      throw e;
    }
    try {
      // Without a hold a refused reservation would mean a refund, not a release.
      if (sagaFor(gateway.capabilities(CARD)) !== "authorize_reserve_capture_confirm") throw deskRefusal("currency_off");
    } catch (e) {
      if (e instanceof UnsupportedMethodError || e instanceof StripeUnsupportedMethodError) throw deskRefusal("currency_off");
      throw e;
    }
    return { rail, gateway };
  }

  /** Desk payments in flight, apart from the website's (plan 2.4). The cap on money OUTLYY gives back is shared. */
  async function exposureFits(currency: Currency, limits: DeskLimits, now: Date): Promise<boolean> {
    const holds = await prisma.paymentSaga.count({ where: { state: { in: HOLDING_SAGA_STATES }, order: { rail: "assisted" } } });
    if (holds >= limits.maxDeskUncapturedHolds) return false;
    const risky = await prisma.payment.count({
      where: {
        source: "gateway_verified",
        order: { rail: "assisted" },
        createdAt: { gte: new Date(now.getTime() - RISKY_WINDOW_MS) },
        OR: [{ status: "failed" }, { threeDs: "failed" }, { risk: { in: ["elevated", "highest"] } }],
      },
    });
    if (risky >= limits.maxDeskRiskyPaymentsPer15Min) return false;
    const shared = await deps.exposureLimits();
    const funded = await prisma.customerRemedy.aggregate({
      where: { outlyFunded: true, currency, status: { notIn: ["cancelled", "failed"] }, createdAt: { gte: new Date(now.getTime() - shared.outlyFundedWindowDays * 86_400_000) } },
      _sum: { amountMinor: true },
    });
    return (funded._sum.amountMinor ?? 0n) <= BigInt(shared.outlyFundedCapMinor[currency]);
  }

  async function floorHolds(quote: DeskQuoteFacts): Promise<void> {
    let policy: MarginPolicy;
    try {
      policy = await deps.margin.currentPolicy();
    } catch (e) {
      if (isAppError(e) && e.code === "NOT_CONFIGURED") throw deskRefusal("limits_missing");
      throw e;
    }
    for (const l of quote.lines) {
      const m = await deps.margin.evaluate({
        chargedMinor: BigInt(l.chargedMinor) - BigInt(l.discountAllocMinor),
        currency: quote.currency,
        supplierNetAedMinor: BigInt(l.supplierNetAedMinor),
        policy,
      });
      if (!m.ok) throw deskRefusal(m.reason === "fx_input_missing" ? "fx_missing" : m.reason === "cost_inputs_missing" ? "limits_missing" : "below_floor");
    }
  }

  /**
   * Every sale gate that does not depend on who is looking at the screen. Throws the refusal;
   * writes nothing. The daily limit here is an early answer: the binding one is
   * `assertDailyLimit` in the caller's own transaction.
   */
  async function gates(input: DeskGatesInput): Promise<void> {
    const { purpose, quote, limits, chargedStaffId, now, exceptPayLinkId = null } = input;
    if (!deps.enabled()) throw deskRefusal("desk_off");
    const byLink = purpose === "issue" || exceptPayLinkId !== null;
    if (byLink && !deps.linksEnabled()) throw deskRefusal("links_off");
    if (!limits.pilotStaffIds.includes(chargedStaffId)) throw deskRefusal("not_pilot_user");
    if ((byLink || quote.currency !== "AED") && !limits.linkCurrencies.includes(quote.currency)) throw deskRefusal("currency_off");
    if (purpose !== "approve") cardGateway(quote.currency);

    for (const line of quote.lines) if (!(await deps.bookable(line))) throw deskRefusal("not_bookable");

    const accounts = new Map<string, { supplier: DeskLineSupplier; netMinor: bigint }>();
    for (const line of quote.lines) {
      const supplier = await deps.supplier(line);
      if (!supplier || supplier.paused) throw deskRefusal("supplier_paused");
      const net = BigInt(line.supplierNetAedMinor);
      // The engine refuses above this cap too, but only after the client's card was held.
      if (net > BigInt(supplier.maxBookingNetMinor)) throw deskRefusal("over_cost_limit");
      const key = `${supplier.code}|${supplier.environment}|${supplier.accountId}`;
      accounts.set(key, { supplier, netMinor: (accounts.get(key)?.netMinor ?? 0n) + net });
    }
    // A link sent today may be paid tomorrow, so what is in flight right now says nothing about it.
    if (purpose !== "issue") {
      for (const { supplier } of accounts.values()) if (!(await deps.queueFits(supplier, now, quote.lines.length))) throw deskRefusal("queue_busy");
      if (!(await exposureFits(quote.currency, limits, now))) throw deskRefusal("queue_busy");
    }

    if (quote.lines.length > limits.maxItemsPerOrder || quote.totalAedMinor > BigInt(limits.maxOrderSellAedMinor)) throw deskRefusal("over_desk_limit");
    if (quote.netAedMinor > BigInt(limits.maxNetPerBookingMinor)) throw deskRefusal("over_cost_limit");
    await assertDailyLimit(prisma, { staffId: chargedStaffId, netAedMinor: quote.netAedMinor, limits, now, exceptPayLinkId });

    await floorHolds(quote);
    for (const { supplier, netMinor } of accounts.values()) {
      const keep = BigInt(Math.max(limits.minWalletAfterMinor, supplier.minFundsAfterMinor));
      if (supplier.fundsMinor === null || supplier.fundsMinor - netMinor < keep) throw deskRefusal("wallet_low");
    }

    const lead = await prisma.inquiry.findUnique({ where: { id: quote.fileId }, select: { leadName: true } });
    // Intake refuses such a name too, but only after the client's card was held.
    if (!lead || supplierGuestName(lead.leadName) === null) throw deskRefusal("draft_incomplete");
  }

  /* ---------------------------------------------------------- open payment */

  /** Why an order that exists cannot be paid on a page now. `session_created` without a cancel is simply open. */
  function standing(orderStatus: string, sagaState: string | null, cancelled: boolean): DeskRefusalCode {
    if (SOLD_ORDER_STATUSES.includes(orderStatus)) return "already_sold";
    if (cancelled || (sagaState !== null && CLOSING_SAGA_STATES.includes(sagaState))) return "payment_unsettled";
    return sagaState === null || sagaState === "session_created" ? "payment_open" : paidOrderRefusal(orderStatus);
  }

  /**
   * The file's unfinished or completed sale. Answers its order when this press is that same
   * sale again (the same quote, or the same link); refuses for any other. A sold file is
   * refused as well: its draft is locked, so another payment would sell the same booking twice.
   */
  async function sameSale(db: DeskDb, input: DeskCommitInput): Promise<string | null> {
    const { order } = await inquiryRepo.deskSale(input.fileId, db);
    if (!order) return null;
    const payment = await db.payment.findFirst({ where: { orderId: order.id, saga: { isNot: null } }, select: { quoteId: true, saga: { select: { state: true } } } });
    const linkId = await payLinkIdFor(db, order.id);
    // The page of a link's order goes to the client's press only, and the desk's page to the desk only.
    if (linkId === input.payLinkId && (linkId !== null || payment?.quoteId === input.quoteId)) return order.id;
    throw deskRefusal(standing(order.status, payment?.saga?.state ?? null, await cancelRequested(db, order.id)));
  }

  /* ----------------------------------------------------------------- access */

  /** The file, for someone who may sell on it. A link is its issuer's right to sell, also after a handover. */
  async function saleFile(db: DeskDb, input: DeskCommitInput): Promise<DeskFile> {
    let file: DeskFile | null = null;
    if (input.payLinkId === null) file = await loadDeskFile(db, input.actor, input.fileId, "act");
    else if (await db.deskPayLink.findFirst({ where: { id: input.payLinkId, inquiryId: input.fileId, issuedBy: input.actor.id }, select: { id: true } })) {
      file = await db.deskFile.findUnique({ where: { inquiryId: input.fileId } });
    }
    if (!file) throw deskRefusal("file_not_found");
    if (file.movedToManualAt) throw Errors.conflict("This booking is in the manual process. Take the payment there.");
    await refuseConvertedLead(db, input.fileId);
    return file;
  }

  /** The link behind a press, when it can still take a payment for exactly this quote. */
  async function payableLink(db: DeskDb, input: DeskCommitInput, quote: DeskQuoteFacts, now: Date): Promise<DeskPayLink | null> {
    if (input.payLinkId === null) return null;
    const link = await db.deskPayLink.findUnique({ where: { id: input.payLinkId } });
    if (!link || link.inquiryId !== input.fileId || link.closedAt || link.expiresAt.getTime() <= now.getTime() || (await linkSpent(db, link.id))) throw deskRefusal("quote_mismatch");
    if (link.draftHash !== quote.draftHash) throw deskRefusal("quote_mismatch");
    if (link.currency !== quote.currency || link.totalMinor !== quote.totalMinor) throw deskRefusal("price_changed");
    return link;
  }

  /** The AED value was fixed when the link was made, so a moving rate does not change what it needs. */
  const valuedBy = (quote: DeskQuoteFacts, link: DeskPayLink | null): DeskQuoteFacts =>
    link ? { ...quote, totalAedMinor: link.totalAedMinor, fx: link.fxInrPerAed ? { inrPerAed: link.fxInrPerAed, version: link.fxVersion } : null } : quote;

  /* ----------------------------------------------------------------- writes */

  /**
   * How the ticket will reach the client. `email` only for an address checked by a code. At
   * the desk an address that was typed and not checked needs an answer first; a client's
   * press on a link is never refused for it.
   */
  function deliveryFor(file: DeskFile, leadEmail: string | null, viaLink: boolean, now: Date): DeskDeliveryChoice {
    const checked = deskEmailChecked(file, leadEmail, now);
    if (!viaLink && leadEmail?.trim() && !checked && file.deliveryChoice === null) throw deskRefusal("email_not_checked");
    return checked && file.deliveryChoice !== "by_staff" ? "email" : "by_staff";
  }

  /** The order items, in line order, in the shape the saga and the engine read (as the website's checkout writes them). */
  async function orderItems(quote: DeskQuoteFacts): Promise<CreateOrderItemInput[]> {
    const items: CreateOrderItemInput[] = [];
    for (const [index, line] of quote.lines.entries()) {
      const product = await prisma.product.findUnique({ where: { id: line.productId }, select: { id: true, title: true, tier: true, slug: true, durationMinutes: true, content: true } });
      if (!product) throw deskRefusal("not_bookable");
      const content = (product.content ?? {}) as { variants?: Array<{ id: string; name: string }>; freeCancellationHours?: number };
      const charged = BigInt(line.chargedMinor);
      const inr = quote.currency === "INR";
      items.push({
        productId: product.id,
        variantCode: line.variantId,
        mappingId: line.mappingId,
        titleSnapshot: product.title,
        tierSnapshot: product.tier,
        slugSnapshot: product.slug,
        kindSnapshot: "activity",
        variantNameSnapshot: content.variants?.find((v) => v.id === line.variantId)?.name,
        cancellationPolicySnapshot: cancellationPolicySnapshotOf(line),
        confirmationSnapshot: "instant",
        fulfilmentModeSnapshot: "instant",
        freeCancellationHoursSnapshot: typeof content.freeCancellationHours === "number" ? content.freeCancellationHours : 0,
        durationMinutesSnapshot: product.durationMinutes ?? 0,
        serviceDate: line.serviceDate,
        timeslot: line.slotRef ?? undefined,
        pax: paxOf(line),
        addons: [],
        // One currency is charged; the other columns stay 0, never a converted figure.
        unitInr: inr ? charged : 0n,
        unitAed: inr ? 0n : charged,
        totalInr: inr ? charged : 0n,
        totalAed: inr ? 0n : charged,
        netCostAed: BigInt(line.supplierNetAedMinor),
        fulfilmentOrigin: "staff_desk",
        chargedCurrency: quote.currency,
        chargedAmountMinor: charged,
        discountAllocMinor: BigInt(line.discountAllocMinor),
        taxAllocMinor: BigInt(line.taxAllocMinor),
        quoteId: quote.id,
        marginSnapshot: line.margin,
        quoteLineIndex: index,
        pickupHotelId: line.pickup?.hotelRef ?? null,
        pickupHotelNameSnapshot: line.pickup?.hotelName ?? null,
      });
    }
    return items;
  }

  /** The transaction. Answers the order, new or the one another press made first. */
  async function write(input: DeskCommitInput, items: CreateOrderItemInput[], rail: PaymentRail, gateway: PaymentGateway): Promise<string> {
    const { actor, fileId, quoteId, payLinkId } = input;
    return prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const now = deps.now();
      const file = await saleFile(tx, input);
      const again = await sameSale(tx, input);
      if (again) return again;

      if (payLinkId) await tx.$queryRaw`SELECT "id" FROM "desk_pay_links" WHERE "id" = ${payLinkId}::uuid FOR UPDATE`;
      else if (await freeEndedLink(tx, fileId, now)) throw deskRefusal("link_open");

      const stored = await readDeskQuote(tx, quoteId);
      if (!stored || stored.draftHash !== draftHashOf(deskDraftOf(file))) throw deskRefusal("quote_mismatch");
      if (stored.status !== "active" || stored.expiresAt.getTime() - now.getTime() < MIN_PAYMENT_WINDOW_MS) throw deskRefusal("quote_expired");
      const link = await payableLink(tx, input, stored, now);
      const quote = valuedBy(stored, link);

      const lead = await tx.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { leadName: true, leadPhone: true, leadEmail: true } });
      const delivery = deliveryFor(file, lead.leadEmail, link !== null, now);
      const limits = await deps.limits(tx);
      if (!limits) throw deskRefusal("limits_missing");
      const approval = link ? await linkApprovalFor(tx, link) : await saleApprovalFor(tx, input, file, quote, limits, now);

      await lockStaffUser(tx, actor.id);
      await assertDailyLimit(tx, { staffId: actor.id, netAedMinor: quote.netAedMinor, limits, now, exceptPayLinkId: payLinkId });

      // `orders.lead_email` only for a checked address: tickets and every automatic email go there.
      const email = delivery === "email" ? lead.leadEmail!.trim().toLowerCase() : undefined;
      const order = await orderService
        .createOrder(
          { rail: "assisted", currency: quote.currency, paymentCollection: "gateway", sourceInquiryId: fileId, traveller: { fullName: lead.leadName.trim(), phoneE164: lead.leadPhone, email }, items },
          actor,
          tx,
          { staffDesk: { quoteId } },
        )
        .catch((e: unknown) => {
          // The quote ran out by the database clock, or differs from what we read.
          if (isAppError(e) && e.status === 409) throw deskRefusal(e.details?.reason === "quote_not_active" ? "quote_expired" : "quote_mismatch");
          throw e;
        });
      const used = await tx.quote.updateMany({ where: { id: quoteId, status: "active" }, data: { status: "used", usedByOrderId: order.id } });
      if (used.count !== 1) throw deskRefusal("quote_expired");
      if (approval.use && approval.approvalId) {
        const spent = await tx.deskSaleApproval.updateMany({ where: { id: approval.approvalId, usedOrderId: null, usedPayLinkId: null, withdrawnAt: null }, data: { usedOrderId: order.id } });
        if (spent.count !== 1) throw deskRefusal("approval_ended");
      }

      const account = gateway.account();
      const paymentId = uuidv7();
      await tx.payment.create({
        data: {
          id: paymentId,
          orderId: order.id,
          gateway: account.provider,
          source: "gateway_verified",
          rail,
          provider: account.provider,
          providerAccountId: account.accountId,
          environment: account.environment,
          idempotencyKey: `pay:${order.id}:1`,
          method: CARD,
          amountMinor: quote.totalMinor,
          currency: quote.currency,
          status: "created",
          quoteId,
        },
      });
      const rows = await tx.orderItem.findMany({ where: { orderId: order.id }, orderBy: { quoteLineIndex: "asc" }, select: { id: true, quoteLineIndex: true, chargedAmountMinor: true, discountAllocMinor: true, taxAllocMinor: true } });
      // The saga names the first item; every item of the order belongs to it.
      await tx.paymentSaga.create({ data: { id: uuidv7(), orderId: order.id, orderItemId: must(rows[0], "Desk order: no items were written").id, paymentId, rail, state: "session_created", deadlineAt: quote.expiresAt } });

      // From the link when there is one: a limit lowered since does not break a link already sent.
      const approvalFromMinor = link?.approvalFromMinor ?? BigInt(limits.approvalFromTotalAedMinor);
      const sessionId = link?.sessionId ?? actor.sessionId;
      const authorisationIds: string[] = [];
      const requestHash = sha256Hex(canonicalJson({ fileId, quoteId, draftHash: quote.draftHash, payLinkId, approvalId: approval.approvalId }));
      for (const row of rows) {
        const line = must(quote.lines[row.quoteLineIndex!], "Desk order: an item has no quote line");
        const environment = line.supplierEnvironment ?? "production";
        const accountId = line.supplierAccountId ?? bookingAccountId(environment, null);
        if (!accountId) throw deskRefusal("supplier_paused");
        const authorisationId = uuidv7();
        authorisationIds.push(authorisationId);
        await tx.staffBookingAuthorisation.create({
          data: {
            id: authorisationId,
            orderId: order.id,
            orderItemId: row.id,
            quoteId,
            quoteLineIndex: row.quoteLineIndex!,
            environment,
            accountId,
            mappingId: line.mappingId,
            approvedOfferHash: line.approvedOfferHash,
            expectedNetAedMinor: BigInt(line.supplierNetAedMinor),
            expectedNetUsdMinor: line.supplierNetUsdMinor ? BigInt(line.supplierNetUsdMinor) : null,
            sellCurrency: quote.currency,
            sellMinor: itemPayableMinor(row)!,
            listMinor: BigInt(line.chargedMinor),
            floorMinor: floorPriceOf(line, quote.currency),
            marginBps: line.margin.grossMarginBps,
            marginPolicyVersion: line.margin.policyVersion,
            basis: "gateway",
            paymentId,
            payLinkId,
            preparedBy: file.approvalRequestedBy ?? file.createdBy,
            authorisedBy: actor.id,
            authorisedAt: now,
            sessionId,
            orderTotalMinor: quote.totalMinor,
            orderTotalAedMinor: quote.totalAedMinor,
            fxInrPerAed: quote.fx?.inrPerAed ?? null,
            fxVersion: quote.fx?.version ?? null,
            approvalFromMinor,
            approvalId: approval.approvalId,
            deliveryChoice: delivery,
            // As long as the saga may still start the booking for a payment made in the last second.
            intakeExpiresAt: new Date(quote.expiresAt.getTime() + RESERVE_BUDGET_MS),
            requestHash,
          },
        });
      }
      await tx.deskSaleReview.create({ data: { orderId: order.id, kind: approval.kind } });
      if (delivery === "email") {
        await tx.orderContactVerification.create({
          data: { id: uuidv7(), quoteId, orderId: order.id, channel: "email", contactHash: file.contactHash!, method: "email_code", verifiedAt: file.contactVerifiedAt! },
        });
      }
      await audit(
        actor,
        "desk.payment_opened",
        FILE(fileId),
        {
          after: {
            orderId: order.id,
            reference: order.reference,
            quoteId,
            currency: quote.currency,
            totalMinor: Number(quote.totalMinor),
            totalAedMinor: Number(quote.totalAedMinor),
            kind: approval.kind,
            approvalId: approval.approvalId,
            deliveryChoice: delivery,
            itemIds: rows.map((r) => r.id),
            authorisationIds,
            sessionId,
            // The sale limits only: the other limits are about cost, and more people read this row than may see cost.
            limits: { version: limitsVersion(limits), maxTotalAedMinor: limits.maxOrderSellAedMinor, approvalFromAedMinor: Number(approvalFromMinor) },
            // The client pressed; the actor of this row is the person who issued the link.
            ...(link ? { linkId: link.id, pressedBy: "client", issuedBy: link.issuedBy } : {}),
          },
        },
        tx,
      );
      // Pilot: the owner hears of every sale. In this transaction, so no order exists without its alert queued.
      await queueDeskSaleAlertInTx(tx, { orderId: order.id, reference: order.reference, currency: quote.currency, totalMinor: quote.totalMinor, viaLink: link !== null, sellerId: actor.id, approvalId: approval.approvalId, at: now });
      return order.id;
    }, TX_OPTIONS);
  }

  /* ------------------------------------------------------------------- page */

  const pagePayment = (orderId: string) =>
    prisma.payment.findFirst({ where: { orderId, saga: { isNot: null } }, include: { order: { select: { id: true, reference: true, status: true } }, saga: true, quote: { select: { id: true, expiresAt: true } } } });

  /**
   * The provider's page of an order that is already written, asked for with the payment's own
   * key, so a second press never opens a second page. Handed out only while the client can
   * still pay on it: after the provider answers, the saga is read again, and a page that was
   * cancelled in between is closed at the provider and not shown.
   */
  async function openPage(orderId: string, viaLink: boolean): Promise<DeskCommitResult> {
    const p = await pagePayment(orderId);
    if (!p?.saga || !p.quote || !p.idempotencyKey || !p.rail) throw deskRefusal("payment_page_unavailable");
    const { saga, quote } = p;
    const result = (url: string, sessionEnds: number): DeskCommitResult => ({
      orderId,
      reference: p.order.reference,
      url,
      expiresAt: new Date(Math.min(quote.expiresAt.getTime(), sessionEnds)).toISOString(),
    });

    const cancelled = await cancelRequested(prisma, orderId);
    if (saga.state !== "session_created" || cancelled) throw deskRefusal(standing(p.order.status, saga.state, cancelled));
    if (quote.expiresAt.getTime() - deps.now().getTime() < MIN_PAYMENT_WINDOW_MS) throw deskRefusal("quote_expired");
    if (p.paymentLinkUrl) return result(p.paymentLinkUrl, saga.deadlineAt?.getTime() ?? Infinity);

    const gateway = deps.gateways.forRail(p.rail as PaymentRail);
    let answer: Awaited<ReturnType<PaymentGateway["createSession"]>>;
    try {
      answer = await gateway.createSession({
        orderId,
        quoteId: quote.id,
        currency: p.currency,
        amountMinor: p.amountMinor,
        idempotencyKey: p.idempotencyKey,
        returnUrl: deps.returnUrl(viaLink ? "link" : "desk"),
        method: p.method ?? CARD,
        // Stripe wants a page of 30 minutes or more, and answers a repeated key only when every value is the same.
        // Counted from the quote's end, the time is long enough at any press and the same at every "Try again".
        // The saga still closes the page when the quote ends, so only a gateway that can close a page gets it.
        expiresAt: new Date(quote.expiresAt.getTime() + (gateway.expireSession ? CHECKOUT_REQUESTED_MIN_LIFETIME_MS : 0)).toISOString(),
      });
    } catch (error) {
      // The page may exist without us knowing. The order stays, and "Try again" asks with the same key.
      log.warn("desk.payment_page_unavailable", { orderId, error: error instanceof Error ? error.message : String(error) });
      throw deskRefusal("payment_page_unavailable");
    }

    if (!answer.ok) {
      const { code } = answer;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "payment_sagas" WHERE "id" = ${saga.id}::uuid FOR UPDATE`;
        // Another press may hold a page already: then this answer closes nothing.
        const open = await tx.payment.findUniqueOrThrow({ where: { id: p.id }, select: { paymentLinkUrl: true } });
        if (open.paymentLinkUrl) return;
        const moved = await tx.paymentSaga.updateMany({ where: { id: saga.id, version: saga.version, state: "session_created" }, data: { state: "failed", version: { increment: 1 } } });
        if (!moved.count) return;
        await tx.payment.update({ where: { id: p.id }, data: { status: "failed", failureCode: code.slice(0, 64) } });
        await orderService.applyPaymentOutcome(tx, orderId, "payment_failed", deps.now());
      }, TX_OPTIONS);
      log.warn("desk.payment_page_refused", { orderId, code });
      throw deskRefusal("payment_page_unavailable");
    }

    const { session } = answer;
    const parsedEnd = Date.parse(session.expiresAt);
    const sessionEnds = Number.isFinite(parsedEnd) ? parsedEnd : Infinity;
    await prisma.$transaction(async (tx) => {
      // The saga before the payment, as everywhere.
      if (sessionEnds < quote.expiresAt.getTime()) await tx.paymentSaga.updateMany({ where: { id: saga.id, state: "session_created" }, data: { deadlineAt: new Date(sessionEnds) } });
      await tx.payment.update({ where: { id: p.id }, data: { providerOrderId: session.providerOrderId, gatewayOrderId: session.providerOrderId, paymentLinkUrl: session.redirectUrl } });
    }, TX_OPTIONS);

    const after = await prisma.paymentSaga.findUniqueOrThrow({ where: { id: saga.id }, select: { state: true } });
    if (after.state !== "session_created" || (await cancelRequested(prisma, orderId))) {
      // Cancelled while the provider was answering. The saga had no page to close then, so it is closed here.
      await gateway.expireSession?.(session.providerOrderId, `expire:${p.id}`).catch((error: unknown) => log.warn("desk.page_expire_failed", { orderId, error: error instanceof Error ? error.message : String(error) }));
      await moveOn(saga.id, orderId);
      throw deskRefusal("payment_unsettled");
    }
    return result(session.redirectUrl, sessionEnds);
  }

  /** Closes a cancelled payment. The saga's own job repeats this every minute, so a failure here only costs time. */
  async function moveOn(sagaId: string, orderId: string, actor?: DeskActor): Promise<void> {
    try {
      await deps.advance(sagaId);
    } catch (error) {
      log.warn("desk.saga_advance_failed", { sagaId, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    // The payment is closed by now, so a missing history row must not tell staff that it is not.
    await prisma
      .$transaction((tx) => recordPaymentCancelled(tx, orderId, actor), TX_OPTIONS)
      .catch((error: unknown) => log.error("desk.cancel_audit_failed", { orderId, error: error instanceof Error ? error.message : String(error) }));
  }

  /* ----------------------------------------------------------------- commit */

  async function sell(input: DeskCommitInput, limits: DeskLimits): Promise<DeskCommitResult> {
    // Before the owner check: the same press again, from anyone who may open the file, gets the same page.
    let orderId = await sameSale(prisma, input);
    if (!orderId) {
      try {
        orderId = await newOrder(input, limits);
      } catch (e) {
        // A second press that ran beside the first finds the quote used, or the day full, by its own twin.
        const twin = await sameSale(prisma, input).catch(() => null);
        if (!twin) throw e;
        orderId = twin;
      }
    }
    return openPage(orderId, input.payLinkId !== null);
  }

  /** Every gate, then the transaction. Answers the order. */
  async function newOrder(input: DeskCommitInput, limits: DeskLimits): Promise<string> {
    const { actor, fileId, quoteId, payLinkId } = input;
    const viaLink = payLinkId !== null;
    const now = deps.now();
    const stored = await readDeskQuote(prisma, quoteId);
    if (!stored || stored.fileId !== fileId) throw deskRefusal("quote_mismatch");
    if (stored.staffUserId !== actor.id) {
      // A manager's refresh makes the quote theirs; the approval that names it lets the agent use it.
      const file = await prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: fileId } });
      const { live } = await deskApprovalState(prisma, file, now);
      if (viaLink || live?.quoteId !== quoteId) throw deskRefusal("quote_mismatch");
    }
    if (stored.status !== "active" || stored.expiresAt.getTime() - now.getTime() < MIN_PAYMENT_WINDOW_MS) throw deskRefusal("quote_expired");
    // Other currencies are for payment links only.
    if (!viaLink && stored.currency !== "AED") throw deskRefusal("currency_off");
    const quote = valuedBy(stored, await payableLink(prisma, input, stored, now));

    await gates({ purpose: "commit", quote, limits, chargedStaffId: actor.id, now, exceptPayLinkId: payLinkId });
    const { rail, gateway } = cardGateway(quote.currency);
    const items = await orderItems(quote);

    try {
      const orderId = await write(input, items, rail, gateway);
      log.info("desk.order_created", { orderId, rail, viaLink });
      return orderId;
    } catch (e) {
      // The index is the last line of defence: one open Desk payment per file, whatever the code above missed.
      if (isOpenPaymentConflict(e)) throw deskRefusal("payment_open");
      throw e;
    }
  }

  async function commit(input: DeskCommitInput): Promise<DeskCommitResult> {
    const { actor, fileId, quoteId, payLinkId } = input;
    if (!deps.enabled()) throw deskRefusal("desk_off");
    if (payLinkId !== null && !deps.linksEnabled()) throw deskRefusal("links_off");
    // The system actor holds every permission, so the permission alone would let nobody sell.
    if ((actor.type !== "admin" && actor.type !== "agent") || !actor.id || !actor.sessionId) throw Errors.unauthorized();
    requirePermission(actor, "desk.commit");
    if (!isFileId(quoteId) || (payLinkId !== null && !isFileId(payLinkId))) throw deskRefusal("quote_mismatch");
    if (!isFileId(fileId)) throw deskRefusal("file_not_found");
    await saleFile(prisma, input);

    try {
      const limits = await deps.limits(prisma);
      if (!limits) throw deskRefusal("limits_missing");
      if (!limits.pilotStaffIds.includes(actor.id)) throw deskRefusal("not_pilot_user");
      return await sell(input, limits);
    } catch (e) {
      const code = deskRefusalCode(e);
      // Outside the rolled-back transaction, so the refusal stays on the file's history.
      if (code) {
        await audit(actor, "desk.payment_refused", FILE(fileId), { after: { code, quoteId, ...(payLinkId ? { linkId: payLinkId, pressedBy: "client" } : {}) } }).catch((error: unknown) =>
          log.error("desk.refusal_audit_failed", { fileId, error: error instanceof Error ? error.message : String(error) }),
        );
      }
      throw e;
    }
  }

  /* ----------------------------------------------------------------- cancel */

  /**
   * Cancels the file's open payment (plan 2.5). First, and committed by itself, the
   * authorisations are taken back: from then on nothing can be booked on this payment. Then
   * the saga closes the page at the provider. `cancelled` is said only once the saga has the
   * provider's word that nothing was paid; until then it is `closing`.
   *
   * Works with the Desk switched off: the switch must never trap an open payment. Part of
   * "Cancel link" too, which closes the link first. `refuseOpenLink` is for "Cancel this
   * payment", which must not leave a link the client can still pay.
   */
  async function cancelOpenOrder(actor: DeskActor, fileId: string, refuseOpenLink: boolean): Promise<{ result: "cancelled" | "closing" }> {
    requirePermission(actor, "desk.use");
    const open = await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      await loadDeskFile(tx, actor, fileId, "act");
      if (refuseOpenLink && (await freeEndedLink(tx, fileId, deps.now()))) throw deskRefusal("link_open");
      const order = await tx.order.findFirst({
        where: { sourceInquiryId: fileId, rail: "assisted", paymentCollection: "gateway" },
        orderBy: { placedAt: "desc" },
        select: { id: true, status: true, paymentSaga: { select: { id: true } } },
      });
      // Nothing was opened, or the last page ended with nothing paid.
      if (!order || order.status === "payment_failed") return null;
      if (order.status !== "pending_payment" || !order.paymentSaga) return { orderId: order.id, orderStatus: order.status, sagaId: null };

      const sagaId = order.paymentSaga.id;
      await tx.$queryRaw`SELECT "id" FROM "payment_sagas" WHERE "id" = ${sagaId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "payments" WHERE "order_id" = ${order.id}::uuid ORDER BY "id" FOR UPDATE`;
      // Pressed again while the page is closing: only ask the saga once more.
      if (await cancelRequested(tx, order.id)) return { orderId: order.id, orderStatus: order.status, sagaId };
      const revoked = await revokeAuthorisations(tx, { orderId: order.id, reason: PAYMENT_CANCELLED, by: actor });
      if (revoked === 0) return { orderId: order.id, orderStatus: order.status, sagaId: null };
      await audit(actor, "desk.payment_cancel_requested", FILE(fileId), { after: { orderId: order.id } }, tx);
      return { orderId: order.id, orderStatus: order.status, sagaId };
    }, TX_OPTIONS);

    if (!open) return { result: "cancelled" };
    // Thrown after the commit, so the record of the refused cancel stays.
    if (open.sagaId === null) throw deskRefusal(paidOrderRefusal(open.orderStatus));
    await moveOn(open.sagaId, open.orderId, actor);
    const { status } = await prisma.order.findUniqueOrThrow({ where: { id: open.orderId }, select: { status: true } });
    return { result: status === "payment_failed" ? "cancelled" : "closing" };
  }

  return {
    gates,
    commit,
    cancelOpenDeskOrder: (actor: DeskActor, fileId: string) => cancelOpenOrder(actor, fileId, false),
    cancelPayment: (actor: DeskActor, fileId: string) => cancelOpenOrder(actor, fileId, true),
  };
}

export type DeskCommit = ReturnType<typeof createDeskCommit>;

/* ----------------------------------------------------------------- helpers */

/**
 * The history row for a payment that staff cancelled and that is now closed for good, once per
 * order. Writes nothing while the payment is still closing, or when it ended by itself.
 */
export async function recordPaymentCancelled(tx: Tx, orderId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { sourceInquiryId: true } });
  if (!order?.sourceInquiryId) return;
  await lockDeskFile(tx, order.sourceInquiryId);
  // Read under the lock: two presses may both see the payment closed.
  const { status } = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
  if (status !== "payment_failed" || !(await cancelRequested(tx, orderId))) return;
  const written = await tx.auditLog.count({ where: { entityType: "desk_file", entityId: order.sourceInquiryId, action: PAYMENT_CANCELLED_ACTION, after: { path: ["orderId"], equals: orderId } } });
  if (written) return;
  await audit(actor, PAYMENT_CANCELLED_ACTION, FILE(order.sourceInquiryId), { after: { orderId } }, tx);
}

/** Names the limits a sale was made under: equal limits give the same value. The figures are in the `desk.limits_changed` row. */
const limitsVersion = (limits: DeskLimits): string => sha256Hex(canonicalJson(limits)).slice(0, 16);

/** Guests by supplier unit; anything that is not a child or an infant takes an adult's place. */
function paxOf(line: DeskQuoteLine): PaxCount {
  const pax: PaxCount = { adult: 0, child: 0, infant: 0, senior: 0 };
  for (const u of line.unitDefinitions) {
    const n = line.units[u.unitId] ?? 0;
    if (u.supplierUnit === "child") pax.child += n;
    else if (u.supplierUnit === "infant") pax.infant += n;
    else pax.adult += n;
  }
  return pax;
}

/**
 * The lowest price that would still have met the margin policy, from the figures stored with
 * the quote. A record for the cost roles, never a gate. The variable costs are taken as they
 * were at the real price, so it reads slightly high.
 */
function floorPriceOf(line: DeskQuoteLine, currency: Currency): bigint {
  const netAed = BigInt(line.supplierNetAedMinor);
  const net = currency === "INR" && line.margin.fx ? aedMinorToInrMinorConservative(netAed, line.margin.fx.inrPerAed) : netAed;
  const costs = line.margin.costLines.reduce((s, c) => s + BigInt(c.minor), 0n);
  const share = BigInt(10_000 - line.margin.floorBps);
  return ((net + costs) * 10_000n + share - 1n) / share;
}

/** The unique index `orders_one_open_desk_payment`. Prisma names the index or its column, by the kind of index. */
function isOpenPaymentConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return false;
  const target = JSON.stringify(e.meta ?? {});
  return target.includes("orders_one_open_desk_payment") || target.includes("source_inquiry_id");
}

/* -------------------------------------------------------------- production */

/** The wallet is read every 15 minutes. A figure older than this says nothing about the wallet now. */
const WALLET_READ_MAX_AGE_MS = 60 * 60_000;

/** The last balance the supplier check read, or null when there is none or it is too old. The engine reads the live one again before it books. */
export function knownFunds(stored: unknown, now: Date): bigint | null {
  const last = (stored as { lastFunds?: { minor?: unknown; at?: unknown } | null } | null | undefined)?.lastFunds;
  if (typeof last?.minor !== "string" || !/^-?\d+$/.test(last.minor) || typeof last.at !== "string") return null;
  const age = now.getTime() - Date.parse(last.at);
  return age <= WALLET_READ_MAX_AGE_MS ? BigInt(last.minor) : null;
}

async function productionSupplier(line: DeskQuoteLine): Promise<DeskLineSupplier | null> {
  const mapping = await prisma.productSupplierMapping.findUnique({ where: { id: line.mappingId }, select: { supplier: { select: { id: true, code: true } } } });
  if (!mapping) return null;
  const { id: supplierId, code } = mapping.supplier;
  // An environment that was not reported is treated as production: the strictest control applies.
  const environment = line.supplierEnvironment ?? "production";
  const accountId = line.supplierAccountId ?? bookingAccountId(environment, null);
  if (!accountId) return null;
  const control = await bookingControl(code, environment, accountId);
  const row = await prisma.setting.findUnique({ where: { key: reconcileKey(code, environment) }, select: { value: true } });
  return {
    supplierId,
    code,
    environment,
    accountId,
    paused: control.paused,
    maxBookingNetMinor: control.maxBookingNetMinor,
    minFundsAfterMinor: control.minFundsAfterMinor,
    fundsMinor: knownFunds(row?.value, new Date()),
  };
}

/** The Desk's commit as it runs in the app. */
export const deskCommit: DeskCommit = createDeskCommit({
  enabled: () => env().STAFF_DESK_ENABLED,
  linksEnabled: () => env().STAFF_DESK_LINKS_ENABLED,
  limits: (db) => readDeskLimits(db),
  gateways: paymentGateways,
  async bookable(line) {
    const assessed = await readinessService.assess(line.productId, line.supplierEnvironment ? { environment: line.supplierEnvironment } : undefined);
    const verdict = deskOfferVerdict(assessed, line.variantId);
    // An unread setting says nothing about the offer. "Not bookable" would close a client's link for it.
    if (!verdict.ok && assessed.partialSteps === null) throw deskRefusal("supplier_unavailable");
    // The same offer on the same reviewed terms as the quote, or the price was for something else.
    return verdict.ok && verdict.mapping.mappingId === line.mappingId && verdict.mapping.approvedOfferHash === line.approvedOfferHash;
  },
  supplier: productionSupplier,
  async queueFits(s, now, bookings) {
    // The engine's own reserve admission, asked before any money moves (as in the website's checkout).
    const [row] = await prisma.$queryRaw<{ n: number; earliest: Date | null }[]>`
      SELECT count(*)::int AS n, min(j.deadline_at) AS earliest
      FROM supplier_jobs j JOIN supplier_bookings b ON b.id = j.supplier_booking_id
      WHERE j.status IN ('queued', 'running') AND j.kind IN ('confirm', 'cancel')
        AND b.supplier_id = ${s.supplierId}::uuid AND b.environment = ${s.environment}::supplier_environment AND b.account_id = ${s.accountId}`;
    if (!row?.earliest) return true;
    return now.getTime() + (row.n + bookings) * MUTATION_P95_MS <= row.earliest.getTime();
  },
  exposureLimits: readExposureLimits,
  margin: marginService,
  returnUrl: (from) => new URL(from === "link" ? PAY_PATH : "/booking/confirmation", env().NEXT_PUBLIC_SITE_URL).toString(),
  async advance(sagaId) {
    // Loaded here: the wiring joins the saga to the booking engine, which the pure helpers above do not need.
    const [{ paymentSaga }] = await Promise.all([import("../payments/saga"), import("../wiring")]);
    return paymentSaga.advance(sagaId);
  },
  now: () => new Date(),
});

/** Every sale gate, for approval (part of `approve`), links (`issue`) and payment (`commit`). Throws the refusal. */
export function deskGates(input: DeskGatesInput): Promise<void> {
  return deskCommit.gates(input);
}

/** For "Cancel link", after the link is closed: cancels the payment the client may have opened from it. */
export function cancelOpenDeskOrder(actor: DeskActor, fileId: string): Promise<{ result: "cancelled" | "closing" }> {
  return deskCommit.cancelOpenDeskOrder(actor, fileId);
}
