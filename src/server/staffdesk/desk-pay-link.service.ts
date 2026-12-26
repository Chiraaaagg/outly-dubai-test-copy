import "server-only";
import type { DeskFile, DeskPayLink, Prisma } from "@prisma/client";
import { PAY_PATH, PAY_TERMS_VERSION, type PayLinkRefusal, type PayLinkStart, type PayLinkState, type PayLinkSummary, type PayLinkView } from "@/lib/pay-link";
import { readRefundSteps } from "@/lib/refund-steps";
import { siteConfig } from "@/lib/site-config";
import type { Currency } from "@/lib/types";
import { freeCancellationCopy, NON_REFUNDABLE_STATEMENT, TICKET_NON_REFUNDABLE_STATEMENT } from "@/lib/utils";
import { customerActor, hasPermission, requirePermission, SYSTEM_ACTOR, type Actor } from "../lib/actor";
import { audit } from "../lib/audit";
import { decryptFor, encryptFor, randomToken, safeEqual, sha256Hex } from "../lib/crypto";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { env } from "../lib/env";
import { Errors } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { log } from "../lib/logger";
import { rateLimit } from "../lib/rate-limit";
import { MIN_PAYMENT_WINDOW_MS } from "../payments/checkout.service";
import { railForCurrency } from "../payments/registry";
import { cancelRequested, PAYMENT_CANCELLED } from "../payments/staff-authorisation";
import type { UnitDefinition } from "../quotes/contracts";
import { bookingStands, WAS_CONFIRMED } from "../services/booking-stands";
import { documentService } from "../services/document.service";
import { cancelMayHaveLanded, CANCELLED_NO_REFUND_REASON, readManualLock, readReturned } from "../services/manual-cancellation";
import { FX_INR_PER_AED_SETTING_KEY, fxInputSchema } from "../services/margin.service";
import { maskEmail, paxLabel } from "../services/order-status.service";
import {
  PAY_LINK_CUTOFF_MARGIN_MS,
  PAY_LINK_MAX_HOURS,
  PAY_LINK_MIN_LIFE_MS,
  type DeskActor,
  type DeskChangedField,
  type DeskLimits,
  type DeskPayLinkService,
  type DeskRefusalCode,
  type PayLinkCloseReason,
} from "./contracts";
import { deskDraftOf, deskEmailChecked, loadDeskFile, lockDeskFile, type DeskDb } from "./desk-access";
import { loadDeskActor } from "./desk-actor";
import { recordLinkBlocked } from "./desk-alerts";
import { deskCheckoutService } from "./desk-checkout.service";
import {
  assertDailyLimit,
  cancelOpenDeskOrder,
  commonRefundSteps,
  deskGates,
  deskTermsOf,
  diffDeskTerms,
  draftHashOf,
  lockStaffUser,
  needsApproval,
  paidOrderRefusal,
  readDeskQuote,
  refuseConvertedLead,
  saleApprovalFor,
  sameDeskTerms,
  staffStillMay,
  type DeskQuoteFacts,
  type DeskTerms,
} from "./desk-commit";
import { deskMoney, refuseInManualProcess } from "./desk-file.service";
import { serviceDay } from "./desk-labels";
import { readDeskLimits } from "./desk-limits";
import { deskQuoteService } from "./desk-quote.service";
import { deskRefusal, deskRefusalCode } from "./desk-refusal";

/**
 * The payment link (doc 31 §2.26): permission to pay for one draft, for at most 24 hours.
 *
 * A link is not an order and holds no seat. The client's press checks price and seats
 * again, compares them with what the link was sent for, and only then goes through the same
 * commit as "Take payment". The amount never comes from the request.
 *
 *  - The token is 32 random bytes. The database holds its hash, and an encrypted copy for
 *    "Copy message" that is cleared when the link closes. The hash has its own prefix and
 *    the row its own table, so a payment token never opens a ticket route, and a ticket
 *    token never opens this page.
 *  - No token goes into a log, an error, an audit row or anything sent to the payment
 *    company. Rows are named by link id.
 *  - Unknown, malformed and cancelled links get one identical answer (`NEUTRAL`).
 *  - `view` only reads: a preview robot that runs scripts changes nothing.
 *  - The sale limits are part 4's `deskGates` and `assertDailyLimit`, the approval rule is
 *    `saleApprovalFor`, the comparison is `diffDeskTerms`. None is repeated here.
 *  - A link sells only while its issuer may still sell and its approver may still approve.
 *  - An erasure may close an open link with nobody named: `closed_by` null is normal.
 */

/** A paid link shows its state for this long, then answers like an unknown one. */
export const PAID_LINK_SHOWN_MS = 7 * 86_400_000;
/** PROVISIONAL: live checks a link may start. Each one costs a supplier read. */
export const LINK_CHECK_GAP = { limit: 1, windowSeconds: 10 };
export const LINK_CHECKS_PER_DAY = { limit: 20, windowSeconds: 86_400 };

const FILE = (fileId: string) => ({ type: "desk_file", id: fileId });
const NEUTRAL: PayLinkView = Object.freeze({ state: "unavailable", summary: null, reference: null, email: null });

/* ------------------------------------------------------------------- token */

/** 32 bytes in base64url: 43 characters, and the last is always a letter or digit, so a chat app cannot cut it off. */
const TOKEN = /^[A-Za-z0-9_-]{42}[A-Za-z0-9]$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;

/** The prefix keeps this apart from `sha256Hex(token)`, the hash of a ticket link. */
const tokenHashOf = (token: string) => sha256Hex(`pay_link:${token}`);
const urlOf = (token: string) => `${env().NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "")}${PAY_PATH}#${token}`;

