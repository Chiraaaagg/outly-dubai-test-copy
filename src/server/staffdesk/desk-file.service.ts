import "server-only";
import { Prisma, type DeskFile } from "@prisma/client";
import { dubaiToday } from "@/lib/utils";
import { GUEST_NAME_LATIN_MESSAGE, supplierGuestName } from "@/lib/guest-name";
import type { InquiryStatus, PaxCount } from "@/lib/types";
import { requirePermission } from "../lib/actor";
import { audit, auditFieldChanges } from "../lib/audit";
import { prisma, TX_OPTIONS, type Tx } from "../lib/db";
import { env } from "../lib/env";
import { Errors } from "../lib/errors";
import { uuidv7 } from "../lib/ids";
import { moneyToMinor } from "../lib/money";
import { enforceRateLimit } from "../lib/rate-limit";
import { enqueueCrmSync } from "../crm/crm.outbox";
import { OPEN_STATUSES, TERMINAL } from "../domain/inquiry-state";
import { maskPhone, normalisePhone } from "../domain/phone";
import { cleanText } from "../domain/spam";
import { cancelRequested } from "../payments/staff-authorisation";
import type { UnitDefinition } from "../quotes/contracts";
import { recordConsent } from "../repositories/consent.repo";
import { inquiryRepo } from "../repositories/inquiry.repo";
import { catalogService } from "../services/catalog.service";
import type { DeskActor, DeskCheck, DeskDraft, DeskFileService, DeskLead, DeskLineDraft } from "./contracts";
import { deskDraftOf, isFileId, loadDeskFile, lockDeskFile } from "./desk-access";
import { draftHashOf, freeEndedLink, paidOrderRefusal } from "./desk-commit";
import { deskRefusal } from "./desk-refusal";
import { must } from "@/lib/invariant";

/**
 * The booking file (doc 31 §2.8): start one for a client, open an existing lead as one,
 * change the client or the draft, and hand the booking to the manual process.
 *
 * There is one way to start, for every client: a name and a phone, an email if they have
 * one. The file is a lead like any other, so the CRM and the reports see it. What a
 * website inquiry does after that is left out on purpose: no spam check, no response
 * clock, no routing, and no automatic message, because a person is already serving them.
 *
 * Every write takes the desk-file lock first and queues the CRM last, in its own
 * savepoint, so a CRM problem never loses a booking.
 */

/** Stored with the consent row. Change it together with the privacy line under the New booking form. */
export const DESK_PRIVACY_TEXT_VERSION = "desk-2026-12";

const SEARCH_LIMIT = 10;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FILE = (fileId: string) => ({ type: "desk_file", id: fileId });

/* ------------------------------------------------------------------ client */

interface Client {
  name: string;
  phoneE164: string;
  countryCode: string;
  email: string | null;
}

/** The client's own spelling is stored; it must have a form TravelDesk accepts, or the booking would fail after payment. */
function clientOf(input: { name: string; phoneE164: string; email?: string }): Client {
  const name = cleanText(input.name, 120);
  if (!name || name.length < 2) throw Errors.validation({ name: "Enter the client's name" });
  if (!supplierGuestName(name)) throw Errors.validation({ name: GUEST_NAME_LATIN_MESSAGE });
  const phone = normalisePhone(input.phoneE164, "+971");
  if (!phone.valid) throw Errors.validation({ phoneE164: phone.reason ?? "Check the phone number" });
  const email = input.email?.trim().toLowerCase() || null;
  if (email && (email.length > 254 || !EMAIL.test(email))) throw Errors.validation({ email: "Check the email address" });
  return { name, phoneE164: phone.e164, countryCode: phone.countryCode, email };
}

/**
 * Nobody asked the client about automatic messages, so the answer stored is "not granted".
 * A client who already answered on the website keeps that answer: the newest row counts,
 * and a visit to the Desk is not a withdrawal.
 */
async function recordDeskConsent(tx: Tx, phoneE164: string): Promise<void> {
  const answered = await tx.consent.findFirst({ where: { phoneE164, channel: "whatsapp", purpose: "transactional" }, select: { id: true } });
  if (answered) return;
  await recordConsent({ phoneE164, channel: "whatsapp", purpose: "transactional", granted: false, source: "agent", evidence: { textVersion: DESK_PRIVACY_TEXT_VERSION } }, tx);
}

