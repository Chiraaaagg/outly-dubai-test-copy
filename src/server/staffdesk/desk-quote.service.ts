import "server-only";
import type { DeskFile, Prisma } from "@prisma/client";
import type { RefundSteps } from "@/lib/refund-steps";
import type { Currency } from "@/lib/types";
import { dubaiToday } from "@/lib/utils";
import { requirePermission } from "../lib/actor";
import { audit } from "../lib/audit";
import { sha256Hex } from "../lib/crypto";
import { prisma, TX_OPTIONS } from "../lib/db";
import { env } from "../lib/env";
import { isAppError, type AppError } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { log } from "../lib/logger";
import { readCurrentInrPerAed } from "../payments/exposure-limits";
import { QUOTE_TTL_MS, repeatsInstantLine, type MarginPolicy, type MarginService, type SupplierQuoteInput, type SupplierQuoteResult, type UnitDefinition } from "../quotes/contracts";
import { partialRefundStepsOn } from "../quotes/refund-steps-setting";
import { applySupplierLineRules } from "../quotes/supplier-line-rules";
import { marginService } from "../services/margin.service";
import { canonicalJson, chargedMinorFor, checkUnits, storedLineJson, supplierUnitsFor, type QuoteLineRecord } from "../services/quote.service";
import { READINESS_RULES_VERSION, readinessService, type ReadinessServiceImpl } from "../services/readiness.service";
import { PICKUP_HOTEL_REF, staffSupplierQuote, type StaffSupplierQuoteResult } from "../services/supplier-quote.service";
import { aedValueOf } from "./aed-value";
import { deskApprovalState, deskDraftOf, loadDeskFile, lockDeskFile, type DeskDb } from "./desk-access";
import { commonRefundSteps, deskTermsOf, diffDeskTerms, draftHashOf, readDeskQuote, type DeskTerms } from "./desk-commit";
import { readDeskLimits } from "./desk-limits";
import { deskRefusal, deskRefusalCode } from "./desk-refusal";
import { deskOfferVerdict, unitAgeBand, unitNeedsAges, type ApprovedMapping } from "./desk-search.service";
import type { DeskActor, DeskChangedField, DeskCheck, DeskDraft, DeskLimits, DeskLineDraft, DeskQuoteService, DeskRefusalCode } from "./contracts";
import { must } from "@/lib/invariant";

/**
 * The Desk's price check (plan 2.3 step 1, 2.8, 2.9, 2.12, 2.26).
 *
 * Order, cheapest first, so a booking that cannot be sold costs no supplier read:
 *
 *  1. The switch, the file and who may use it, the limits row.
 *  2. The draft against our own data: the option can be booked (`deskOfferVerdict`), date,
 *     time, guests, ages and pickup are complete, the website price is within the largest
 *     Desk sale.
 *  3. One fresh supplier read per line, from the staff class of the read budget, then the
 *     line rules the website's quote uses too (quotes/supplier-line-rules.ts).
 *  4. The fresh supplier cost against the cost limit, and the margin floor of the live policy.
 *  5. One staff quote per switched-on currency, all from that one read, and
 *     `desk_files.last_check`, under the desk-file lock. If the draft changed while the
 *     supplier was answering, nothing is written.
 *
 * AED must pass. Another currency that has no rate or is below the floor is left out.
 * The supplier cost is stored on the quote for the engine and the cost roles. It is never
 * in a result, a refusal, `last_check` or an audit row of this file, whoever asks.
 */

/** Answers that say no to this booking. They end the earlier price and are kept on the file. */
const STORED_REFUSALS: ReadonlySet<DeskRefusalCode> = new Set(["no_seats", "not_bookable", "over_desk_limit", "over_cost_limit", "below_floor", "fx_missing"]);

/** A refusal with a more exact text for staff than the one of its code. Never put a cost in it. */
function refuse(code: DeskRefusalCode, text?: string): AppError {
  const error = deskRefusal(code);
  if (text) error.message = text;
  return error;
}