/** The address again, for "Copy message". Null once closed, or when the key is gone. */
function storedUrl(link: Pick<DeskPayLink, "id" | "tokenHash" | "tokenCiphertext" | "closedAt">): string | null {
  if (link.closedAt || !link.tokenCiphertext) return null;
  try {
    const token = decryptFor("capability_tokens", link.tokenCiphertext);
    if (safeEqual(tokenHashOf(token), link.tokenHash)) return urlOf(token);
  } catch {
    // The reason may quote key material; the id is enough to find the row.
  }
  log.error("pay_link.token_unreadable", { linkId: link.id });
  return null;
}

/* ---------------------------------------------------------------- snapshot */

type StoredSummary = Omit<PayLinkSummary, "totalMinor" | "currency" | "payBefore" | "lastDay" | "seller">;

/** `desk_pay_links.snapshot`: the compared terms, with the words for the page beside them. The pickup is a hotel id in the terms and is not in the words. */
type LinkSnapshot = DeskTerms & { summary: StoredSummary };

function snapshotOf(link: Pick<DeskPayLink, "snapshot">): { terms: DeskTerms; summary: StoredSummary } {
  const { summary, ...terms } = link.snapshot as unknown as LinkSnapshot;
  return { terms: terms as unknown as DeskTerms, summary };
}

/** The stored quote line (`storedLineJson`), as far as this file reads it. */
interface StoredLine {
  productId: string;
  variantId: string;
  serviceDate: string;
  slotRef: string | null;
  units: Record<string, number>;
  unitDefinitions: UnitDefinition[];
  freeCancellationUntilUtc: string | null;
  nonRefundableAfterConfirm: boolean;
  /** Doc 32, as stored: read it with `readRefundSteps`. */
  refundSteps?: unknown;
  openDatedTicket?: boolean;
  ticketValidUntil?: string | null;
  availabilitySlot?: { startMinutes: number };
  margin?: { fx?: { version: number; inrPerAed: string } | null };
}

async function storedLines(db: DeskDb, quoteId: string): Promise<StoredLine[]> {
  const quote = await db.quote.findUniqueOrThrow({ where: { id: quoteId }, select: { lines: true } });
  return (Array.isArray(quote.lines) ? quote.lines : []) as unknown as StoredLine[];
}

const startTimeOf = (line: StoredLine): string | null => /(?:^|@)(\d{2}:\d{2})$/.exec(line.slotRef ?? "")?.[1] ?? null;
const UNIT_WORDS = new Set(["adult", "child", "infant", "senior", "youth", "student"]);

function guestsOf(n: number, unit: UnitDefinition): string {
  return UNIT_WORDS.has(unit.unitId) ? paxLabel({ [unit.unitId]: n }) : `${n} x ${unit.label}`;
}

function whenOf(line: StoredLine): string {
  if (line.openDatedTicket) return line.ticketValidUntil ? `Any day until ${serviceDay(line.ticketValidUntil)}` : "Any day";
  const start = startTimeOf(line);
  return `${serviceDay(line.serviceDate)}${start ? `, ${start}` : ""}`;
}

/** The cancellation sentence of these lines, and whether it gets the warning tone. */
function cancellationOf(lines: StoredLine[]): Pick<StoredSummary, "cancellation" | "strict"> {
  const until = lines.map((l) => l.freeCancellationUntilUtc);
  // One line without a free window means none for the booking; the first to end is the one to state.
  const free = until.every((u) => u !== null) ? ((until as string[]).sort()[0] ?? null) : null;
  const steps = commonRefundSteps(lines.map((l) => readRefundSteps(l.refundSteps)));
  // A free window that is over is not "no refund" while a partial step is open (doc 32).
  const strict = lines.some((l) => l.nonRefundableAfterConfirm) || (free === null && !steps);
  return {
    cancellation: strict ? (lines.every((l) => l.openDatedTicket) ? TICKET_NON_REFUNDABLE_STATEMENT : NON_REFUNDABLE_STATEMENT) : freeCancellationCopy(free, steps),
    strict,
  };
}

/** The page's words, frozen at issue so that a later catalogue edit does not change what the client was sent. */
async function summaryOf(db: DeskDb, lines: StoredLine[], currency: Currency): Promise<StoredSummary> {
  const products = await db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, select: { id: true, title: true, content: true } });
  const named = lines.map((line) => {
    const product = products.find((p) => p.id === line.productId);
    const variants = (product?.content as { variants?: { id: string; name: string }[] } | null)?.variants ?? [];
    return { line, title: product?.title ?? "Your activity", option: variants.find((v) => v.id === line.variantId)?.name ?? "" };
  });
  const chosen = (l: StoredLine) => l.unitDefinitions.filter((u) => (l.units[u.unitId] ?? 0) > 0);
  const words = (list: string[]) => [...new Set(list.filter(Boolean))].join(" + ");
  return {
    activity: words(named.map((n) => n.title)),
    option: words(named.map((n) => n.option)),
    when: words(lines.map(whenOf)),
    guests: words(lines.map((l) => chosen(l).map((u) => guestsOf(l.units[u.unitId] ?? 0, u)).join(", "))),
    lines: named.flatMap(({ line, title }) =>
      chosen(line).map((u) => {
        const n = line.units[u.unitId] ?? 0;
        const guests = guestsOf(n, u);
        return { label: lines.length > 1 ? `${title}: ${guests}` : guests, amountMinor: (currency === "INR" ? u.price.inr : u.price.aed) * 100 * n };
      }),
    ),
    ...cancellationOf(lines),
  };
}

/* ------------------------------------------------------------ order of link */