/* ------------------------------------------------------------------- money */

export interface DeskMoney {
  /** The link that can still take money. */
  link: { id: string } | null;
  /** The order that took, or may still take, money. Failed, cancelled and refunded ones do not count. */
  order: { id: string; status: string } | null;
}

/** What is in flight for this file. Closes an ended link row on the way. Call under `lockDeskFile`. */
export async function deskMoney(tx: Tx, fileId: string, now: Date): Promise<DeskMoney> {
  const link = await freeEndedLink(tx, fileId, now);
  const { order } = await inquiryRepo.deskSale(fileId, tx);
  return { link, order };
}

/** For a change to the booking: refused while a payment or link is open, and after the client has paid. */
export function refuseWhileMoneyIsOpen(money: DeskMoney): void {
  if (money.link || money.order?.status === "pending_payment") throw deskRefusal("draft_locked");
  if (money.order) throw deskRefusal(paidOrderRefusal(money.order.status));
}

/** Clears an approval request and its review. Who asked stays on the file: they may still open it. */
export const NO_REQUEST = {
  approvalBaseline: Prisma.DbNull,
  approvalRequestedAt: null,
  approvalOpenedBy: null,
  changeReviewedQuoteId: null,
  changeReviewedBy: null,
  changeReviewedAt: null,
} satisfies Prisma.DeskFileUncheckedUpdateInput;

/** Withdraws the approvals that could still be used. Answers how many. */
export async function endApprovals(tx: Tx, actor: DeskActor, fileId: string, now: Date): Promise<number> {
  const ended = await tx.deskSaleApproval.updateMany({
    where: { inquiryId: fileId, usedOrderId: null, usedPayLinkId: null, withdrawnAt: null, expiresAt: { gt: now } },
    data: { withdrawnAt: now, withdrawnBy: actor.id },
  });
  return ended.count;
}

export function refuseInManualProcess(file: Pick<DeskFile, "movedToManualAt">): void {
  if (file.movedToManualAt) throw Errors.conflict("This booking is in the manual process. Change it there.");
}

/* ---------------------------------------------------------------- products */

interface ProductVariant {
  id: string;
  soldOut?: boolean;
  units?: UnitDefinition[];
}

function variantsOf(content: unknown): ProductVariant[] {
  const list = (content as { variants?: unknown } | null)?.variants;
  return Array.isArray(list) ? (list as ProductVariant[]).filter((v) => typeof v?.id === "string") : [];
}

function kindOf(u: UnitDefinition): "adult" | "child" | "infant" {
  return u.supplierUnit === "child" || u.supplierUnit === "infant" ? u.supplierUnit : "adult";
}

/** Guests by supplier unit; anything else counts as an adult, as at checkout. */
function paxOf(defs: UnitDefinition[], units: Record<string, number>): PaxCount {
  const pax: PaxCount = { adult: 0, child: 0, infant: 0, senior: 0 };
  for (const u of defs) pax[kindOf(u)] += units[u.unitId] ?? 0;
  return pax;
}

/** The lead's guests on the option's units: the first unit of each kind. Staff correct it on the screen. */
function unitsFor(defs: UnitDefinition[], raw: unknown): Record<string, number> {
  const pax = (raw ?? {}) as Partial<PaxCount>;
  const units: Record<string, number> = {};
  const put = (kind: "adult" | "child" | "infant", n: number) => {
    const unit = defs.find((u) => u.per === "person" && kindOf(u) === kind);
    if (unit && n > 0) units[unit.unitId] = n;
  };
  put("adult", (pax.adult ?? 0) + (pax.senior ?? 0));
  put("child", pax.child ?? 0);
  put("infant", pax.infant ?? 0);
  // A private car or a table is one per booking.
  const booking = defs.find((u) => u.per === "booking");
  if (booking && !Object.keys(units).length) units[booking.unitId] = 1;
  return units;
}

/**
 * The first item of a lead that the Desk may be able to book, as a draft line. The start
 * time and the hotel are left for staff: the lead holds words, a booking needs TravelDesk's
 * own references. Nothing usable gives an empty draft, never an error.
 */