export interface PricedCurrency {
  currency: Currency;
  totalMinor: bigint;
  lines: QuoteLineRecord[];
  check: DeskCheck;
  /** The supplier's cut-off. A payment link may not outlive it; it stays on the server. */
  cutoffUtc: string | null;
}

export interface SavePriceInput {
  actor: DeskActor;
  fileId: string;
  draftHash: string;
  now: Date;
  /** Set for a client's press on a payment link: the link's currency. `last_check` then stays as the agent left it. */
  link: Currency | null;
  outcome: { ok: true; priced: PricedCurrency[] } | { ok: false; code: DeskRefusalCode; text: string };
  /** Compare the AED quote with the baseline frozen at "Send for approval". */
  compare: boolean;
}

export interface DeskQuoteStore {
  /** The file, for someone who may act on it. */
  file(actor: DeskActor, fileId: string): Promise<DeskFile>;
  /** The file behind a payment link, with the link's stored amounts when the issuer has one open. */
  linkFile(issuer: DeskActor, fileId: string, currency: Currency): Promise<{ file: DeskFile; link: LinkAmounts | null }>;
  /** Whether "Send for approval" is waiting for an answer on this file. */
  requestOpen(file: DeskFile, now: Date): Promise<boolean>;
  /** Writes the quotes (or the refusal), `last_check` and the audit row in one transaction. Answers the changed fields when `compare`. */
  save(input: SavePriceInput): Promise<DeskChangedField[]>;
}

interface LinkAmounts {
  totalMinor: bigint;
  totalAedMinor: bigint;
}

export interface DeskQuoteDeps {
  enabled(): boolean;
  limits(): Promise<DeskLimits | null>;
  readiness: Pick<ReadinessServiceImpl, "assess">;
  supplierQuote(input: SupplierQuoteInput, staffReadsPerMinute: number): Promise<StaffSupplierQuoteResult>;
  margin: Pick<MarginService, "currentPolicy" | "evaluate">;
  /** The current rupees per dirham, or null when there is no usable rate. */
  inrPerAed(now: Date): Promise<string | null>;
  /** Whether a new price may promise partial refund steps (doc 32), read fresh. A failed read refuses the check for now. */
  partialRefundSteps(): Promise<boolean>;
  store: DeskQuoteStore;
  now(): Date;
}

/** A line that passed every rule our own data can decide. */
interface LocalLine {
  draft: DeskLineDraft;
  serviceDate: string;
  slotRef: string | null;
  pickup: { hotelRef: string } | null;
  productVersion: number | null;
  units: UnitDefinition[];
  mapping: ApprovedMapping;
  freeCancellationHours: number;
}

type SupplierYes = Extract<SupplierQuoteResult, { ok: true }>;
interface CheckedLine extends LocalLine {
  supplier: SupplierYes & { netUsdMinor: bigint };
  freeCancellationUntilUtc: string | null;
  nonRefundableAfterConfirm: boolean;
  refundSteps: RefundSteps | null;
}

interface CurrencyTotal {
  currency: Currency;
  totalMinor: bigint;
  totalAedMinor: bigint;
}

function supplierRefusal(reason: Extract<StaffSupplierQuoteResult, { ok: false }>["reason"], line: LocalLine): AppError {
  switch (reason) {
    case "read_budget":
      return refuse("read_budget");
    case "sold_out":
    case "closed":
      return refuse("no_seats");
    case "past_cutoff":
      return refuse("no_seats", "Too late to book this date or time. Choose another.");
    case "ticket_validity_ended":
      return refuse("no_seats", "The ticket is not valid on this date. Choose another.");
    case "invalid_slot":
      return line.slotRef ? refuse("no_seats", "This start time is not offered on that date. Choose another.") : refuse("draft_incomplete", "Choose a start time.");
    case "pickup_unavailable":
      return refuse("not_bookable", "The supplier does not collect from this hotel. Choose another hotel.");
    case "unit_rule_failed":
      return refuse("not_bookable", "The supplier does not take this group for this option. Change the guests.");
    case "on_request":
      return refuse("not_bookable", "The supplier confirms this one by hand. Use the manual form.");
    case "availability_unknown":
      return refuse("supplier_unavailable", "TravelDesk gave no clear answer for this date. Try again, or choose another date.");
    case "supplier_unavailable":
      return refuse("supplier_unavailable");
  }
}