/** `cancellation_requests.status` while the operator has not answered. */
export const CANCEL_WAITING = ["requested", "cancelling", "cancel_unverified"];

const LINK_ORDER_SELECT = {
  id: true,
  reference: true,
  status: true,
  leadEmail: true,
  placedAt: true,
  quote: { select: { id: true, expiresAt: true } },
  paymentSaga: {
    select: {
      state: true,
      payment: { select: { gatewayPaymentId: true, authorizedAt: true, capturedMinor: true, refundedMinor: true, refunds: { select: { status: true } } } },
    },
  },
  items: {
    select: {
      // Open, and not answered by the operator yet, or ended with nothing returned: never both. A request to our team alone cancels nothing.
      cancellationRequests: {
        where: { kind: "supported", OR: [{ closedAt: null, status: { in: CANCEL_WAITING } }, { status: "refused", reasonCode: CANCELLED_NO_REFUND_REASON }] },
        take: 1,
        select: { status: true, eligibility: true },
      },
      supplierBookings: { orderBy: { attempt: "desc" }, take: 1, select: { state: true, events: WAS_CONFIRMED } },
    },
  },
  staffAuthorisations: { select: { revokeReason: true } },
} satisfies Prisma.OrderSelect;
type LinkOrder = Prisma.OrderGetPayload<{ select: typeof LINK_ORDER_SELECT }>;

const UNPAID_SAGA = new Set(["session_created", "failed", "attention"]);

/** A payment was bound to the order: from then on the link is spent, whatever became of the money. */
function isBound(o: LinkOrder): boolean {
  const saga = o.paymentSaga;
  return saga !== null && (Boolean(saga.payment?.gatewayPaymentId) || !UNPAID_SAGA.has(saga.state));
}

interface LinkOrders {
  bound: LinkOrder | null;
  /** Its payment page may still be open. */
  open: LinkOrder | null;
}

/** An order's link is read through its authorisation; `orders` does not name it. */
async function ordersOf(db: DeskDb, linkId: string): Promise<LinkOrders> {
  const orders = await db.order.findMany({ where: { staffAuthorisations: { some: { payLinkId: linkId } } }, orderBy: { placedAt: "desc" }, select: LINK_ORDER_SELECT });
  return { bound: orders.find(isBound) ?? null, open: orders.find((o) => o.status === "pending_payment" && !isBound(o)) ?? null };
}

const CANCELLING = new Set(["cancelling", "cancel_unverified"]);
const NOT_BOOKED = new Set(["rejected", "not_created", "expired", "cancelled"]);

/** The item's booking stands at the supplier. A refused cancellation leaves a confirmed one as it was. */
const heldOf = ({ supplierBookings: [b] }: LinkOrder["items"][number]) => b !== undefined && bookingStands(b);

/** The operator refused to cancel a booking of the order, and it stands. */
export const cancelRefusedOf = (o: Pick<LinkOrder, "items">): boolean => o.items.some((i) => i.supplierBookings[0]?.state === "cancel_refused" && heldOf(i));

/** What the client is told about a paid order. Never better than what is stored: an unclear answer stays "paid". Pure. */
export function paidStateOf(o: Pick<LinkOrder, "status" | "paymentSaga" | "items">, ticketsIssued: boolean): PayLinkState {
  const saga = o.paymentSaga?.state;
  const payment = o.paymentSaga?.payment ?? null;
  const back: PayLinkState = (payment?.capturedMinor ?? 0n) > 0n ? "not_booked_refunded" : "not_booked_released";
  if (saga === "release_pending" || saga === "released") return back;
  // A booking that was confirmed first was cancelled, not refused: "we couldn't confirm it" and "full refund" would both be wrong.
  // One that ended while it waited for its confirmation was never booked, and gets the full refund.
  const wasBooked = o.items.some((i) => i.supplierBookings[0]?.state === "cancelled" && i.supplierBookings[0].events.length > 0);
  const refunding: PayLinkState = wasBooked ? "cancelled_refunding" : "not_booked_refunded";
  if (saga === "refund_pending" || saga === "refunded") return refunding;

  const refundStarted = o.status === "refunded" || (payment?.refundedMinor ?? 0n) > 0n || Boolean(payment?.refunds.some((r) => r.status !== "failed"));
  // The operator cancelled it and returned nothing. A refund our team made by hand since then wins.
  const nothingBack = (r: { status: string }) => r.status === "refused";
  if (!refundStarted && o.items.length > 0 && o.items.every((i) => i.cancellationRequests.some(nothingBack))) return "cancelled_no_refund";
  const waiting = o.items.flatMap((i) => i.cancellationRequests.filter((r) => !nothingBack(r)).map((r) => ({ ...r, booking: i.supplierBookings[0]?.state })));
  // Cancelled by hand: no refund is promised until our team knows what the operator returns. Then the client gets that back.
  const byHand = waiting.filter((r) => r.booking === "cancelled" && readManualLock(r.eligibility));
  if (!refundStarted && wasBooked && byHand.length > 0) return byHand.every((r) => (readReturned(r.eligibility) ?? 0) > 0) ? "cancelled_returning" : "cancelled";

  // Also while the operator's answer is unclear, or the refund has not started yet. A cancellation that was sent and did not
  // show may have been made already: the client must not use the ticket.
  if (waiting.some((r) => cancelMayHaveLanded(r.eligibility))) return "cancel_checking";
  if (waiting.length > 0 || o.items.some((i) => CANCELLING.has(i.supplierBookings[0]?.state ?? ""))) return "cancelling";

  const held = o.items.filter(heldOf).length;
  const failed = o.items.filter((i) => NOT_BOOKED.has(i.supplierBookings[0]?.state ?? "")).length;
  if (held > 0 && held + failed === o.items.length) return ticketsIssued ? "ticket_ready" : "booked";

  if (refundStarted) return refunding;
  // An admin closed a stopped order after its money was cleared.
  if (o.status === "cancelled") return back;
  // Cancelled at the operator without a request of ours: neither "we're confirming it" nor "your refund started" is true.
  if (wasBooked) return "cancelled";
  return "paid";
}