async function draftFromLead(tx: Tx, inquiryId: string): Promise<DeskDraft> {
  const items = await tx.inquiryItem.findMany({
    where: { inquiryId, productId: { not: null }, product: { is: { deletedAt: null, status: "published" } } },
    orderBy: { sortOrder: "asc" },
    select: {
      productId: true,
      variantCode: true,
      serviceDate: true,
      pax: true,
      product: { select: { content: true, mappings: { where: { isActive: true }, select: { id: true, variantCode: true, supplier: { select: { adapter: true } } } } } },
    },
  });
  for (const item of items) {
    if (!item.product || !item.productId) continue;
    const variants = variantsOf(item.product.content).filter((v) => v.soldOut !== true);
    const variant = item.variantCode ? variants.find((v) => v.id === item.variantCode) : variants.length === 1 ? variants[0] : undefined;
    if (!variant) continue;
    const mappings = item.product.mappings.filter((m) => m.supplier.adapter !== "manual");
    const mapping = mappings.find((m) => m.variantCode === variant.id) ?? (variants.length === 1 ? mappings.find((m) => m.variantCode === null) : undefined);
    if (!mapping) continue;
    const date = item.serviceDate?.toISOString().slice(0, 10) ?? null;
    return {
      lines: [
        {
          productId: item.productId,
          variantId: variant.id,
          mappingId: mapping.id,
          serviceDate: date && date >= dubaiToday() ? date : null,
          slotRef: null,
          units: unitsFor(variant.units ?? [], item.pax),
          pickup: null,
        },
      ],
    };
  }
  return { lines: [] };
}

/* ---------------------------------------------------------- manual process */

type ManualItem = Omit<Prisma.InquiryItemUncheckedCreateInput, "id" | "inquiryId" | "sortOrder" | "addons" | "availabilityNote">;

/** The check of this draft in one currency, or null when none was made, it said no, or it belongs to an older draft. */
function checkOf(file: Pick<DeskFile, "lastCheck">, currency: "AED" | "INR", draftHash: string): DeskCheck | null {
  const check = (file.lastCheck as Record<string, DeskCheck | undefined> | null)?.[currency];
  return check && check.draftHash === draftHash ? check : null;
}

/**
 * The draft line as an item of the lead, ready for the conversion form: the website price
 * is the confirmed price (the last check's when there is one), so nothing is typed again.
 */
async function manualItem(line: DeskLineDraft, file: Pick<DeskFile, "lastCheck">, draftHash: string): Promise<ManualItem> {
  const product = await prisma.product.findFirst({ where: { id: line.productId, deletedAt: null }, select: { slug: true, content: true } });
  const variant = variantsOf(product?.content).find((v) => v.id === line.variantId);
  if (!product || !variant) throw deskRefusal("not_bookable");
  const defs = variant.units ?? [];
  const pax = paxOf(defs, line.units);
  if (!line.serviceDate || pax.adult + pax.child + pax.infant === 0) throw deskRefusal("draft_incomplete");

  const none = { inr: 0, aed: 0 };
  const time = /@(\d{2}:\d{2})$/.exec(line.slotRef ?? "")?.[1];
  // Prices and snapshots come from the server's own record, as for a website inquiry (PRD-5).
  const pricedItems = await catalogService.priceCartItems([
    {
      id: line.productId,
      kind: "activity",
      slug: product.slug,
      title: "",
      image: "",
      date: line.serviceDate,
      time: time ?? "",
      variantId: line.variantId,
      pax,
      addOnIds: [],
      unit: none,
      total: none,
      confirmation: "manual",
      fulfilmentMode: "inquiry",
      freeCancellationHours: 0,
      durationMinutes: 0,
    },
  ]);
  const priced = must(pricedItems[0], "Desk file: the item was not priced");
  const website = defs.reduce(
    (sum, u) => {
      const price = moneyToMinor(u.price);
      const n = BigInt(line.units[u.unitId] ?? 0);
      return { inr: sum.inr + price.inr * n, aed: sum.aed + price.aed * n };
    },
    { inr: 0n, aed: 0n },
  );
  const aed = checkOf(file, "AED", draftHash);
  const inr = checkOf(file, "INR", draftHash);
  return {
    productId: line.productId,
    variantCode: line.variantId,
    serviceDate: new Date(`${line.serviceDate}T00:00:00Z`),
    timeslot: time ?? null,
    pax: pax as unknown as Prisma.InputJsonValue,
    titleSnapshot: priced.snapshot.title,
    tierSnapshot: priced.tier,
    slugSnapshot: product.slug,
    kindSnapshot: "activity",
    imageSnapshot: priced.snapshot.image,
    variantNameSnapshot: priced.snapshot.variantName,
    confirmationSnapshot: priced.snapshot.confirmation,
    fulfilmentModeSnapshot: priced.fulfilmentMode,
    freeCancellationHoursSnapshot: priced.snapshot.freeCancellationHours,
    durationMinutesSnapshot: priced.snapshot.durationMinutes,
    inclusionsSnapshot: priced.inclusions,
    cancellationPolicySnapshot: priced.cancellationPolicy as Prisma.InputJsonValue,
    indicativeUnitInr: priced.unitMinor.inr,
    indicativeUnitAed: priced.unitMinor.aed,
    indicativeTotalInr: website.inr,
    indicativeTotalAed: website.aed,
    confirmedTotalInr: inr ? BigInt(inr.totalMinor) : website.inr,
    confirmedTotalAed: aed ? BigInt(aed.totalMinor) : website.aed,
    availabilityCheckedAt: aed ? new Date(aed.checkedAt) : null,
  };
}