export function createDeskQuoteService(deps: DeskQuoteDeps): DeskQuoteService {
  async function openLimits(): Promise<DeskLimits> {
    const limits = await deps.limits();
    if (!limits) throw deskRefusal("limits_missing");
    return limits;
  }

  /** Everything our own data can decide about one line. Makes no supplier call. */
  async function localLine(line: DeskLineDraft, partialSteps: boolean, now: Date): Promise<LocalLine> {
    const assessed = await deps.readiness.assess(line.productId);
    // One reading of the switch for the page's text and for the steps of this price.
    const verdict = deskOfferVerdict({ ...assessed, partialSteps }, line.variantId);
    if (!verdict.ok) throw refuse("not_bookable", verdict.reason);
    const { activity, variant, units, mapping } = verdict;
    if (mapping.mappingId !== line.mappingId) throw refuse("not_bookable", "The supplier offer behind this activity changed. Choose the activity again.");

    if (!line.serviceDate) throw refuse("draft_incomplete", "Choose a date.");
    if (line.serviceDate < dubaiToday(now)) throw refuse("no_seats", "This date has passed. Choose another.");
    // An open-dated ticket has no start time, whatever an earlier choice left in the draft.
    const slotRef = mapping.openDatedSellable === true ? null : line.slotRef;
    if (activity.timeSlots.length > 0 && !slotRef) throw refuse("draft_incomplete", "Choose a start time.");

    if (checkUnits(units, line.units)) throw refuse("draft_incomplete", "Check the number of guests for this option.");
    for (const u of units) {
      const n = Object.hasOwn(line.units, u.unitId) ? line.units[u.unitId] : 0;
      if (n === 0 || !unitNeedsAges(variant, u.unitId)) continue;
      const ages = line.ages && Object.hasOwn(line.ages, u.unitId) ? (line.ages[u.unitId] ?? []) : [];
      if (ages.length !== n) throw refuse("draft_incomplete", "Type the age of each child.");
      const band = unitAgeBand(variant, u.unitId);
      if (!band || ages.some((a) => a < band.min || a > band.max)) throw refuse("draft_incomplete", "One age does not fit its guest type. Check the guests.");
    }

    const pickupRequired = activity.pickupIncluded || mapping.pickupOffered === true;
    if (pickupRequired && !line.pickup) throw refuse("draft_incomplete", "Choose the pickup hotel.");
    if (!pickupRequired && line.pickup) throw refuse("draft_incomplete", "This option has no hotel pickup. Remove the hotel.");
    if (line.pickup && !PICKUP_HOTEL_REF.test(line.pickup.hotelRef)) throw refuse("draft_incomplete", "Choose the pickup hotel from the list.");

    return {
      draft: line,
      serviceDate: line.serviceDate,
      slotRef,
      pickup: line.pickup ? { hotelRef: line.pickup.hotelRef } : null,
      productVersion: assessed.productVersion ?? null,
      units,
      mapping,
      freeCancellationHours: activity.freeCancellationHours,
    };
  }

  const chargedFor = (l: LocalLine, currency: Currency) => chargedMinorFor(l.units, l.draft.units, currency);

  /** The website price in one currency with its AED value, against the largest Desk sale. */
  async function totalIn(currency: Currency, locals: LocalLine[], limits: DeskLimits, link: LinkAmounts | null, now: Date): Promise<CurrencyTotal> {
    const sum = (c: Currency) => locals.reduce((s, l) => s + chargedFor(l, c), 0n);
    const totalMinor = sum(currency);
    let totalAedMinor: bigint;
    if (link && link.totalMinor === totalMinor) {
      // The AED value was fixed when the link was made: a moving rate does not change it (plan 2.26).
      totalAedMinor = link.totalAedMinor;
    } else {
      const value = aedValueOf({ currency, totalMinor, authoredAedMinor: sum("AED"), inrPerAed: currency === "INR" ? await deps.inrPerAed(now) : null });
      if (!value.ok) throw deskRefusal("fx_missing");
      totalAedMinor = value.aedMinor;
    }
    if (totalAedMinor > BigInt(limits.maxOrderSellAedMinor)) throw deskRefusal("over_desk_limit");
    return { currency, totalMinor, totalAedMinor };
  }

  /** One fresh supplier read for a line. */
  async function readSupplier(l: LocalLine, limits: DeskLimits): Promise<SupplierYes> {
    let result: StaffSupplierQuoteResult;
    try {
      result = await deps.supplierQuote(
        {
          mappingId: l.mapping.mappingId,
          serviceDate: l.serviceDate,
          slotRef: l.slotRef,
          ...(l.mapping.dateOnlySellable === true ? { dateOnly: true } : {}),
          supplierUnits: supplierUnitsFor(l.units, l.draft.units),
          pickup: l.pickup,
        },
        limits.staffReadsPerMinute,
      );
    } catch {
      throw deskRefusal("supplier_unavailable");
    }
    if (!result.ok) throw supplierRefusal(result.reason, l);
    return result;
  }

  /**
   * The switch for partial refund steps. An unread setting says nothing about the booking, so the
   * check ends in "try again": a price without the steps would close a client's link and undo an
   * approval that were given with them.
   */
  async function partialStepsOn(): Promise<boolean> {
    try {
      return await deps.partialRefundSteps();
    } catch (error) {
      log.warn("desk_quote.partial_steps_unreadable", { error });
      throw refuse("supplier_unavailable", "We could not read the refund setting. Try again in a minute.");
    }
  }

  function checkedLine(l: LocalLine, supplier: SupplierYes, partialSteps: boolean, now: Date): CheckedLine {
    const seats = l.units.reduce((n, u) => n + (u.seatConsuming && Object.hasOwn(l.draft.units, u.unitId) ? (l.draft.units[u.unitId] ?? 0) : 0), 0);
    const verdict = applySupplierLineRules({ supplier, seats, serviceDate: l.serviceDate, freeCancellationHours: l.freeCancellationHours, partialSteps, hasPickup: l.pickup !== null, now });
    if (!verdict.ok) {
      // The website's quote re-runs the product's readiness on changed terms; the Desk only refuses (plan 2.9).
      if (verdict.reason === "policy_exceeds_supplier") throw refuse("not_bookable", "The supplier's cancellation terms changed. They need a review first.");
      throw supplierRefusal(verdict.reason, l);
    }
    // The engine books only a line with both figures (engine-saga.service.ts); without them a paid order could not be sent.
    const { netUsdMinor } = supplier;
    if (supplier.netAedMinor <= 0n || netUsdMinor === null || netUsdMinor <= 0n) {
      throw refuse("supplier_unavailable", "TravelDesk gave no full price for this. Try again later.");
    }
    return { ...l, supplier: { ...supplier, netUsdMinor }, freeCancellationUntilUtc: verdict.freeCancellationUntilUtc, nonRefundableAfterConfirm: verdict.nonRefundableAfterConfirm, refundSteps: verdict.refundSteps };
  }

  async function currentPolicy(): Promise<MarginPolicy> {
    try {
      return await deps.margin.currentPolicy();
    } catch (error) {
      if (isAppError(error) && error.code === "NOT_CONFIGURED") throw refuse("limits_missing", "The margin policy is not set. Tell an admin.");
      throw error;
    }
  }

  /** The stored lines and the check of one currency. Every line must meet the floor by itself. */
  async function priceIn(total: CurrencyTotal, checked: CheckedLine[], policy: MarginPolicy, draftHash: string, now: Date): Promise<PricedCurrency> {
    const { currency } = total;
    const lines: QuoteLineRecord[] = [];
    for (const [index, c] of checked.entries()) {
      const chargedMinor = chargedFor(c, currency);
      const m = await deps.margin.evaluate({ chargedMinor, currency, supplierNetAedMinor: c.supplier.netAedMinor, policy });
      if (!m.ok) {
        if (m.reason === "fx_input_missing") throw deskRefusal("fx_missing");
        if (m.reason === "cost_inputs_missing") throw refuse("limits_missing", "The card fee settings are missing. Tell an admin.");
        throw deskRefusal("below_floor");
      }
      // The shape of the website's stored line, which intake and the invoice read (quote.service.ts, engine-saga.service.ts).
      lines.push({
        index,
        productId: c.draft.productId,
        productVersion: c.productVersion,
        variantId: c.draft.variantId,
        mappingId: c.mapping.mappingId,
        approvedOfferHash: c.mapping.approvedOfferHash,
        supplierEnvironment: c.mapping.environment ?? null,
        supplierAccountId: c.mapping.accountId ?? null,
        couponVersion: null,
        readinessRulesVersion: READINESS_RULES_VERSION,
        serviceDate: c.serviceDate,
        slotRef: c.supplier.slotRef ?? c.slotRef,
        units: Object.fromEntries(Object.entries(c.draft.units).filter(([, n]) => n > 0)),
        unitDefinitions: c.units.filter((u) => Object.hasOwn(c.draft.units, u.unitId) && (c.draft.units[u.unitId] ?? 0) > 0),
        addonIds: [],
        pickup: c.pickup ? { hotelRef: c.pickup.hotelRef, hotelName: c.supplier.pickupHotelName ?? null } : null,
        chargedMinor,
        discountAllocMinor: 0n,
        taxAllocMinor: 0n,
        supplierNetAedMinor: c.supplier.netAedMinor,
        supplierNetUsdMinor: c.supplier.netUsdMinor,
        supplierCheckedAt: c.supplier.checkedAt,
        margin: m.snapshot,
        freeCancellationUntilUtc: c.freeCancellationUntilUtc,
        nonRefundableAfterConfirm: c.nonRefundableAfterConfirm,
        ...(c.refundSteps ? { refundSteps: c.refundSteps } : {}),
        ticketValidUntil: c.supplier.ticketValidUntil ?? null,
        ...(c.supplier.openDatedTicket === true ? { openDatedTicket: true } : {}),
        ...(c.supplier.externalConfirmation === true ? { externalConfirmation: true } : {}),
        ...(c.supplier.availabilitySlot ? { availabilitySlot: { ...c.supplier.availabilitySlot } } : {}),
      });
    }

    const cutoffs = checked.flatMap((c) => (c.supplier.cutoffUtc ? [Date.parse(c.supplier.cutoffUtc)] : [])).filter((t) => !Number.isNaN(t));
    const seats = checked.flatMap((c) => (c.supplier.capacity !== "unlimited" && c.supplier.seatsLeft !== null ? [c.supplier.seatsLeft] : []));
    // With several lines the first refund deadline to pass is the one to state; one line without a refund means none.
    const deadlines = checked.map((c) => c.freeCancellationUntilUtc);
    const freeCancellationUntil = deadlines.every((d) => d !== null) ? ((deadlines as string[]).sort()[0] ?? null) : null;
    // Steps that differ between the lines are left out: one sentence cannot state them, and a wrong one promises too much.
    const refundSteps = commonRefundSteps(checked.map((c) => c.refundSteps));
    const hashes = checked.map((c) => (c.refundSteps ? sha256Hex(canonicalJson({ offer: c.mapping.approvedOfferHash, refundSteps: c.refundSteps })) : c.mapping.approvedOfferHash));
    return {
      currency,
      totalMinor: total.totalMinor,
      lines,
      check: {
        quoteId: uuidv7(),
        draftHash,
        currency,
        totalMinor: Number(total.totalMinor),
        totalAedMinor: Number(total.totalAedMinor),
        seatsLeft: seats.length ? Math.min(...seats) : null,
        slotLabel: /(?:^|@)(\d{2}:\d{2})$/.exec(lines[0]?.slotRef ?? "")?.[1] ?? null,
        termsHash: hashes.length === 1 ? must(hashes[0], "Desk quote: no offer hash") : sha256Hex(hashes.join("|")),
        freeCancellationUntil,
        // Also when each line has a refund but nothing can be said for all of them: the strictest reading.
        nonRefundableAfterConfirm: checked.some((c) => c.nonRefundableAfterConfirm) || (freeCancellationUntil === null && !refundSteps),
        ...(refundSteps ? { refundSteps } : {}),
        withinPolicy: true,
        checkedAt: now.toISOString(),
        // Ten minutes, and never past the supplier's cut-off.
        expiresAt: new Date(Math.min(now.getTime() + QUOTE_TTL_MS, ...cutoffs)).toISOString(),
      },
      cutoffUtc: cutoffs.length ? new Date(Math.min(...cutoffs)).toISOString() : null,
    };
  }

  /** `currencies[0]` must pass. The others are left out when they cannot be sold. */
  async function priceDraft(draft: DeskDraft, draftHash: string, currencies: Currency[], limits: DeskLimits, link: LinkAmounts | null): Promise<PricedCurrency[]> {
    const startedAt = deps.now();
    if (draft.lines.length === 0) throw refuse("draft_incomplete", "Choose an activity.");
    if (draft.lines.length > limits.maxItemsPerOrder) throw refuse("over_desk_limit", "Too many activities for one payment. Use the manual form.");
    const partialSteps = await partialStepsOn();
    const locals: LocalLine[] = [];
    for (const line of draft.lines) locals.push(await localLine(line, partialSteps, startedAt));
    if (repeatsInstantLine(locals.map((l) => ({ productId: l.draft.productId, variantId: l.draft.variantId, serviceDate: l.serviceDate, slotRef: l.slotRef })))) {
      throw refuse("draft_incomplete", "The same activity is in the booking twice.");
    }

    /** Runs a step for each currency; a currency after the first that is refused is dropped. */
    async function each<A, B>(items: A[], step: (item: A) => Promise<B>): Promise<B[]> {
      const out: B[] = [];
      for (const [i, item] of items.entries()) {
        try {
          out.push(await step(item));
        } catch (error) {
          if (i === 0 || deskRefusalCode(error) === null) throw error;
        }
      }
      return out;
    }

    const totals = await each(currencies, (c) => totalIn(c, locals, limits, link, startedAt));
    const policy = await currentPolicy();

    // Only now, with every local rule passed, the supplier is asked: once per line, whatever the number of currencies.
    const answers: SupplierYes[] = [];
    for (const l of locals) answers.push(await readSupplier(l, limits));
    // The clock after the reads: a slow answer never lengthens a price or hides a cut-off.
    const now = deps.now();
    const checked = locals.map((l, i) => checkedLine(l, must(answers[i], "Desk quote: a line has no supplier answer"), partialSteps, now));
    const netMinor = checked.reduce((s, c) => s + c.supplier.netAedMinor, 0n);
    if (netMinor > BigInt(limits.maxNetPerBookingMinor)) throw deskRefusal("over_cost_limit");
    return each(totals, (t) => priceIn(t, checked, policy, draftHash, now));
  }

  async function run(input: { actor: DeskActor; file: DeskFile; limits: DeskLimits; currencies: Currency[]; link: { amounts: LinkAmounts | null; currency: Currency } | null; compare: boolean }) {
    const { actor, file, limits, currencies, link, compare } = input;
    const draft = deskDraftOf(file);
    const draftHash = draftHashOf(draft);
    const save = (outcome: SavePriceInput["outcome"]) =>
      deps.store.save({ actor, fileId: file.inquiryId, draftHash, now: deps.now(), link: link?.currency ?? null, outcome, compare: compare && outcome.ok });

    let priced: PricedCurrency[];
    try {
      priced = await priceDraft(draft, draftHash, currencies, limits, link?.amounts ?? null);
    } catch (error) {
      const code = deskRefusalCode(error);
      // A busy or silent supplier says nothing about this booking: the last price keeps its own life.
      if (code && STORED_REFUSALS.has(code)) await save({ ok: false, code, text: (error as AppError).message });
      throw error;
    }
    const changes = await save({ ok: true, priced });
    return { check: must(priced[0], "Desk quote: no currency was priced").check, changes };
  }

  /** AED first: it is the price at the desk and the one that must pass. */
  const deskCurrencies = (limits: DeskLimits): Currency[] => ["AED", ...limits.linkCurrencies.filter((c) => c !== "AED")];

  return {
    async price(actor, fileId) {
      requirePermission(actor, "desk.use");
      if (!deps.enabled()) throw deskRefusal("desk_off");
      const file = await deps.store.file(actor, fileId);
      const limits = await openLimits();
      return (await run({ actor, file, limits, currencies: deskCurrencies(limits), link: null, compare: false })).check;
    },

    async refreshForApproval(actor, fileId) {
      requirePermission(actor, "desk.approve");
      if (!deps.enabled()) throw deskRefusal("desk_off");
      const file = await deps.store.file(actor, fileId);
      // Without an open request there is nothing to compare with, so no read is spent.
      if (!file.approvalBaseline || !(await deps.store.requestOpen(file, deps.now()))) throw deskRefusal("approval_ended");
      const limits = await openLimits();
      return run({ actor, file, limits, currencies: deskCurrencies(limits), link: null, compare: true });
    },

    async priceForLink(issuer, fileId, currency) {
      // The client's press sells in the issuer's name, so the issuer must still be allowed to sell.
      requirePermission(issuer, "desk.commit");
      if (!deps.enabled()) throw deskRefusal("desk_off");
      const { file, link } = await deps.store.linkFile(issuer, fileId, currency);
      const limits = await openLimits();
      if (!limits.linkCurrencies.includes(currency)) throw deskRefusal("currency_off");
      return (await run({ actor: issuer, file, limits, currencies: [currency], link: { amounts: link, currency }, compare: false })).check;
    },
  };
}