async function ticketsIssued(order: LinkOrder): Promise<boolean> {
  if (!order.items.some(heldOf)) return false;
  const booked = (await documentService.listForOrder(order.id)).filter((i) => i.fulfilment !== "not_applicable");
  return booked.length > 0 && booked.every((i) => i.fulfilment === "issued");
}

/* -------------------------------------------------------------------- view */

async function findByToken(token: string): Promise<DeskPayLink | null> {
  if (typeof token !== "string" || !TOKEN.test(token)) return null;
  return prisma.deskPayLink.findUnique({ where: { tokenHash: tokenHashOf(token) } });
}

const CLOSED_STATE: Record<PayLinkCloseReason, PayLinkState> = { cancelled: "unavailable", replaced: "replaced", changed: "changed", expired: "ended", spent: "unavailable" };

const shownStill = (o: LinkOrder, now: Date) => now.getTime() - (o.paymentSaga?.payment?.authorizedAt ?? o.placedAt).getTime() < PAID_LINK_SHOWN_MS;

/** The state of a link, with nothing written. Money decides first: a paid link shows its booking even after it expired or was cancelled. */
async function viewOf(link: DeskPayLink, now: Date): Promise<PayLinkView> {
  const { bound, open } = await ordersOf(prisma, link.id);
  if (bound && !shownStill(bound, now)) return NEUTRAL;

  let state: PayLinkState;
  if (bound) state = paidStateOf(bound, await ticketsIssued(bound));
  else if (link.closedAt) state = CLOSED_STATE[link.closeReason as PayLinkCloseReason] ?? "unavailable";
  else if (link.expiresAt.getTime() <= now.getTime()) state = "ended";
  else state = open ? "paying" : "open";

  if (state === "unavailable") return NEUTRAL;
  if (state === "ended" || state === "replaced" || state === "changed") return { state, summary: null, reference: null, email: null };

  const file = await prisma.deskFile.findUnique({
    where: { inquiryId: link.inquiryId },
    select: { contactChannel: true, contactHash: true, contactVerifiedAt: true, inquiry: { select: { leadEmail: true } } },
  });
  const typed = file?.inquiry.leadEmail?.trim().toLowerCase() ?? null;
  const masked = maskEmail(typed);
  // An order keeps the terms of its own price check. They may be better than the ones the link was sent with, never worse.
  const sold = (bound ?? open)?.quote ?? null;
  const lines = sold ? await storedLines(prisma, sold.id) : [];
  return {
    state,
    ...(bound && (state === "booked" || state === "ticket_ready") && cancelRefusedOf(bound) ? { cancelRefused: true } : {}),
    summary: {
      ...snapshotOf(link).summary,
      ...(sold ? cancellationOf(lines) : {}),
      totalMinor: Number(link.totalMinor),
      currency: link.currency,
      payBefore: link.expiresAt.toISOString(),
      lastDay: bound ? (lines.map((l) => (l.openDatedTicket && l.ticketValidUntil) || l.serviceDate).sort().at(-1) ?? null) : null,
      seller: siteConfig.legalName ?? siteConfig.name,
    },
    reference: bound?.reference ?? null,
    // The order holds only an address that was checked, so it still counts when the check itself is old.
    email: file && masked ? { masked, checked: deskEmailChecked(file, typed, now) || (typed !== null && bound?.leadEmail?.toLowerCase() === typed) } : null,
  };
}

/* ------------------------------------------------------------------- close */

interface CloseInput {
  reason: PayLinkCloseReason;
  action: string;
  actor: Actor;
  by?: string | null;
  changedTo?: { totalMinor: number | null; changes: DeskChangedField[]; at: string };
  after?: Record<string, unknown>;
}

/** Closes the row for good, in one update: afterwards the database refuses every change. Call under `lockDeskFile`. False when it was closed already. */
async function closeRow(tx: Tx, link: Pick<DeskPayLink, "id" | "inquiryId">, now: Date, input: CloseInput): Promise<boolean> {
  const closed = await tx.deskPayLink.updateMany({
    where: { id: link.id, closedAt: null },
    data: {
      closedAt: now,
      closedBy: input.by ?? null,
      closeReason: input.reason,
      tokenCiphertext: null,
      ...(input.changedTo ? { changedTo: input.changedTo as unknown as Prisma.InputJsonValue } : {}),
    },
  });
  if (closed.count === 0) return false;
  await audit(input.actor, input.action, FILE(link.inquiryId), { after: { linkId: link.id, ...input.after } }, tx);
  return true;
}

/** Closes the row, unless a parallel press opened a payment meanwhile: that payment needs the link open. Call under `lockDeskFile`. */
async function closeUnlessPaying(tx: Tx, link: DeskPayLink, input: CloseInput): Promise<void> {
  const { bound, open } = await ordersOf(tx, link.id);
  if (!bound && !open) await closeRow(tx, link, new Date(), input);
}

async function closeAfterPress(link: DeskPayLink, input: CloseInput): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockDeskFile(tx, link.inquiryId);
    await closeUnlessPaying(tx, link, input);
  }, TX_OPTIONS);
}

/* ------------------------------------------------------------------- issue */

interface Issued {
  linkId: string;
  url: string;
  expiresAt: string;
}
interface IssueInput {
  fileId: string;
  quoteId: string;
  approveOwn?: boolean;
  idempotencyKey: string;
  replacesId?: string;
}