/** Writes the draft's item once: a lead's own item for the same option is brought up to date instead of doubled. */
async function writeManualItem(tx: Tx, inquiryId: string, item: ManualItem): Promise<string> {
  const same = await tx.inquiryItem.findFirst({ where: { inquiryId, productId: item.productId, variantCode: item.variantCode }, orderBy: { sortOrder: "asc" }, select: { id: true, addons: true } });
  if (same) {
    const addons = Array.isArray(same.addons) ? same.addons.length : 0;
    await tx.inquiryItem.update({
      where: { id: same.id },
      // The Desk price covers no add-ons, so they leave the item and the note says so.
      data: { ...item, addons: [], ...(addons ? { availabilityNote: `Add-ons chosen on the website (${addons}) are not in this price.` } : {}) },
    });
    return same.id;
  }
  const last = await tx.inquiryItem.aggregate({ where: { inquiryId }, _max: { sortOrder: true } });
  const id = uuidv7();
  await tx.inquiryItem.create({ data: { ...item, id, inquiryId, addons: [], sortOrder: (last._max.sortOrder ?? -1) + 1 } });
  return id;
}

/** The legal steps to `quoted`, which the conversion form needs. A lead that is further along stays there. */
const STEPS_TO_QUOTED: Partial<Record<InquiryStatus, InquiryStatus[]>> = { new: ["contacted", "quoted"], assigned: ["contacted", "quoted"], contacted: ["quoted"] };

/* ------------------------------------------------------------------- leads */

/** Plain words: someone at the Desk reads this beside the client. */
function leadNote(row: { createdAt: Date; status: string; deskFile: { inquiryId: string } | null }): string {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", day: "numeric", month: "short" }).format(row.createdAt);
  return row.deskFile ? `Booking from ${day}` : `Open lead from ${day}`;
}

const LEAD_SELECT = { id: true, reference: true, leadName: true, leadPhone: true, status: true, createdAt: true, deskFile: { select: { inquiryId: true } } } satisfies Prisma.InquirySelect;

function toLead(row: Prisma.InquiryGetPayload<{ select: typeof LEAD_SELECT }>): DeskLead {
  return { id: row.id, reference: row.reference, name: row.leadName, phoneMasked: maskPhone(row.leadPhone), note: leadNote(row), deskFile: row.deskFile !== null };
}

/** New files only. A booking already started, and above all a paid one, can always be finished. */
function requireDeskOn(): void {
  if (env().STAFF_DESK_ENABLED !== true) throw deskRefusal("desk_off");
}