/* ---------------------------------------------------------------------------
 * Database
 * ------------------------------------------------------------------------ */

/**
 * The file for a press on a link. The open link is the issuer's right to sell on it: it
 * stays theirs when the booking is handed to a colleague. Without one the usual rule holds.
 */
async function linkFile(db: DeskDb, issuer: DeskActor, fileId: string, currency: Currency) {
  const link = await db.deskPayLink.findFirst({
    where: { inquiryId: fileId, issuedBy: issuer.id, currency, closedAt: null },
    orderBy: { issuedAt: "desc" },
    select: { totalMinor: true, totalAedMinor: true },
  });
  if (!link) return { file: await loadDeskFile(db, issuer, fileId, "act"), link: null };
  const file = await db.deskFile.findUnique({ where: { inquiryId: fileId } });
  if (!file) throw deskRefusal("file_not_found");
  return { file, link };
}

export const prismaDeskQuoteStore: DeskQuoteStore = {
  file: (actor, fileId) => loadDeskFile(prisma, actor, fileId, "act"),
  linkFile: (issuer, fileId, currency) => linkFile(prisma, issuer, fileId, currency),
  requestOpen: async (file, now) => (await deskApprovalState(prisma, file, now)).requestOpen,

  save({ actor, fileId, draftHash, now, link, outcome, compare }) {
    return prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      // Read again under the lock: a handover or an edit may have happened while the supplier answered.
      const file = link ? (await linkFile(tx, actor, fileId, link)).file : await loadDeskFile(tx, actor, fileId, "act");
      const draft = deskDraftOf(file);
      if (draftHashOf(draft) !== draftHash) throw deskRefusal("quote_mismatch");

      // One live price per booking, whoever asked for the last one.
      await tx.quote.updateMany({
        where: { ownerKind: "staff", status: "active", request: { path: ["deskFileId"], equals: file.inquiryId } },
        data: { status: "superseded" },
      });

      const via = link ? { via: "pay_link" } : {};
      const entity = { type: "desk_file", id: file.inquiryId };
      if (!outcome.ok) {
        if (!link) await tx.deskFile.update({ where: { inquiryId: file.inquiryId }, data: { lastCheck: { refusal: { code: outcome.code, text: outcome.text, at: now.toISOString() } } } });
        await audit(actor, "desk.price_refused", entity, { after: { code: outcome.code, draftHash, ...via } }, tx);
        return [];
      }

      for (const p of outcome.priced) {
        const request = { deskFileId: file.inquiryId, draftHash, lines: draft.lines, currency: p.currency, couponCode: null };
        await tx.quote.create({
          data: {
            id: p.check.quoteId,
            fingerprint: sha256Hex(canonicalJson({ owner: `staff:${actor.id}`, request })),
            ownerKind: "staff",
            staffUserId: actor.id,
            currency: p.currency,
            totalMinor: p.totalMinor,
            lines: p.lines.map(storedLineJson) as unknown as Prisma.InputJsonValue,
            request: request as unknown as Prisma.InputJsonValue,
            status: "active",
            createdAt: new Date(p.check.checkedAt),
            expiresAt: new Date(p.check.expiresAt),
          },
        });
      }
      if (!link) {
        const lastCheck = Object.fromEntries(outcome.priced.map((p) => [p.currency, { ...p.check, cutoffUtc: p.cutoffUtc }]));
        await tx.deskFile.update({ where: { inquiryId: file.inquiryId }, data: { lastCheck: lastCheck as unknown as Prisma.InputJsonValue } });
      }
      const quotes = outcome.priced.map((p) => ({ quoteId: p.check.quoteId, currency: p.currency, totalMinor: p.check.totalMinor, totalAedMinor: p.check.totalAedMinor }));
      await audit(actor, "desk.price_checked", entity, { after: { quotes, draftHash, ...via } }, tx);

      if (!compare) return [];
      // Always against the baseline frozen at "Send for approval", never the last refresh: a reload cannot hide a change.
      if (!file.approvalBaseline || !(await deskApprovalState(tx, file, now)).requestOpen) throw deskRefusal("approval_ended");
      // The agent sees who is looking at the request (2.8).
      await tx.deskFile.update({ where: { inquiryId: file.inquiryId }, data: { approvalOpenedBy: actor.id } });
      const facts = await readDeskQuote(tx, must(outcome.priced[0], "Desk quote: no currency was priced").check.quoteId);
      if (!facts) throw deskRefusal("quote_mismatch");
      return diffDeskTerms(file.approvalBaseline as unknown as DeskTerms, deskTermsOf(facts));
    }, TX_OPTIONS);
  },
};

export const deskQuoteService: DeskQuoteService = createDeskQuoteService({
  enabled: () => env().STAFF_DESK_ENABLED,
  // Straight from the database on every check: a lowered limit counts at once.
  limits: () => readDeskLimits(),
  readiness: readinessService,
  supplierQuote: staffSupplierQuote,
  margin: marginService,
  inrPerAed: readCurrentInrPerAed,
  partialRefundSteps: () => partialRefundStepsOn(),
  store: prismaDeskQuoteStore,
  now: () => new Date(),
});