function assertLinksOn(): void {
  if (!env().STAFF_DESK_ENABLED) throw deskRefusal("desk_off");
  if (!env().STAFF_DESK_LINKS_ENABLED) throw deskRefusal("links_off");
}

function assertKey(key: string): void {
  if (typeof key !== "string" || !IDEMPOTENCY_KEY.test(key)) throw Errors.validation({ idempotencyKey: "Reload the page and try again" });
}

/** The link an earlier press with this key made. A closed one is not handed out again. */
async function earlier(db: DeskDb, fileId: string, idempotencyKey: string): Promise<Issued | null> {
  const link = await db.deskPayLink.findUnique({ where: { inquiryId_idempotencyKey: { inquiryId: fileId, idempotencyKey } } });
  if (!link) return null;
  const url = storedUrl(link);
  if (!url) throw deskRefusal("quote_expired");
  return { linkId: link.id, url, expiresAt: link.expiresAt.toISOString() };
}

/** The file's own quote for the draft as it is now, still usable. */
async function usableQuote(db: DeskDb, file: DeskFile, quoteId: string, now: Date): Promise<DeskQuoteFacts> {
  const quote = await readDeskQuote(db, quoteId);
  if (!quote || quote.fileId !== file.inquiryId || quote.draftHash !== draftHashOf(deskDraftOf(file))) throw deskRefusal("quote_mismatch");
  if (quote.status !== "active" || quote.expiresAt.getTime() <= now.getTime()) throw deskRefusal("quote_expired");
  return quote;
}

/**
 * When the link ends: at most 24 hours, and 15 minutes before the supplier's cut-off.
 * Without a cut-off the activity's own start is the bound; an open-dated ticket has none.
 */
function expiryOf(file: DeskFile, quote: DeskQuoteFacts, lines: StoredLine[], limits: DeskLimits, now: Date): Date {
  const check = (file.lastCheck as Record<string, { quoteId?: string; cutoffUtc?: string | null }> | null)?.[quote.currency];
  const cutoff = check?.quoteId === quote.id && check.cutoffUtc ? Date.parse(check.cutoffUtc) : NaN;
  const starts = lines
    .filter((l) => !l.openDatedTicket)
    .map((l) => {
      const start = startTimeOf(l);
      const at = Date.parse(`${l.serviceDate}T${start ?? "00:00"}:00+04:00`);
      return start === null && l.availabilitySlot ? at + l.availabilitySlot.startMinutes * 60_000 : at;
    });
  const last = Number.isNaN(cutoff) ? Math.min(...starts) : cutoff;
  const hours = Math.min(PAY_LINK_MAX_HOURS, limits.linkMaxHours);
  const end = Math.min(now.getTime() + hours * 3_600_000, last - PAY_LINK_CUTOFF_MARGIN_MS);
  if (end - now.getTime() < PAY_LINK_MIN_LIFE_MS) throw deskRefusal("link_too_late");
  return new Date(end);
}

/** The exchange rate the quote used. Empty for AED. */
async function rateOf(db: DeskDb, currency: Currency, lines: StoredLine[]) {
  if (currency === "AED") return {};
  const fx = lines[0]?.margin?.fx;
  if (!fx) throw deskRefusal("fx_missing");
  const row = fxInputSchema.safeParse((await db.setting.findUnique({ where: { key: FX_INR_PER_AED_SETTING_KEY } }))?.value ?? null);
  return { fxInrPerAed: fx.inrPerAed, fxVersion: fx.version, fxRecordedAt: row.success && row.data.version === fx.version ? new Date(row.data.recordedAt) : null };
}

/** Refused while an order of the file may still take money, or has taken it. */
async function refuseOpenOrder(tx: Tx, order: { id: string; status: string } | null): Promise<void> {
  if (!order) return;
  if (order.status !== "pending_payment") throw deskRefusal(paidOrderRefusal(order.status));
  throw deskRefusal((await cancelRequested(tx, order.id)) ? "payment_unsettled" : "payment_open");
}