/** Lookups answer with names and masked contacts: enough for a busy desk that searches while typing, not for a harvest. */
const LOOKUPS_PER_MINUTE = 60;
const limitLookups = (actor: DeskActor) => enforceRateLimit({ key: `desk.lookup:${actor.id}`, limit: LOOKUPS_PER_MINUTE, windowSeconds: 60 });

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/* ----------------------------------------------------------------- service */

export const deskFileService: DeskFileService = {
  async create(actor, input) {
    requirePermission(actor, "desk.use");
    requireDeskOn();
    const client = clientOf(input);
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length < 8 || idempotencyKey.length > 100) throw Errors.validation({ idempotencyKey: "Reload the page and try again" });

    const sameKey = { createdBy_idempotencyKey: { createdBy: actor.id, idempotencyKey } };
    const existing = await prisma.deskFile.findUnique({ where: sameKey, select: { inquiryId: true } });
    if (existing) return { fileId: existing.inquiryId };
    // The file shows how often a number booked, so a new number is a lookup too.
    await limitLookups(actor);

    const fileId = uuidv7();
    const now = new Date();
    try {
      await prisma.$transaction(async (tx) => {
        const reference = await inquiryRepo.nextReference(tx);
        await tx.inquiry.create({
          data: {
            id: fileId,
            reference,
            status: "assigned",
            source: "agent_created",
            leadName: client.name,
            leadPhone: client.phoneE164,
            leadEmail: client.email,
            countryCode: client.countryCode,
            whatsappConsent: false,
            currency: "AED",
            assignedAgentId: actor.id,
            assignedAt: now,
          },
        });
        await tx.deskFile.create({
          data: { inquiryId: fileId, createdBy: actor.id, idempotencyKey, draft: { lines: [] }, deliveryChoice: client.email ? null : "by_staff" },
        });
        await tx.inquiryEvent.create({ data: { inquiryId: fileId, kind: "system", toStatus: "assigned", actorType: actor.type, actorId: actor.id, note: "Booking started on the Desk" } });
        await recordDeskConsent(tx, client.phoneE164);
        await audit(actor, "desk.file_created", FILE(fileId), { after: { reference, emailGiven: client.email !== null, privacyText: DESK_PRIVACY_TEXT_VERSION } }, tx);
        await enqueueCrmSync(tx, [{ type: "inquiry", id: fileId }]);
      }, TX_OPTIONS);
    } catch (e) {
      // The second of two presses that ran at the same time: the first one's file is the answer.
      const winner = isUniqueViolation(e) ? await prisma.deskFile.findUnique({ where: sameKey, select: { inquiryId: true } }) : null;
      if (!winner) throw e;
      return { fileId: winner.inquiryId };
    }
    return { fileId };
  },

  async openLead(actor, inquiryId) {
    requirePermission(actor, "desk.use");
    requireDeskOn();
    if (!isFileId(inquiryId)) throw deskRefusal("file_not_found");
    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, inquiryId);
      if (await tx.deskFile.findUnique({ where: { inquiryId }, select: { inquiryId: true } })) {
        await loadDeskFile(tx, actor, inquiryId, "see");
        return;
      }
      const lead = await tx.inquiry.findUniqueOrThrow({ where: { id: inquiryId }, select: { status: true, leadEmail: true, assignedAgentId: true } });
      if (!OPEN_STATUSES.includes(lead.status)) throw Errors.conflict("This lead is closed. Start a new booking.");
      const now = new Date();
      const draft = await draftFromLead(tx, inquiryId);
      await tx.deskFile.create({
        data: { inquiryId, createdBy: actor.id, draft: draft as unknown as Prisma.InputJsonValue, deliveryChoice: lead.leadEmail ? null : "by_staff" },
      });
      // A lead that already has an agent keeps them: serving a client once does not move the lead.
      const take = lead.assignedAgentId === null;
      const status = take && lead.status === "new" ? "assigned" : lead.status;
      if (take) await tx.inquiry.update({ where: { id: inquiryId }, data: { assignedAgentId: actor.id, assignedAt: now, status } });
      await tx.inquiryEvent.create({
        data: {
          inquiryId,
          kind: take ? "assignment" : "system",
          fromStatus: lead.status,
          toStatus: status,
          actorType: actor.type,
          actorId: actor.id,
          note: "Opened on the Desk",
          ...(take ? { meta: { agentId: actor.id } } : {}),
        },
      });
      await audit(actor, "desk.lead_opened", FILE(inquiryId), { before: { status: lead.status }, after: { status, assigned: take, lines: draft.lines.length } }, tx);
      await enqueueCrmSync(tx, [{ type: "inquiry", id: inquiryId }]);
    }, TX_OPTIONS);
    return { fileId: inquiryId };
  },

  async leadForPhone(actor, phoneE164) {
    requirePermission(actor, "desk.use");
    requireDeskOn();
    await limitLookups(actor);
    const phone = normalisePhone(phoneE164, "+971");
    if (!phone.valid) return null;
    const row = await prisma.inquiry.findFirst({ where: { leadPhone: phone.e164, status: { in: OPEN_STATUSES } }, orderBy: { createdAt: "desc" }, select: LEAD_SELECT });
    return row ? toLead(row) : null;
  },

  async searchLeads(actor, query) {
    requirePermission(actor, "desk.use");
    const q = query.trim().slice(0, 120);
    if (q.length < 2) return [];
    await limitLookups(actor);
    // The last four digits or a whole number, and a whole address: a masked contact cannot be guessed piece by piece.
    // A leading zero belongs to the last four digits, but not to a whole number typed the local way.
    const typed = q.replace(/\D/g, "");
    const digits = typed.length === 4 ? typed : typed.replace(/^0+/, "");
    const rows = await prisma.inquiry.findMany({
      where: {
        AND: [
          { OR: [{ status: { in: OPEN_STATUSES } }, { status: { not: "spam" }, deskFile: { isNot: null } }] },
          {
            OR: [
              { reference: { contains: q.toUpperCase() } },
              { leadName: { contains: q, mode: "insensitive" } },
              ...(q.includes("@") ? [{ leadEmail: { equals: q, mode: "insensitive" as const } }] : []),
              ...(typed.length === 4 || digits.length >= 8 ? [{ leadPhone: { endsWith: digits } }] : []),
            ],
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: SEARCH_LIMIT,
      select: LEAD_SELECT,
    });
    return rows.map(toLead);
  },

  async updateClient(actor, fileId, input) {
    const client = clientOf(input);
    await limitLookups(actor);
    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const file = await loadDeskFile(tx, actor, fileId, "act");
      const lead = await tx.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { leadName: true, leadPhone: true, leadEmail: true } });
      const nameChanged = client.name !== lead.leadName;
      const phoneChanged = client.phoneE164 !== lead.leadPhone;
      const emailChanged = client.email !== (lead.leadEmail?.trim().toLowerCase() || null);
      const fields = [...(nameChanged ? ["leadName"] : []), ...(phoneChanged ? ["leadPhone"] : []), ...(emailChanged ? ["leadEmail"] : [])];
      if (!fields.length) return;
      refuseInManualProcess(file);
      // After payment the order carries the name and phone. A new address then goes through the delivery step and its code.
      refuseWhileMoneyIsOpen(await deskMoney(tx, fileId, new Date()));

      await tx.inquiry.update({ where: { id: fileId }, data: { leadName: client.name, leadPhone: client.phoneE164, countryCode: client.countryCode, leadEmail: client.email, ...(phoneChanged ? { customerId: null } : {}) } });
      if (emailChanged) {
        // The old check proved the old address.
        await tx.deskFile.update({ where: { inquiryId: fileId }, data: { contactChannel: null, contactHash: null, contactVerifiedAt: null, deliveryChoice: client.email ? null : "by_staff" } });
      }
      if (phoneChanged) await recordDeskConsent(tx, client.phoneE164);
      await auditFieldChanges(actor, "desk.client_updated", FILE(fileId), { fields }, tx);
      await enqueueCrmSync(tx, [{ type: "inquiry", id: fileId }]);
    }, TX_OPTIONS);
  },

  async updateDraft(actor, fileId, draft) {
    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const file = await loadDeskFile(tx, actor, fileId, "act");
      const hash = draftHashOf(draft);
      // The same booking saved again ends nothing: an approval must survive a screen that saves twice.
      if (hash === draftHashOf(deskDraftOf(file))) return;
      refuseInManualProcess(file);
      const now = new Date();
      refuseWhileMoneyIsOpen(await deskMoney(tx, fileId, now));
      const approvalsEnded = await endApprovals(tx, actor, fileId, now);
      await tx.deskFile.update({ where: { inquiryId: fileId }, data: { ...NO_REQUEST, draft: draft as unknown as Prisma.InputJsonValue, lastCheck: Prisma.DbNull } });
      await audit(actor, "desk.draft_changed", FILE(fileId), { after: { draftHash: hash, lines: draft.lines.length, requestEnded: file.approvalRequestedAt !== null, approvalsEnded } }, tx);
    }, TX_OPTIONS);
  },

  async moveToManual(actor, fileId, reason) {
    const why = cleanText(reason, 200);
    if (!why) throw Errors.validation({ reason: "Choose a reason" });
    const before = await loadDeskFile(prisma, actor, fileId, "act");
    if (before.movedToManualAt) return;
    const draft = deskDraftOf(before);
    if (!draft.lines.length) throw deskRefusal("draft_incomplete");
    const hash = draftHashOf(draft);
    const items = await Promise.all(draft.lines.map((line) => manualItem(line, before, hash)));

    await prisma.$transaction(async (tx) => {
      await lockDeskFile(tx, fileId);
      const file = await loadDeskFile(tx, actor, fileId, "act");
      if (file.movedToManualAt) return;
      if (draftHashOf(deskDraftOf(file)) !== hash) throw deskRefusal("quote_mismatch");
      const now = new Date();
      // Two ways to pay at once could charge the client twice, so nothing may be open or already paid.
      const money = await deskMoney(tx, fileId, now);
      if (money.link) throw deskRefusal("link_open");
      if (money.order?.status === "pending_payment") throw deskRefusal((await cancelRequested(tx, money.order.id)) ? "payment_unsettled" : "payment_open");
      if (money.order) throw deskRefusal(paidOrderRefusal(money.order.status));
      const lead = await tx.inquiry.findUniqueOrThrow({ where: { id: fileId }, select: { status: true, firstResponseAt: true, hotel: true } });
      if (TERMINAL.has(lead.status)) throw Errors.conflict("This lead is closed. Start a new booking.");

      const itemIds: string[] = [];
      for (const item of items) itemIds.push(await writeManualItem(tx, fileId, item));
      const totals = await tx.inquiryItem.aggregate({ where: { inquiryId: fileId }, _sum: { indicativeTotalInr: true, indicativeTotalAed: true } });
      const steps = STEPS_TO_QUOTED[lead.status] ?? [];
      const hotel = draft.lines.find((l) => l.pickup)?.pickup?.hotelName;
      await tx.inquiry.update({
        where: { id: fileId },
        data: {
          status: steps.at(-1) ?? lead.status,
          firstResponseAt: lead.firstResponseAt ?? now,
          lastContactAt: now,
          // The follow-up messages stay off: a person deals with this client.
          nextFollowupAt: null,
          hotel: hotel ?? lead.hotel,
          indicativeTotalInr: totals._sum.indicativeTotalInr ?? 0n,
          indicativeTotalAed: totals._sum.indicativeTotalAed ?? 0n,
        },
      });
      let from = lead.status;
      for (const to of steps) {
        await tx.inquiryEvent.create({ data: { inquiryId: fileId, kind: "status", fromStatus: from, toStatus: to, actorType: actor.type, actorId: actor.id, note: "Moved from the Desk to the manual process" } });
        from = to;
      }
      const approvalsEnded = await endApprovals(tx, actor, fileId, now);
      await tx.deskFile.update({ where: { inquiryId: fileId }, data: { ...NO_REQUEST, movedToManualAt: now, unpaidReason: why } });
      // The reason is free text, so it stays on the file, where an erasure can reach it.
      await audit(actor, "desk.moved_to_manual", FILE(fileId), { before: { status: lead.status }, after: { status: from, itemIds, approvalsEnded } }, tx);
      await enqueueCrmSync(tx, [{ type: "inquiry", id: fileId }]);
    }, TX_OPTIONS);
  },
};