async function issueLink(actor: DeskActor, input: IssueInput): Promise<Issued> {
  const { fileId, quoteId, approveOwn = false, idempotencyKey, replacesId = null } = input;
  requirePermission(actor, "desk.commit");
  assertKey(idempotencyKey);
  assertLinksOn();
  const seen = await loadDeskFile(prisma, actor, fileId, "act");
  const again = await earlier(prisma, fileId, idempotencyKey);
  if (again) return again;

  const limits = await readDeskLimits();
  if (!limits) throw deskRefusal("limits_missing");
  // The gates read the supplier control and the wallet, so they run before the lock is taken.
  const checked = await usableQuote(prisma, seen, quoteId, new Date());
  if (!limits.linkCurrencies.includes(checked.currency)) throw deskRefusal("currency_off");
  await deskGates({ purpose: "issue", quote: checked, limits, chargedStaffId: actor.id, now: new Date() });

  return prisma.$transaction(async (tx) => {
    await lockDeskFile(tx, fileId);
    const file = await loadDeskFile(tx, actor, fileId, "act");
    // The other of two presses came first.
    const done = await earlier(tx, fileId, idempotencyKey);
    if (done) return done;
    refuseInManualProcess(file);
    await refuseConvertedLead(tx, fileId);
    const now = new Date();
    const money = await deskMoney(tx, fileId, now);
    if (money.link) throw deskRefusal("link_open");
    await refuseOpenOrder(tx, money.order);
    const quote = await usableQuote(tx, file, quoteId, now);
    const rail = railForCurrency(quote.currency);
    if (!rail) throw deskRefusal("currency_off");
    const lines = await storedLines(tx, quoteId);
    const expiresAt = expiryOf(file, quote, lines, limits, now);
    // The same rule as for a payment at the desk; a manager may approve their own sale in the same press.
    const { approvalId } = await saleApprovalFor(tx, { actor, approveOwn }, file, quote, limits, now);
    await lockStaffUser(tx, actor.id);
    await assertDailyLimit(tx, { staffId: actor.id, netAedMinor: quote.netAedMinor, limits, now });

    const linkId = uuidv7();
    const token = randomToken(32);
    const snapshot = { ...deskTermsOf(quote), summary: await summaryOf(tx, lines, quote.currency) };
    await tx.deskPayLink.create({
      data: {
        id: linkId,
        inquiryId: fileId,
        idempotencyKey,
        draftHash: quote.draftHash,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        currency: quote.currency,
        rail,
        totalMinor: quote.totalMinor,
        totalAedMinor: quote.totalAedMinor,
        ...(await rateOf(tx, quote.currency, lines)),
        reservedNetAedMinor: quote.netAedMinor,
        approvalFromMinor: BigInt(limits.approvalFromTotalAedMinor),
        approvalId,
        issuedBy: actor.id,
        issuedAt: now,
        sessionId: actor.sessionId,
        tokenHash: tokenHashOf(token),
        tokenCiphertext: encryptFor("capability_tokens", token),
        expiresAt,
        replacesId,
      },
    });
    // After the link: the database accepts this only for a link that names the approval.
    if (approvalId) await tx.deskSaleApproval.update({ where: { id: approvalId }, data: { usedPayLinkId: linkId } });
    const after = { linkId, quoteId, currency: quote.currency, totalMinor: quote.totalMinor, approvalId, replacesId, expiresAt: expiresAt.toISOString() };
    await audit(actor, "desk.link_created", FILE(fileId), { after }, tx);
    return { linkId, url: urlOf(token), expiresAt: expiresAt.toISOString() };
  }, TX_OPTIONS);
}

/* ----------------------------------------------------------------- replace */

/**
 * Closes the link a new one is to replace and answers it, or null when there is none to
 * compare with. An expired link counts, and so does one closed by a replacement that then
 * stopped halfway: pressing again carries on.
 */
async function closeForReplacement(actor: DeskActor, fileId: string): Promise<DeskPayLink | null> {
  return prisma.$transaction(async (tx) => {
    await lockDeskFile(tx, fileId);
    refuseInManualProcess(await loadDeskFile(tx, actor, fileId, "act"));
    const now = new Date();
    const { link: live, order } = await deskMoney(tx, fileId, now);
    await refuseOpenOrder(tx, order);
    const old = await tx.deskPayLink.findFirst({ where: { inquiryId: fileId }, orderBy: [{ issuedAt: "desc" }, { id: "desc" }] });
    if (!old) return null;
    if (live) await closeRow(tx, { id: live.id, inquiryId: fileId }, now, { reason: "replaced", action: "desk.link_replaced", actor, by: actor.id });
    return live || old.closeReason === "expired" || old.closeReason === "replaced" ? old : null;
  }, TX_OPTIONS);
}

/* ------------------------------------------------------------------- press */

type Codes = ReadonlySet<DeskRefusalCode>;
/** Nothing about the booking changed; the same press may work in a moment. */
const TRY_AGAIN: Codes = new Set<DeskRefusalCode>(["read_budget", "supplier_unavailable", "queue_busy", "payment_page_unavailable", "quote_expired", "quote_mismatch", "price_changed"]);
const CLOSING: Codes = new Set<DeskRefusalCode>(["payment_open", "payment_unsettled"]);
/** What the client was offered cannot be sold any more. */
const GONE: Codes = new Set<DeskRefusalCode>(["no_seats", "not_bookable"]);
/** From the price check alone: the option's times, guests or website price moved. At the commit these mean something else. */
const GONE_AT_CHECK: Codes = new Set<DeskRefusalCode>([...GONE, "draft_incomplete", "over_desk_limit"]);
/** Operations must act before any client can pay. */
const FOR_OPERATIONS: Codes = new Set<DeskRefusalCode>(["wallet_low", "supplier_paused", "fx_missing", "limits_missing"]);

function goneAs(code: DeskRefusalCode): DeskChangedField[] {
  if (code === "no_seats") return [{ field: "seats", from: "available", to: "none left" }];
  if (code === "over_desk_limit") return [{ field: "total", from: "within the Desk limit", to: "over the Desk limit" }];
  return [{ field: "terms", from: "on sale", to: "not on sale" }];
}

type NoSeller = "issuer_cannot_sell" | "approver_cannot_approve";

/** How a link ends when the people behind it lost the right to sell or to approve. Staff are alerted by the `cause`. */
const noSellerClose = (link: DeskPayLink, cause: NoSeller): CloseInput => ({ reason: "cancelled", action: "desk.link_cancelled", actor: SYSTEM_ACTOR, after: { cause, issuedBy: link.issuedBy } });

/**
 * The sale is in the issuer's name and, from the limit up, on a manager's approval, so both
 * must still hold their right at the press. Closes the link and answers why when one does not.
 */
async function lostSeller(link: DeskPayLink, issuer: DeskActor | null): Promise<NoSeller | null> {
  return prisma.$transaction(async (tx) => {
    await lockDeskFile(tx, link.inquiryId);
    const approval = link.approvalId ? await tx.deskSaleApproval.findUniqueOrThrow({ where: { id: link.approvalId }, select: { approvedBy: true } }) : null;
    let cause: NoSeller | null = null;
    if (!issuer || !(await staffStillMay(tx, link.issuedBy, "desk.commit"))) cause = "issuer_cannot_sell";
    else if (approval && !(await staffStillMay(tx, approval.approvedBy, "desk.approve"))) cause = "approver_cannot_approve";
    if (cause) await closeUnlessPaying(tx, link, noSellerClose(link, cause));
    return cause;
  }, TX_OPTIONS);
}

/** The press and the accepted terms, before the order exists. False when the link closed meanwhile. */
async function recordPress(link: DeskPayLink, client: Actor): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockDeskFile(tx, link.inquiryId);
    const now = new Date();
    const row = await tx.deskPayLink.findUniqueOrThrow({ where: { id: link.id }, select: { firstPressedAt: true, closedAt: true, expiresAt: true } });
    if (row.closedAt || row.expiresAt.getTime() <= now.getTime()) return false;
    await tx.deskPayLink.update({
      where: { id: link.id },
      data: { ...(row.firstPressedAt ? {} : { firstPressedAt: now }), termsVersion: PAY_TERMS_VERSION, termsAcceptedAt: now },
    });
    await audit(client, "desk.link_pressed", FILE(link.inquiryId), { after: { linkId: link.id, issuedBy: link.issuedBy, termsVersion: PAY_TERMS_VERSION } }, tx);
    return true;
  }, TX_OPTIONS);
}

async function press(link: DeskPayLink, ctx: { ipHash?: string; userAgent?: string }): Promise<PayLinkStart> {
  const client = customerActor(ctx);
  const answer = async (reason: PayLinkRefusal): Promise<PayLinkStart> => {
    // Read again: what stopped this press may have closed the link.
    const row = await prisma.deskPayLink.findUniqueOrThrow({ where: { id: link.id } });
    const view = await viewOf(row, new Date());
    return { ok: false, reason: view.state === "open" || view.state === "paying" ? reason : "state", view };
  };
  const gone = async (changes: DeskChangedField[], totalMinor: number | null): Promise<PayLinkStart> => {
    const fields = changes.map((c) => c.field);
    await closeAfterPress(link, { reason: "changed", action: "desk.link_changed", actor: client, changedTo: { totalMinor, changes, at: new Date().toISOString() }, after: { fields } });
    log.warn("pay_link.changed", { linkId: link.id, fields });
    return answer("try_again");
  };
  const refused = async (error: unknown, goneCodes: Codes): Promise<PayLinkStart> => {
    const code = deskRefusalCode(error);
    if (!code) throw error;
    if (goneCodes.has(code)) return gone(goneAs(code), null);
    if (TRY_AGAIN.has(code)) return answer("try_again");
    if (CLOSING.has(code)) return answer("closing_earlier");
    if (FOR_OPERATIONS.has(code)) log.error("pay_link.cannot_take_payment", { linkId: link.id, reason: code });
    else log.warn("pay_link.refused", { linkId: link.id, reason: code });
    return answer("cannot_pay_now");
  };

  const now = new Date();
  const { bound, open } = await ordersOf(prisma, link.id);
  if (bound || link.closedAt || link.expiresAt.getTime() <= now.getTime()) return answer("state");
  if (!env().STAFF_DESK_ENABLED || !env().STAFF_DESK_LINKS_ENABLED) return answer("cannot_pay_now");

  // The issuer's session may have ended; their right to sell may not. Without the client's address and browser, which
  // would otherwise read as the agent's own in the order's audit rows; `desk.link_pressed` keeps them for the client.
  const issuer = await loadDeskActor(link.issuedBy, link.sessionId);
  const lost = await lostSeller(link, issuer);
  if (!issuer || lost) {
    log.warn("pay_link.no_seller", { linkId: link.id, cause: lost });
    return answer("cannot_pay_now");
  }

  if (open) {
    const cancelled = open.staffAuthorisations.some((a) => a.revokeReason === PAYMENT_CANCELLED);
    if (cancelled || !open.quote || open.quote.expiresAt.getTime() - now.getTime() < MIN_PAYMENT_WINDOW_MS) return answer("closing_earlier");
    try {
      // The same order again: the commit answers its page, or asks the payment company with the same key.
      const { url } = await deskCheckoutService.commit({ actor: issuer, fileId: link.inquiryId, quoteId: open.quote.id, approveOwn: false, payLinkId: link.id });
      return { ok: true, redirectUrl: url };
    } catch (error) {
      // An order exists, so nothing here may close the link.
      return refused(error, new Set());
    }
  }

  // A forwarded link must not use up the supplier reads. Both fail closed.
  if (!(await rateLimit({ key: `pay.link.gap:${link.id}`, ...LINK_CHECK_GAP })).allowed) return answer("try_again");
  if (!(await rateLimit({ key: `pay.link.day:${link.id}`, ...LINK_CHECKS_PER_DAY })).allowed) return answer("cannot_pay_now");

  let quoteId: string;
  try {
    const check = await deskQuoteService.priceForLink(issuer, link.inquiryId, link.currency);
    const quote = await readDeskQuote(prisma, check.quoteId);
    if (!quote) return answer("try_again");
    const changes = diffDeskTerms(snapshotOf(link).terms, deskTermsOf(quote));
    if (changes.length > 0) return gone(changes, check.totalMinor);
    quoteId = check.quoteId;
  } catch (error) {
    await recordLinkBlocked(link, error, client);
    return refused(error, GONE_AT_CHECK);
  }

  if (!(await recordPress(link, client))) return answer("state");
  try {
    const { url } = await deskCheckoutService.commit({ actor: issuer, fileId: link.inquiryId, quoteId, approveOwn: false, payLinkId: link.id });
    return { ok: true, redirectUrl: url };
  } catch (error) {
    // The approver lost the right while the price was being checked: the commit asks again, in the transaction that sells.
    if (deskRefusalCode(error) === "approval_ended") await closeAfterPress(link, noSellerClose(link, "approver_cannot_approve"));
    return refused(error, GONE);
  }
}

/* ----------------------------------------------------------------- service */

/** The link staff can still hand out: open, in time and unpaid. */
async function liveLink(fileId: string): Promise<DeskPayLink | null> {
  const link = await prisma.deskPayLink.findFirst({ where: { inquiryId: fileId, closedAt: null, expiresAt: { gt: new Date() } } });
  return link && !(await ordersOf(prisma, link.id)).bound ? link : null;
}

export const deskPayLinkService: DeskPayLinkService = {
  issue: (actor, { fileId, quoteId, approveOwn, idempotencyKey }) => issueLink(actor, { fileId, quoteId, approveOwn, idempotencyKey }),

  /** The link first, so that no new payment can start, then the payment that is open. Works with the switches off. */
  async cancel(actor, fileId) {
    requirePermission(actor, "desk.use");
    const order = await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      await loadDeskFile(tx, actor, fileId, "act");
      const now = new Date();
      const money = await deskMoney(tx, fileId, now);
      if (money.link) await closeRow(tx, { id: money.link.id, inquiryId: fileId }, now, { reason: "cancelled", action: "desk.link_cancelled", actor, by: actor.id });
      return money.order;
    }, TX_OPTIONS);
    // Its own transaction: when the money was a moment faster this says so, and the link stays closed.
    return order ? cancelOpenDeskOrder(actor, fileId) : { result: "cancelled" };
  },

  async replace(actor, { fileId, approveOwn = false, idempotencyKey }) {
    requirePermission(actor, "desk.commit");
    assertKey(idempotencyKey);
    assertLinksOn();
    await loadDeskFile(prisma, actor, fileId, "act");
    const again = await earlier(prisma, fileId, idempotencyKey);
    if (again) return { linkId: again.linkId };

    const old = await closeForReplacement(actor, fileId);
    // Always checked: without a new link the screen shows this price, which `price` leaves in `last_check`.
    const aed = await deskQuoteService.price(actor, fileId);
    if (!old) return { linkId: null };
    const file = await loadDeskFile(prisma, actor, fileId, "act");
    const quoteId = old.currency === "AED" ? aed.quoteId : (file.lastCheck as Record<string, { quoteId?: string }> | null)?.[old.currency]?.quoteId;
    const quote = quoteId ? await readDeskQuote(prisma, quoteId) : null;
    if (!quoteId || !quote || quote.draftHash !== old.draftHash || !sameDeskTerms(snapshotOf(old).terms, deskTermsOf(quote))) return { linkId: null };

    const limits = await readDeskLimits();
    if (!limits) throw deskRefusal("limits_missing");
    const own = approveOwn && hasPermission(actor, "desk.approve");
    if (needsApproval(quote.totalAedMinor, limits) && !own) return { linkId: null };
    const { linkId } = await issueLink(actor, { fileId, quoteId, approveOwn: own, idempotencyKey, replacesId: old.id });
    return { linkId };
  },

  async copied(actor, fileId) {
    requirePermission(actor, "desk.use");
    await loadDeskFile(prisma, actor, fileId, "act");
    const link = await liveLink(fileId);
    if (!link) throw Errors.conflict("This link has ended. Send a new one.");
    await audit(actor, "desk.link_copied", FILE(fileId), { after: { linkId: link.id } });
  },

  async urlFor(actor, fileId) {
    requirePermission(actor, "desk.use");
    await loadDeskFile(prisma, actor, fileId, "see");
    const link = await liveLink(fileId);
    return link ? storedUrl(link) : null;
  },

  async view(token) {
    const link = await findByToken(token);
    return link ? viewOf(link, new Date()) : NEUTRAL;
  },

  async openPayment(token, ctx) {
    const link = await findByToken(token);
    return link ? press(link, ctx) : { ok: false, reason: "state", view: NEUTRAL };
  },

  /** For the email code: only a link the page still shows something for. */
  async linkIdFor(token) {
    const link = await findByToken(token);
    if (!link) return null;
    const now = new Date();
    const { bound } = await ordersOf(prisma, link.id);
    if (bound) return shownStill(bound, now) ? link.id : null;
    return !link.closedAt && link.expiresAt.getTime() > now.getTime() ? link.id : null;
  },

  async closeEnded(limit) {
    const due = await prisma.deskPayLink.findMany({
      where: {
        closedAt: null,
        OR: [
          // While a payment page of the link may be open, the row waits: that payment decides between expired and spent.
          { expiresAt: { lte: new Date() }, authorisations: { none: { order: { status: "pending_payment" } } } },
          { authorisations: { some: { payment: { gatewayPaymentId: { not: null } } } } },
        ],
      },
      orderBy: { expiresAt: "asc" },
      take: limit,
      select: { id: true, inquiryId: true },
    });
    let closed = 0;
    for (const link of due) {
      try {
        const done = await prisma.$transaction(async (tx) => {
          await lockDeskFile(tx, link.inquiryId);
          const { bound, open } = await ordersOf(tx, link.id);
          if (!bound && open) return false;
          const reason = bound ? "spent" : "expired";
          return closeRow(tx, link, new Date(), { reason, action: "desk.link_ended", actor: SYSTEM_ACTOR, after: { reason } });
        }, TX_OPTIONS);
        if (done) closed++;
      } catch (error) {
        // One row in use must not hold up the others; the next minute tries again.
        log.warn("pay_link.close_failed", { linkId: link.id, error });
      }
    }
    return closed;
  },
};
