import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { assertDisposableDb, assertDisposableDbLive } from "../../__tests__/helpers/target-guard";
import { uuidv7 } from "../../lib/ids";
import { resetEnvCache, type Env } from "../../lib/env";
import { MemoryDocumentStore } from "../../documents/memory-store";
import { sha256Of } from "../../documents/pdf";
import type { FiscalSeller } from "../../documents/generated/fiscal/snapshot";
import type { EmailOutcome, EmailSend, EmailSendOptions } from "../../notifications/email.adapter";
import { syntheticSupplierPdf } from "../../documents/generated/specimen/synthetic-supplier";

/**
 * Group C against the disposable database (doc 93 §1.4–§1.6, §2, §3.1, §7.4):
 * gap-free numbering under concurrency and failure, idempotency, append-only
 * rows, test/production separation, refusals, credit notes, the refund
 * reconciliation, drawing and serving the files, the branded entry file from
 * a SYNTHETIC supplier PDF, and the payment email.
 *
 * Every run uses its own legal entity key and series, so numbers start at 1
 * and nothing mixes with other suites. Every scan is scoped to this run's ids,
 * and `afterAll` removes every row of the run (`cleanupRun`), the append-only
 * fiscal and ledger rows included. Synthetic values only.
 */

const RUN = randomBytes(4).toString("hex");
const ENTITY = `zz_c_${RUN}`;
const PREFIX = `TEST-Z${RUN.toUpperCase()}-`;
const CN_PREFIX = `TEST-Z${RUN.toUpperCase()}C-`;
const NOW = new Date("2027-02-14T10:05:00.000Z");
/** A12: the go-live start of this suite's fiscal documents (FISCAL_DOCUMENTS_START_AT), before every fixture capture. */
const START_AT = new Date("2027-01-01T00:00:00.000Z");
/** Synthetic phone, built at run time (the public CI copy is scanned for phone-like literals). */
const PHONE = ["+91", "0000", "000000"].join("");
/**
 * A ticket code row's ciphertext in the shape `supplier_ticket_codes_ciphertext_check` requires
 * (`v2.ticket_codes.<key id>.<a>.<b>.<c>`, key id = `code_key_id`). Never decrypted here: the entry step only counts
 * the rows (units issued).
 */
const PLACEHOLDER_CIPHERTEXT = ["v2", "ticket_codes", "zz", "AAAA", "BBBB", "CCCC"].join(".");
/** Synthetic recipients only (example.invalid never delivers). */
const MAIL_DOMAIN = "@example.invalid";
/** A stored VAT category that is not one of VAT_CATEGORIES: the line is refused (`vat_category_missing`). */
const INVALID_CATEGORY = "zz_not_a_category";
/** C-P4: the export periods this suite sends (its fixture documents are issued on NOW, February 2027). */
const EXPORT_PERIODS = ["2027-01", "2027-02"];
/** C-P1: the CBUAE rate setting of the fixture capture date (NOW is 14 Feb 2027 in Dubai). */
const RATE_KEY = "fiscal.cbuae_aed_per_inr.2027-02-14";
/** S2: a second date, entered with a confirmed jump. */
const JUMP_RATE_KEY = "fiscal.cbuae_aed_per_inr.2027-02-12";

type Prisma = typeof import("../../lib/db").prisma;
let prisma: Prisma;
let fiscal: typeof import("../fiscal-document.service");
let generated: typeof import("../generated-document.service");
let read: typeof import("../generated-document.read");
let notifications: typeof import("../notification.service");
let storeMod: typeof import("../../documents/store");
let productId: string;
let priorCategory: string | null;
let unclassifiedProductId: string;
let unclassifiedPrior: string | null;
let supplierId: string;
const savedEnv = { ...process.env };
const sent: { key: string; msg: EmailSend }[] = [];

const seller: FiscalSeller = { legalName: "[Legal name]", tradingName: "OUTLYY", trn: "[TRN]", address: "[Registered address]", licence: null, supportEmail: null, phone: null, placeholder: true };
const realSeller: FiscalSeller = { ...seller, legalName: "Specimen Legal Name LLC", trn: ["1", "0".repeat(13), "3"].join(""), address: "Specimen Street, Dubai", placeholder: false };
const deps = (over: Partial<import("../fiscal-document.service").IssueDeps> = {}) => ({ now: NOW, legalEntity: ENTITY, seller, productionAllowed: false, startAt: START_AT, ...over });

function envWith(over: Partial<Env>): Env {
  return { ...(process.env as unknown as Env), FISCAL_DOCUMENTS_ENABLED: false, FISCAL_DOCUMENTS_START_AT: START_AT, BRANDED_ENTRY_PDF_ENABLED: false, BRANDED_ENTRY_PDF_KINDS: ["tickets_pdf"], FISCAL_LEGAL_ENTITY: ENTITY, isProduction: false, isNonProduction: true, ...over } as Env;
}

let n = 0;
/** An AED instant order with priced items, a captured test payment and its capture ledger entry. */
async function paidOrder(opts: { grosses?: bigint[]; discounts?: bigint[]; environment?: "test" | "production"; withProduct?: boolean; currency?: "AED" | "INR"; email?: string | null; captured?: bigint } = {}) {
  const k = ++n;
  const grosses = opts.grosses ?? [40000n, 2000n];
  const total = grosses.reduce((a, b) => a + b, 0n);
  const currency = opts.currency ?? "AED";
  // Every order names its buyer: `order_has_buyer` (init migration) requires a guest row.
  const guest = await prisma.guest.create({ data: { id: uuidv7(), phoneE164: PHONE, fullName: `zz-c-${RUN} Asha Specimen` } });
  const order = await prisma.order.create({
    data: {
      id: uuidv7(),
      reference: `OUT-ZC${RUN.toUpperCase()}${k}`,
      guestId: guest.id,
      status: "paid",
      rail: "self_serve",
      currency,
      subtotalInr: 0n,
      subtotalAed: total,
      totalInr: 0n,
      totalAed: total,
      leadName: `zz-c-${RUN} Asha Specimen`,
      leadPhone: PHONE,
      leadEmail: opts.email === undefined ? `zz-c-${RUN}-${k}${MAIL_DOMAIN}` : opts.email,
      paidAt: NOW,
    },
  });
  const items: string[] = [];
  for (const [i, g] of grosses.entries()) {
    const id = uuidv7();
    items.push(id);
    await prisma.orderItem.create({
      data: {
        id,
        orderId: order.id,
        // `order_item_has_product` needs a product: "without a valid VAT category" is a second product whose stored
        // category is not one of VAT_CATEGORIES (A6: a product with NO stored category is standard by default).
        productId: opts.withProduct === false ? unclassifiedProductId : productId,
        titleSnapshot: `Specimen Activity ${i + 1}`,
        tierSnapshot: "A",
        slugSnapshot: `zz-c-${RUN}-${k}-${i}`,
        kindSnapshot: "activity",
        confirmationSnapshot: "instant",
        fulfilmentModeSnapshot: "instant",
        freeCancellationHoursSnapshot: 24,
        durationMinutesSnapshot: 60,
        serviceDate: new Date("2027-02-20T00:00:00Z"),
        pax: { adult: 2 },
        unitInr: 0n,
        unitAed: g,
        totalInr: 0n,
        totalAed: g,
        fulfilmentOrigin: "instant_checkout",
        chargedCurrency: currency,
        // `grosses` are what the customer pays for the item; a discount (A5) is on top of it in the charged amount.
        chargedAmountMinor: g + (opts.discounts?.[i] ?? 0n),
        discountAllocMinor: opts.discounts?.[i] ?? 0n,
        taxAllocMinor: 0n,
        quoteLineIndex: i,
      },
    });
  }
  const environment = opts.environment ?? "test";
  const captured = opts.captured ?? total;
  const paymentId = uuidv7();
  const pi = `pi_zc_${RUN}_${k}`;
  await prisma.payment.create({
    data: { id: paymentId, orderId: order.id, gateway: "stripe", gatewayPaymentId: pi, amountMinor: total, currency, status: "captured", source: "gateway_verified", rail: "aed_card", provider: "stripe", providerAccountId: "acct_zz", environment, capturedMinor: captured, capturedAt: NOW, method: "card" },
  });
  const ledgerId = uuidv7();
  await prisma.ledgerEntry.create({
    data: { id: ledgerId, book: "customer_money", orderId: order.id, paymentId, currency, amountMinor: captured, kind: "capture", evidenceRef: `capture:${environment}:stripe:${pi}:${captured}`, occurredAt: NOW },
  });
  return { orderId: order.id, reference: order.reference, items, paymentId, ledgerId, pi };
}

/** A settled refund on one item, with its ledger entry (as refunds.ts settle writes it). */
async function settledRefund(o: Awaited<ReturnType<typeof paidOrder>>, itemIndex: number, amount: bigint, over: { outlyFunded?: boolean; currency?: "AED" | "INR" } = {}) {
  const currency = over.currency ?? "AED";
  const id = uuidv7();
  const providerRefundId = `re_zc_${RUN}_${++n}`;
  await prisma.refund.create({ data: { id, paymentId: o.paymentId, orderItemId: o.items[itemIndex], provider: "stripe", providerRefundId, idempotencyKey: `zc-${RUN}-${n}`, amountMinor: amount, currency, status: "succeeded", reason: "customer_cancel_request", outlyFunded: over.outlyFunded ?? false } });
  const p = await prisma.payment.findUniqueOrThrow({ where: { id: o.paymentId } });
  await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: p.refundedMinor + amount, status: "partially_refunded" } });
  const ledgerId = uuidv7();
  await prisma.ledgerEntry.create({ data: { id: ledgerId, book: "customer_money", orderId: o.orderId, paymentId: o.paymentId, currency, amountMinor: -amount, kind: "refund", evidenceRef: `refund:test:stripe:${providerRefundId}`, occurredAt: new Date(NOW.getTime() + 3600_000) } });
  return { refundId: id, ledgerId };
}

/** A confirmed ticket booking with `units` issued codes and a SYNTHETIC tickets PDF stored in `store`. */
async function entrySource(store: MemoryDocumentStore, o: Awaited<ReturnType<typeof paidOrder>>, units = 2) {
  const booking = await prisma.supplierBooking.create({
    data: {
      id: uuidv7(),
      orderId: o.orderId,
      orderItemId: o.items[0],
      supplierId,
      environment: "test",
      idempotencyKey: `zc-${RUN}-b${++n}`,
      clientRef: `OUTTD-ZC${RUN.toUpperCase()}${n}`,
      bookingKind: "ticket_only",
      afterReserve: "await_payment",
      state: "confirmed",
      tourExternalId: "1",
      offerExternalId: "1",
      serviceDate: new Date("2027-02-20T00:00:00Z"),
      adults: units,
      guestName: "Asha Specimen",
      expectedNetMinor: 1000n,
      expectedNetUsdMinor: 300n,
      supplierBookingId: "000000",
      confirmedAt: NOW,
      closedAt: NOW,
    },
  });
  const codesDoc = await prisma.supplierDocument.create({ data: { id: uuidv7(), supplierBookingId: booking.id, orderId: o.orderId, orderItemId: o.items[0], kind: "ticket_codes", version: 1, status: "valid", source: "confirm_response", validatedAt: NOW } });
  for (let i = 0; i < units; i++) {
    await prisma.supplierTicketCode.create({ data: { id: uuidv7(), documentId: codesDoc.id, supplierBookingId: booking.id, unitIndex: i, ticketFor: "adult", codeCiphertext: PLACEHOLDER_CIPHERTEXT, codeKeyId: "zz", codeHash: randomBytes(32).toString("hex") } });
  }
  const pdf = await syntheticSupplierPdf({ layout: Array.from({ length: units }, () => 1) });
  const key = `test/${randomBytes(16).toString("hex")}`;
  await store.put(key, pdf, "application/pdf");
  const src = await prisma.supplierDocument.create({
    data: { id: uuidv7(), supplierBookingId: booking.id, orderId: o.orderId, orderItemId: o.items[0], kind: "tickets_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: key, contentType: "application/pdf", byteSize: pdf.byteLength, sha256: sha256Of(pdf), validatedAt: NOW },
  });
  return { booking, src };
}

/** A store whose reads fail: the entry step's fault path. */
class FailingReadStore extends MemoryDocumentStore {
  override async get(): Promise<Uint8Array | null> {
    throw new Error("injected read fault");
  }
}

/**
 * Removes every row this run created, child first, scoped to this run's ids (fix round 2: later suites count order
 * items with a charged amount, and the payments tick treats a captured payment with no saga as a duplicate to
 * refund, so leftovers broke `b2-migration` and CR-B3-8).
 *
 * Fix round 3 (re-review D6–D8): foreign keys stay ON for every delete except the append-only tables
 * (`fiscal_documents`, `fiscal_series`, `ledger_entries`, `supplier_booking_events`), whose own triggers refuse any
 * delete; only those statements run under `session_replication_role = replica` (user triggers off, this transaction
 * only), and the role is set back to `origin` right after, so a forgotten child table fails the cleanup loudly instead
 * of being orphaned. That needs the disposable CI database's superuser (the guard at the top of the suite proved it
 * is a disposable database). The transaction gets `TX_OPTIONS`, so a slow database does not time it out. If the
 * cleanup cannot run, it THROWS: leftovers would break later suites, and the cause must be named here.
 */
async function cleanupRun(): Promise<void> {
  assertDisposableDb();
  const { TX_OPTIONS } = await import("../../lib/db");
  // By lead name AND by reference: a test erases a lead name (review 109c N6), and an order left behind would keep a
  // guest this cleanup deletes (`order_has_buyer`).
  const orderIds = (
    await prisma.order.findMany({ where: { OR: [{ leadName: { startsWith: `zz-c-${RUN}` } }, { reference: { startsWith: `OUT-ZC${RUN.toUpperCase()}` } }] }, select: { id: true } })
  ).map((o) => o.id);
  const guestIds = (await prisma.guest.findMany({ where: { fullName: { startsWith: `zz-c-${RUN}` } }, select: { id: true } })).map((g) => g.id);
  const entities = [ENTITY, `zz_d_${RUN}`];
  // D7: the supplier branch only when this run's supplier exists (an undefined id would match every booking).
  const bookingWhere = supplierId ? { OR: [{ orderId: { in: orderIds } }, { supplierId }] } : { orderId: { in: orderIds } };
  const bookingIds = (await prisma.supplierBooking.findMany({ where: bookingWhere, select: { id: true } })).map((b) => b.id);
  try {
    await prisma.$transaction(async (tx) => {
      // 1. Children of the append-only rows, foreign keys on.
      await tx.$executeRaw`DELETE FROM notifications WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM fiscal_attention WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM fiscal_attention WHERE entity_kind = 'fiscal_export' AND entity_id IN (SELECT id FROM fiscal_exports WHERE environment = 'test' AND period = ANY(${EXPORT_PERIODS}::text[]))`;
      await tx.$executeRaw`DELETE FROM fiscal_exports WHERE environment = 'test' AND period = ANY(${EXPORT_PERIODS}::text[])`;
      await tx.$executeRaw`DELETE FROM settings WHERE key = ANY(${[RATE_KEY, JUMP_RATE_KEY]}::text[])`;
      await tx.$executeRaw`DELETE FROM generated_documents WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM fiscal_document_parties WHERE fiscal_document_id IN (SELECT id FROM fiscal_documents WHERE order_id = ANY(${orderIds}::uuid[]))`;
      // 2. The append-only rows only, with user triggers off.
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRaw`DELETE FROM fiscal_documents WHERE order_id = ANY(${orderIds}::uuid[]) AND refers_to_id IS NOT NULL`;
      await tx.$executeRaw`DELETE FROM fiscal_documents WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM fiscal_series WHERE legal_entity = ANY(${entities}::text[])`;
      await tx.$executeRaw`DELETE FROM ledger_entries WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM supplier_booking_events WHERE supplier_booking_id = ANY(${bookingIds}::uuid[])`;
      // 3. Everything else, foreign keys on again.
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = origin");
      await tx.$executeRaw`DELETE FROM supplier_ticket_codes WHERE supplier_booking_id = ANY(${bookingIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM supplier_documents WHERE supplier_booking_id = ANY(${bookingIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM supplier_bookings WHERE id = ANY(${bookingIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE order_id = ANY(${orderIds}::uuid[]))`;
      await tx.$executeRaw`DELETE FROM payments WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM order_items WHERE order_id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM orders WHERE id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`DELETE FROM guests WHERE id = ANY(${guestIds}::uuid[])`;
      if (supplierId) await tx.$executeRaw`DELETE FROM suppliers WHERE id = ${supplierId}::uuid`;
    }, TX_OPTIONS);
  } catch (err) {
    // D8: never a silent partial cleanup.
    throw new Error(`group-c cleanup failed, rows of run ${RUN} are left in the shared database: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
  }
}

async function fakeSend(msg: EmailSend, opts?: EmailSendOptions): Promise<EmailOutcome> {
  sent.push({ key: opts?.idempotencyKey ?? "none", msg });
  return { kind: "sent", providerId: `fake-${opts?.idempotencyKey}` };
}

describe("Group C documents (disposable database)", () => {
  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    await assertDisposableDbLive(prisma);
    process.env.NOTIFICATION_RECIPIENT_ALLOWLIST = MAIL_DOMAIN;
    // The payment email kill switch is on for this suite (one test turns it off again).
    process.env.PAYMENT_RECEIVED_EMAIL_ENABLED = "true";
    // A12: the reconciliation reads the go-live start from the environment.
    process.env.FISCAL_DOCUMENTS_START_AT = START_AT.toISOString();
    // R5: invoice emails for captures from the switch-on moment (here the same as the start).
    process.env.FISCAL_EMAIL_FROM_AT = START_AT.toISOString();
    delete process.env.RESEND_API_KEY;
    delete process.env.FISCAL_DOCUMENTS_ENABLED;
    delete process.env.BRANDED_ENTRY_PDF_ENABLED;
    resetEnvCache();
    fiscal = await import("../fiscal-document.service");
    generated = await import("../generated-document.service");
    read = await import("../generated-document.read");
    notifications = await import("../notification.service");
    storeMod = await import("../../documents/store");
    const { emailAdapter } = await import("../../notifications/email.adapter");
    vi.spyOn(emailAdapter, "send").mockImplementation(fakeSend as never);
    const product = await prisma.product.findFirstOrThrow({ where: { status: "published", deletedAt: null }, orderBy: { slug: "asc" }, select: { id: true, vatCategory: true } });
    productId = product.id;
    priorCategory = product.vatCategory;
    await prisma.product.update({ where: { id: productId }, data: { vatCategory: "standard" } });
    const other = await prisma.product.findFirstOrThrow({ where: { id: { not: productId }, deletedAt: null }, orderBy: { slug: "desc" }, select: { id: true, vatCategory: true } });
    unclassifiedProductId = other.id;
    unclassifiedPrior = other.vatCategory;
    await prisma.product.update({ where: { id: unclassifiedProductId }, data: { vatCategory: INVALID_CATEGORY } });
    await prisma.fiscalSeries.createMany({
      data: [
        { id: uuidv7(), legalEntity: ENTITY, environment: "test", docType: "tax_invoice", prefix: PREFIX, nextNumber: 1n },
        { id: uuidv7(), legalEntity: ENTITY, environment: "test", docType: "tax_credit_note", prefix: CN_PREFIX, nextNumber: 1n },
      ],
    });
    supplierId = uuidv7();
    await prisma.supplier.create({ data: { id: supplierId, code: `zzc${RUN}`, name: "Group C (test)", source: "api", adapter: "traveldesk" } });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    storeMod?.setDocumentStoreForTests(undefined);
    process.env = { ...savedEnv };
    resetEnvCache();
    if (!prisma) return;
    await prisma.product.update({ where: { id: productId }, data: { vatCategory: priorCategory } });
    if (unclassifiedProductId) await prisma.product.update({ where: { id: unclassifiedProductId }, data: { vatCategory: unclassifiedPrior } });
    await cleanupRun();
    await prisma.$disconnect();
  });

  /* -------------------------------------------------------------- numbering */

  it("issues the combined invoice: number 1, snapshot, party, pending file; a retry returns the same document", async () => {
    const o = await paidOrder();
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    expect(r).toMatchObject({ kind: "issued", displayNumber: `${PREFIX}000001`, docType: "tax_invoice" });
    const doc = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: o.ledgerId }, include: { party: true, files: true } });
    expect(doc).toMatchObject({ number: 1n, environment: "test", currency: "AED", grossMinor: 42000n, vatMinor: 2000n, netMinor: 40000n, vatRule: expect.stringMatching(/owner_approved/) });
    expect(doc.lines).toHaveLength(2);
    expect(JSON.stringify(doc.lines)).not.toMatch(/net_cost|margin|pi_zc|stripe/i);
    expect(JSON.stringify(doc.seller)).toContain("[Legal name]");
    expect(doc.party?.buyerName).toContain("Asha Specimen");
    expect(doc.files).toHaveLength(1);
    expect(doc.files[0]).toMatchObject({ kind: "tax_invoice", status: "pending" });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps())).toEqual({ kind: "exists", id: doc.id, displayNumber: doc.displayNumber });
    expect((await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_invoice" } })).nextNumber).toBe(2n);
  });

  it("concurrent issuers produce consecutive numbers with no gap and no duplicate; the same entry raced gives one document", async () => {
    const orders = [];
    for (let i = 0; i < 30; i++) orders.push(await paidOrder({ grosses: [1000n + BigInt(i)] }));
    const before = (await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_invoice" } })).nextNumber;
    const results = await Promise.all([...orders.map((o) => fiscal.issueForLedgerEntry(o.ledgerId, deps())), ...orders.slice(0, 5).map((o) => fiscal.issueForLedgerEntry(o.ledgerId, deps()))]);
    expect(results.filter((r) => r.kind === "issued")).toHaveLength(30);
    expect(results.filter((r) => r.kind === "exists")).toHaveLength(5);
    const numbers = (await prisma.fiscalDocument.findMany({ where: { ledgerEntryId: { in: orders.map((o) => o.ledgerId) } }, select: { number: true } })).map((d) => Number(d.number)).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => Number(before) + i));
  }, 180_000);

  it("a failure after the counter was taken rolls the counter back: no number is lost", async () => {
    const o = await paidOrder();
    const before = (await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_invoice" } })).nextNumber;
    await expect(
      fiscal.issueForLedgerEntry(o.ledgerId, deps({ faultAfterCounter: () => { throw new Error("injected"); } })),
    ).rejects.toThrow("injected");
    expect((await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_invoice" } })).nextNumber).toBe(before);
    expect(await prisma.fiscalDocument.count({ where: { ledgerEntryId: o.ledgerId } })).toBe(0);
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    expect(r).toMatchObject({ kind: "issued", displayNumber: `${PREFIX}${String(before).padStart(6, "0")}` });
  });

  it("issued documents are append-only: update, delete and truncate are refused", async () => {
    const doc = await prisma.fiscalDocument.findFirstOrThrow({ where: { displayNumber: `${PREFIX}000001` } });
    await expect(prisma.fiscalDocument.update({ where: { id: doc.id }, data: { grossMinor: 1n } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM fiscal_documents WHERE id = ${doc.id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`TRUNCATE fiscal_documents CASCADE`).rejects.toThrow(/append-only/);
  });

  /* -------------------------------------------------------------- refusals */

  it("test and production never mix; a production document needs a production deployment, the seller details, the confirmed VAT rule, a production-ready layout and its series", async () => {
    const o = await paidOrder({ environment: "production" });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps())).toEqual({ kind: "blocked", reason: "environment_mismatch" });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ productionAllowed: true }))).toEqual({ kind: "blocked", reason: "seller_unconfigured" });
    // Review 102 finding 5: an unconfirmed VAT rule and a layout that is not production ready each refuse a production
    // document in code. Both gates are open by default since 30 Nov 2026 (G1, G2); the seams close them here.
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ productionAllowed: true, seller: realSeller, vatRuleConfirmed: false }))).toEqual({ kind: "blocked", reason: "vat_rule_unconfirmed" });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ productionAllowed: true, seller: realSeller, layoutProductionReady: false }))).toEqual({ kind: "blocked", reason: "layout_pending" });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ productionAllowed: true, seller: realSeller }))).toEqual({ kind: "blocked", reason: "series_missing" });
    expect(await prisma.fiscalDocument.count({ where: { ledgerEntryId: o.ledgerId } })).toBe(0);
    const open = await prisma.fiscalAttention.findMany({ where: { entityId: o.ledgerId, resolvedAt: null } });
    expect(open.map((a) => a.reason).sort()).toEqual(["environment_mismatch", "layout_pending", "seller_unconfigured", "series_missing", "vat_rule_unconfirmed"]);
    // The migration seeds no production series.
    expect(await prisma.fiscalSeries.count({ where: { environment: "production" } })).toBe(0);
    // Finding 6: a production series cannot exist without its cut-off.
    await expect(
      prisma.fiscalSeries.create({ data: { id: uuidv7(), legalEntity: ENTITY, environment: "production", docType: "tax_invoice", prefix: `ZP${RUN.toUpperCase()}-`, nextNumber: 1n } }),
    ).rejects.toThrow(/fiscal_series_issue_from_check/);
  });

  it("the series counter only moves forward, and a series row is never deleted (finding 17)", async () => {
    const series = await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_invoice" } });
    await expect(prisma.$executeRaw`UPDATE fiscal_series SET next_number = next_number - 1 WHERE id = ${series.id}::uuid`).rejects.toThrow(/never decreases/);
    await expect(prisma.$executeRaw`UPDATE fiscal_series SET prefix = ${`TEST-ZQ${RUN.toUpperCase()}-`} WHERE id = ${series.id}::uuid`).rejects.toThrow(/fixed once the series has a document/);
    await expect(prisma.$executeRaw`DELETE FROM fiscal_series WHERE id = ${series.id}::uuid`).rejects.toThrow(/never deleted/);
    expect((await prisma.fiscalSeries.findUniqueOrThrow({ where: { id: series.id } })).nextNumber).toBe(series.nextNumber);
  });

  it("refuses an unclassified product, a total that does not add up, another currency, and alerts once per reason", async () => {
    const noCat = await paidOrder({ withProduct: false });
    expect(await fiscal.issueForLedgerEntry(noCat.ledgerId, deps())).toEqual({ kind: "blocked", reason: "vat_category_missing" });
    expect(await fiscal.issueForLedgerEntry(noCat.ledgerId, deps())).toEqual({ kind: "blocked", reason: "vat_category_missing" });
    expect(await prisma.fiscalAttention.count({ where: { entityId: noCat.ledgerId, resolvedAt: null } })).toBe(1);
    const mismatch = await paidOrder({ grosses: [40000n, 2000n], captured: 30000n });
    expect(await fiscal.issueForLedgerEntry(mismatch.ledgerId, deps())).toEqual({ kind: "blocked", reason: "amount_mismatch" });
    // C-P1: an INR capture with no CBUAE rate for its date is held for staff, never converted at a guess.
    const inr = await paidOrder({ currency: "INR" });
    expect(await fiscal.issueForLedgerEntry(inr.ledgerId, deps())).toEqual({ kind: "blocked", reason: "fx_rate_missing" });
    const incidents = await (await import("../ops-alert.service")).fiscalIncidents(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() + 1000));
    const mine = incidents.filter((i) => i.entityId === noCat.ledgerId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: "fiscal_attention", entityKind: "ledger_entry", reason: "vat_category_missing", orderReference: noCat.reference });
    // Fixed: the next issue succeeds and closes the attention row.
    await prisma.orderItem.updateMany({ where: { orderId: noCat.orderId }, data: { productId } });
    expect((await fiscal.issueForLedgerEntry(noCat.ledgerId, deps())).kind).toBe("issued");
    expect(await prisma.fiscalAttention.count({ where: { entityId: noCat.ledgerId, resolvedAt: null } })).toBe(0);
  });

  /* -------------------------------------------------------------- credit notes */

  it("credit notes: full item refund, partial refunds per item, never above the invoiced line, goodwill credited too (A10)", async () => {
    const o = await paidOrder({ grosses: [40000n, 2000n] });
    const inv = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    expect(inv.kind).toBe("issued");

    const full = await settledRefund(o, 1, 2000n);
    const cn1 = await fiscal.issueForLedgerEntry(full.ledgerId, deps());
    expect(cn1).toMatchObject({ kind: "issued", docType: "tax_credit_note", displayNumber: expect.stringMatching(new RegExp(`^${CN_PREFIX}`)) });
    const d1 = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: full.ledgerId } });
    expect(d1).toMatchObject({ refundId: full.refundId, grossMinor: 2000n, vatMinor: 95n });
    expect(d1.refersToId).toBe((inv as { id: string }).id);

    const p1 = await settledRefund(o, 0, 13333n);
    const p2 = await settledRefund(o, 0, 13333n);
    expect((await fiscal.issueForLedgerEntry(p1.ledgerId, deps())).kind).toBe("issued");
    expect((await fiscal.issueForLedgerEntry(p2.ledgerId, deps())).kind).toBe("issued");
    const p3 = await settledRefund(o, 0, 13334n);
    expect((await fiscal.issueForLedgerEntry(p3.ledgerId, deps())).kind).toBe("issued");
    const credits = await prisma.fiscalDocument.findMany({ where: { refersToId: (inv as { id: string }).id } });
    const line0 = credits.filter((c) => c.refundId !== full.refundId);
    // Three partial refunds credit exactly the invoiced line, VAT to the fil.
    expect(line0.reduce((t, c) => t + c.grossMinor, 0n)).toBe(40000n);
    expect(line0.reduce((t, c) => t + c.vatMinor, 0n)).toBe(1905n);
    expect(JSON.stringify(line0.map((c) => c.lines))).toContain("Partial refund");

    const o2 = await paidOrder({ grosses: [40000n, 2000n] });
    expect((await fiscal.issueForLedgerEntry(o2.ledgerId, deps())).kind).toBe("issued");
    const tooMuch = await settledRefund(o2, 1, 3000n);
    expect(await fiscal.issueForLedgerEntry(tooMuch.ledgerId, deps())).toEqual({ kind: "blocked", reason: "credit_exceeds_invoice" });
    // A10: a tax credit note for every refund of invoiced money, an OUTLYY-funded goodwill refund included.
    const goodwill = await settledRefund(o2, 0, 1000n, { outlyFunded: true });
    expect(await fiscal.issueForLedgerEntry(goodwill.ledgerId, deps())).toMatchObject({ kind: "issued", docType: "tax_credit_note" });
    expect(await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: goodwill.ledgerId } })).toMatchObject({ grossMinor: 1000n, vatMinor: 48n });

    // A refund before its invoice exists waits for it.
    const o3 = await paidOrder({ grosses: [5000n] });
    const early = await settledRefund(o3, 0, 5000n);
    expect(await fiscal.issueForLedgerEntry(early.ledgerId, deps())).toEqual({ kind: "blocked", reason: "invoice_missing" });
  });

  it("two refunds of one line issued at the same time never credit more than the line, VAT exact (finding 7)", async () => {
    const o = await paidOrder({ grosses: [40000n] });
    expect((await fiscal.issueForLedgerEntry(o.ledgerId, deps())).kind).toBe("issued");
    const a = await settledRefund(o, 0, 20000n);
    const b = await settledRefund(o, 0, 20000n);
    const results = await Promise.all([fiscal.issueForLedgerEntry(a.ledgerId, deps()), fiscal.issueForLedgerEntry(b.ledgerId, deps())]);
    expect(results.map((r) => r.kind)).toEqual(["issued", "issued"]);
    const inv = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: o.ledgerId } });
    const credits = await prisma.fiscalDocument.findMany({ where: { refersToId: inv.id } });
    expect(credits.reduce((t, c) => t + c.grossMinor, 0n)).toBe(inv.grossMinor);
    // Built under the lock, the second credit note takes the line's remainder: VAT sums to the invoiced VAT exactly.
    expect(credits.reduce((t, c) => t + c.vatMinor, 0n)).toBe(inv.vatMinor);
  });

  it("the job step does nothing while the switch is off, and issues oldest first when on (scoped to this run)", async () => {
    const o = await paidOrder();
    expect(await fiscal.issueDue({ now: NOW, e: envWith({}), ledgerEntryIds: [o.ledgerId] })).toMatchObject({ skipped: "switch_off", issued: 0 });
    expect(await prisma.fiscalDocument.count({ where: { ledgerEntryId: o.ledgerId } })).toBe(0);
    const on = await fiscal.issueDue({ now: NOW, e: envWith({ FISCAL_DOCUMENTS_ENABLED: true }), ledgerEntryIds: [o.ledgerId], deps: { seller } });
    expect(on).toMatchObject({ issued: 1, blocked: 0, errors: 0 });
  });

  it("the job step never numbers an entry before the series' cut-off (finding 6)", async () => {
    // A separate legal entity, so the cut-off is set on a series with no document yet (it is fixed afterwards).
    const entity = `zz_d_${RUN}`;
    await prisma.fiscalSeries.create({ data: { id: uuidv7(), legalEntity: entity, environment: "test", docType: "tax_invoice", prefix: `TEST-ZD${RUN.toUpperCase()}-`, nextNumber: 1n, issueFrom: new Date(NOW.getTime() + 3600_000) } });
    const o = await paidOrder();
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true, FISCAL_LEGAL_ENTITY: entity });
    expect(await fiscal.issueDue({ now: NOW, e: on, ledgerEntryIds: [o.ledgerId], deps: { seller } })).toMatchObject({ scanned: 0, issued: 0 });
    // Called directly it is refused too, silently (no attention row: being before the cut-off is by design).
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ legalEntity: entity }))).toEqual({ kind: "blocked", reason: "before_issue_from" });
    expect(await prisma.fiscalAttention.count({ where: { entityId: o.ledgerId, resolvedAt: null } })).toBe(0);
    expect(await prisma.fiscalDocument.count({ where: { ledgerEntryId: o.ledgerId } })).toBe(0);
    // Re-review N9: a refund (after the cut-off) of that pre-cut-off capture has no invoice, so no credit note: silent.
    await prisma.fiscalSeries.create({ data: { id: uuidv7(), legalEntity: entity, environment: "test", docType: "tax_credit_note", prefix: `TEST-ZD${RUN.toUpperCase()}C-`, nextNumber: 1n } });
    const refund = await settledRefund(o, 0, 1000n);
    expect(await fiscal.issueDue({ now: new Date(NOW.getTime() + 2 * 3600_000), e: on, ledgerEntryIds: [refund.ledgerId], deps: { seller } })).toMatchObject({ scanned: 0 });
    expect(await fiscal.issueForLedgerEntry(refund.ledgerId, deps({ legalEntity: entity }))).toEqual({ kind: "blocked", reason: "before_issue_from" });
    expect(await prisma.fiscalAttention.count({ where: { entityId: refund.ledgerId, resolvedAt: null } })).toBe(0);
  });

  it("a blocked entry is looked at again only after the back-off, so it never hogs the scan (finding 6)", async () => {
    const o = await paidOrder({ withProduct: false });
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    expect(await fiscal.issueDue({ now: NOW, e: on, ledgerEntryIds: [o.ledgerId], deps: { seller } })).toMatchObject({ scanned: 1, blocked: 1 });
    expect(await fiscal.issueDue({ now: new Date(NOW.getTime() + 2 * 60_000), e: on, ledgerEntryIds: [o.ledgerId], deps: { seller } })).toMatchObject({ scanned: 0 });
    expect(await fiscal.issueDue({ now: new Date(NOW.getTime() + fiscal.FISCAL_BLOCKED_RECHECK_MS + 60_000), e: on, ledgerEntryIds: [o.ledgerId], deps: { seller } })).toMatchObject({ scanned: 1, blocked: 1 });
  });

  /* -------------------------------------------------------------- owner answers A1, A5, A6, A12 */

  it("A5: a discount is its own negative line; a full refund of the item credits item and discount exactly", async () => {
    // The customer pays 360.00 for an item priced 400.00 with a 40.00 discount, and 20.00 for a second item.
    const o = await paidOrder({ grosses: [36000n, 2000n], discounts: [4000n, 0n] });
    const inv = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    expect(inv.kind).toBe("issued");
    const doc = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: o.ledgerId } });
    const lines = doc.lines as unknown as import("../../documents/generated/fiscal/snapshot").FiscalLine[];
    expect(lines.map((l) => [l.lineKind, l.orderItemId, l.grossMinor, l.vatMinor])).toEqual([
      ["item", o.items[0], "40000", "1905"],
      ["discount", o.items[0], "-4000", "-190"],
      ["item", o.items[1], "2000", "95"],
    ]);
    expect(doc).toMatchObject({ grossMinor: 38000n, vatMinor: 1810n, netMinor: 36190n });
    const full = await settledRefund(o, 0, 36000n);
    expect(await fiscal.issueForLedgerEntry(full.ledgerId, deps())).toMatchObject({ kind: "issued", docType: "tax_credit_note" });
    const cn = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: full.ledgerId } });
    expect(cn).toMatchObject({ grossMinor: 36000n, vatMinor: 1715n });
    expect(JSON.stringify(cn.lines)).toContain("Full refund");
  });

  it("A6: a product with no stored category is standard; an exempt product carries no VAT on the invoice and the credit note", async () => {
    try {
      await prisma.product.update({ where: { id: unclassifiedProductId }, data: { vatCategory: null } });
      const std = await paidOrder({ grosses: [2100n], withProduct: false });
      expect((await fiscal.issueForLedgerEntry(std.ledgerId, deps())).kind).toBe("issued");
      expect(await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: std.ledgerId } })).toMatchObject({ grossMinor: 2100n, vatMinor: 100n });

      await prisma.product.update({ where: { id: unclassifiedProductId }, data: { vatCategory: "exempt" } });
      const ex = await paidOrder({ grosses: [2000n], withProduct: false });
      expect((await fiscal.issueForLedgerEntry(ex.ledgerId, deps())).kind).toBe("issued");
      const doc = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: ex.ledgerId }, include: { files: true } });
      expect(doc).toMatchObject({ grossMinor: 2000n, vatMinor: 0n, netMinor: 2000n });
      expect(doc.lines).toEqual([expect.objectContaining({ vatCategory: "exempt", rateLabel: "Exempt", rateBasisPoints: 0, vatMinor: "0" })]);
      const snap = doc.files[0].snapshot as unknown as import("../../documents/generated/fiscal/snapshot").FiscalSnapshot;
      expect(snap.totals.byRate).toEqual([{ label: "Exempt", basisPoints: 0, netMinor: "2000", vatMinor: "0" }]);
      const r = await settledRefund(ex, 0, 500n);
      expect((await fiscal.issueForLedgerEntry(r.ledgerId, deps())).kind).toBe("issued");
      expect(await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: r.ledgerId } })).toMatchObject({ grossMinor: 500n, vatMinor: 0n });
    } finally {
      await prisma.product.update({ where: { id: unclassifiedProductId }, data: { vatCategory: INVALID_CATEGORY } });
    }
  });

  it("A12: nothing before FISCAL_DOCUMENTS_START_AT is ever numbered, credited or reconciled; without it nothing is issued", async () => {
    const later = new Date(NOW.getTime() + 3600_000);
    const o = await paidOrder({ grosses: [5000n] });
    // The capture (NOW) is before a start an hour later: silent, never numbered.
    expect(await fiscal.issueDue({ now: NOW, e: envWith({ FISCAL_DOCUMENTS_ENABLED: true, FISCAL_DOCUMENTS_START_AT: later }), ledgerEntryIds: [o.ledgerId], deps: { seller } })).toMatchObject({ scanned: 0, issued: 0 });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ startAt: later }))).toEqual({ kind: "blocked", reason: "before_start_at" });
    // A refund booked after the start, of that pre-start capture: no credit note either.
    const refund = await settledRefund(o, 0, 1000n);
    const after = new Date(later.getTime() + 3600_000);
    expect(await fiscal.issueDue({ now: after, e: envWith({ FISCAL_DOCUMENTS_ENABLED: true, FISCAL_DOCUMENTS_START_AT: later }), ledgerEntryIds: [refund.ledgerId], deps: { seller } })).toMatchObject({ scanned: 0 });
    expect(await fiscal.issueForLedgerEntry(refund.ledgerId, deps({ startAt: later }))).toEqual({ kind: "blocked", reason: "before_start_at" });
    expect(await prisma.fiscalAttention.count({ where: { entityId: { in: [o.ledgerId, refund.ledgerId] }, resolvedAt: null } })).toBe(0);
    // Fail closed: the switch on with no (or an invalid) start issues nothing.
    expect(await fiscal.issueDue({ now: NOW, e: envWith({ FISCAL_DOCUMENTS_ENABLED: true, FISCAL_DOCUMENTS_START_AT: null }), ledgerEntryIds: [o.ledgerId], deps: { seller } })).toMatchObject({ skipped: "start_at_missing", issued: 0 });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps({ startAt: null }))).toEqual({ kind: "blocked", reason: "start_at_missing" });
    expect(await prisma.fiscalDocument.count({ where: { ledgerEntryId: { in: [o.ledgerId, refund.ledgerId] } } })).toBe(0);
    // Reconciliation: a dashboard-style gap on a pre-start payment raises nothing; an open row from before is closed.
    await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 3000n } });
    const { raiseAttention } = fiscal;
    await raiseAttention(prisma, { entityKind: "payment", entityId: o.paymentId, orderId: o.orderId, reason: "refund_without_refund_row" }, NOW);
    expect(await fiscal.reconcileRefunds(after, { paymentIds: [o.paymentId], startAt: later })).toMatchObject({ checked: 0, raised: 0, resolved: 1 });
    expect(await prisma.fiscalAttention.count({ where: { entityId: o.paymentId, resolvedAt: null } })).toBe(0);
    expect(await fiscal.reconcileRefunds(after, { paymentIds: [o.paymentId], startAt: null })).toMatchObject({ skipped: "start_at_missing", checked: 0 });
    // The parser behind the variable: a full ISO time with a zone, else null.
    const { parseFiscalStartAt } = await import("../../lib/env");
    expect(parseFiscalStartAt("2027-01-15T00:00:00+04:00")?.toISOString()).toBe("2027-01-14T20:00:00.000Z");
    for (const bad of [undefined, "", "2027-01-15", "2027-01-15T00:00:00", "tomorrow", "2027-13-45T00:00:00Z"]) expect(parseFiscalStartAt(bad), String(bad)).toBeNull();
  });

  it("A1: a production series with any prefix or padding other than INV-000001 / CN-000001 is refused", async () => {
    const entity = `zz_d_${RUN}`;
    await prisma.fiscalSeries.create({ data: { id: uuidv7(), legalEntity: entity, environment: "production", docType: "tax_invoice", prefix: `ZP${RUN.toUpperCase()}-`, nextNumber: 1n, padTo: 6, issueFrom: START_AT } });
    const o = await paidOrder({ environment: "production", grosses: [5000n] });
    const prod = deps({ legalEntity: entity, productionAllowed: true, seller: realSeller, vatRuleConfirmed: true, layoutProductionReady: true });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, prod)).toEqual({ kind: "blocked", reason: "series_format" });
    expect(await prisma.fiscalDocument.count({ where: { ledgerEntryId: o.ledgerId } })).toBe(0);
    expect(fiscal.FISCAL_SERIES_FORMAT).toEqual({ tax_invoice: { prefix: "INV-", padTo: 6 }, tax_credit_note: { prefix: "CN-", padTo: 6 } });
    expect(fiscal.displayNumberOf("INV-", 1n, 6)).toBe("INV-000001");
    expect(fiscal.displayNumberOf("CN-", 1n, 6)).toBe("CN-000001");
  });

  it("review 128 M4: a production reissue is refused at each closed gate (VAT rule, layout) and takes no number", async () => {
    const { splitInclusive, VAT_RULE } = await import("../../domain/vat");
    const { isFiscalSnapshot } = await import("../../documents/generated/fiscal/snapshot");
    // A production simplified invoice, written directly: the issue path only numbers production documents in the
    // INV- series, which this shared test database must not hold. Only what the reissue reads before its gates matters.
    const entity = `zz_d_${RUN}`;
    const series =
      (await prisma.fiscalSeries.findFirst({ where: { legalEntity: entity, environment: "production", docType: "tax_invoice" } })) ??
      (await prisma.fiscalSeries.create({ data: { id: uuidv7(), legalEntity: entity, environment: "production", docType: "tax_invoice", prefix: `ZP${RUN.toUpperCase()}-`, nextNumber: 1n, padTo: 6, issueFrom: START_AT } }));
    const o = await paidOrder({ environment: "production", grosses: [5000n] });
    const split = splitInclusive(5000n, "standard");
    const lines = [{ orderItemId: o.items[0], lineKind: "item", description: "Specimen Activity 1", variant: null, serviceDate: "2027-02-20", guests: "2 adults", vatCategory: "standard", rateLabel: "5%", rateBasisPoints: 500, discountMinor: "0", netMinor: String(split.netMinor), vatMinor: String(split.vatMinor), grossMinor: String(split.grossMinor) }];
    const displayNumber = `ZP${RUN.toUpperCase()}-900001`;
    const id = uuidv7();
    await prisma.fiscalDocument.create({
      data: {
        id, seriesId: series.id, number: 900001n, displayNumber, docType: "tax_invoice", environment: "production", orderId: o.orderId, paymentId: o.paymentId, ledgerEntryId: o.ledgerId,
        issuedAt: NOW, supplyDate: new Date("2027-02-14T00:00:00Z"), currency: "AED", netMinor: split.netMinor, vatMinor: split.vatMinor, grossMinor: split.grossMinor,
        seller: realSeller as never, lines: lines as never, vatRule: VAT_RULE, templateVersion: 2,
      },
    });
    const snapshot = {
      docType: "tax_invoice", displayNumber, environment: "production", issuedAt: NOW.toISOString(), supplyDate: "2027-02-14", currency: "AED", orderReference: o.reference, seller: realSeller, lines,
      totals: { netMinor: String(split.netMinor), vatMinor: String(split.vatMinor), grossMinor: String(split.grossMinor), byRate: [{ label: "5%", basisPoints: 500, netMinor: String(split.netMinor), vatMinor: String(split.vatMinor) }] },
      moneyAt: NOW.toISOString(), paymentMethodLabel: "Card", refersTo: null, refundReasonLabel: null, vatRule: VAT_RULE, vatRuleConfirmed: true, templateVersion: 2,
    };
    expect(isFiscalSnapshot(snapshot)).toBe(true);
    await prisma.generatedDocument.create({ data: { id: uuidv7(), kind: "tax_invoice", orderId: o.orderId, fiscalDocumentId: id, templateVersion: 2, snapshot: snapshot as never, status: "superseded", reasonCode: "fixture" } });

    const buyer = { legalName: "Specimen Trading LLC", trn: ["1", "0".repeat(13), "7"].join(""), address: "Specimen Tower 1, Dubai" };
    const prod = (over: Partial<import("../fiscal-document.service").IssueDeps> = {}) => deps({ legalEntity: entity, productionAllowed: true, seller: realSeller, ...over });
    const seriesBefore = await prisma.fiscalSeries.findMany({ where: { legalEntity: { in: [ENTITY, entity] } }, select: { id: true, nextNumber: true }, orderBy: { id: "asc" } });
    expect(await fiscal.reissueAsFullTaxInvoice(displayNumber, buyer, prod({ vatRuleConfirmed: false }))).toEqual({ kind: "refused", reason: "vat_rule_unconfirmed" });
    expect(await fiscal.reissueAsFullTaxInvoice(displayNumber, buyer, prod({ layoutProductionReady: false }))).toEqual({ kind: "refused", reason: "layout_pending" });
    // Control: with both gates open by default (G1, G2) the reissue reaches the series lock, and is refused there.
    expect(await fiscal.reissueAsFullTaxInvoice(displayNumber, buyer, prod())).toEqual({ kind: "refused", reason: "series_format" });
    // No number was taken, no document was written.
    expect(await prisma.fiscalSeries.findMany({ where: { legalEntity: { in: [ENTITY, entity] } }, select: { id: true, nextNumber: true }, orderBy: { id: "asc" } })).toEqual(seriesBefore);
    expect(await prisma.fiscalDocument.count({ where: { OR: [{ replacesId: id }, { refersToId: id }] } })).toBe(0);
    expect(await prisma.fiscalDocument.count({ where: { orderId: o.orderId } })).toBe(1);
  });

  /* -------------------------------------------------------------- reconciliation */

  it("reconciliation: a refunded total with no refunds row raises one staff alert, cleared once the rows match", async () => {
    // Captured 100.00; a dashboard refund of 50.00 moves the provider's total with no refunds row (saga.ts syncPayment).
    // The capture leaves room for staff to record that refund afterwards: the database cap counts the provider total
    // AND every non-failed row (migration 20261101140000), so a row equal to the whole capture could never be added.
    const o = await paidOrder({ grosses: [10000n] });
    await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 5000n, status: "partially_refunded" } });
    const r1 = await fiscal.reconcileRefunds(NOW, { paymentIds: [o.paymentId] });
    expect(r1).toMatchObject({ checked: 1, raised: 1 });
    await fiscal.reconcileRefunds(new Date(NOW.getTime() + 60_000), { paymentIds: [o.paymentId] });
    const open = await prisma.fiscalAttention.findMany({ where: { entityId: o.paymentId, resolvedAt: null } });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ entityKind: "payment", reason: "refund_without_refund_row" });
    expect(JSON.stringify(open[0].detail)).not.toMatch(/\d{3,}/);
    const { fiscalIncidents } = await import("../ops-alert.service");
    // Finding 8: a refund gap reaches the ops email only once it has lasted 15 minutes.
    expect((await fiscalIncidents(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() + 120_000))).find((i) => i.entityId === o.paymentId)).toBeUndefined();
    const incidents = await fiscalIncidents(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() + 16 * 60_000));
    expect(incidents.find((i) => i.entityId === o.paymentId)).toMatchObject({ kind: "fiscal_attention", entityKind: "payment", reason: "refund_without_refund_row" });
    // No document is issued from here.
    expect(await prisma.fiscalDocument.count({ where: { paymentId: o.paymentId, docType: "tax_credit_note" } })).toBe(0);
    // Staff record the refund properly: the check clears.
    await prisma.refund.create({ data: { id: uuidv7(), paymentId: o.paymentId, orderItemId: o.items[0], provider: "stripe", providerRefundId: `re_dash_${RUN}`, idempotencyKey: `zc-dash-${RUN}`, amountMinor: 5000n, currency: "AED", status: "succeeded", reason: "staff_recorded" } });
    expect(await fiscal.reconcileRefunds(new Date(NOW.getTime() + 120_000), { paymentIds: [o.paymentId] })).toMatchObject({ resolved: 1 });
  });

  it("reconciliation: an ordinary refund still in flight (row accepted, provider total already moved) raises nothing (finding 8)", async () => {
    const o = await paidOrder({ grosses: [5000n] });
    await prisma.refund.create({ data: { id: uuidv7(), paymentId: o.paymentId, orderItemId: o.items[0], provider: "stripe", providerRefundId: `re_fl_${RUN}`, idempotencyKey: `zc-fl-${RUN}`, amountMinor: 2000n, currency: "AED", status: "accepted", reason: "customer_cancel_request" } });
    await prisma.payment.update({ where: { id: o.paymentId }, data: { refundedMinor: 2000n, status: "partially_refunded" } });
    expect(await fiscal.reconcileRefunds(NOW, { paymentIds: [o.paymentId] })).toMatchObject({ checked: 1, raised: 0 });
    expect(await prisma.fiscalAttention.count({ where: { entityId: o.paymentId, resolvedAt: null } })).toBe(0);
  });

  /* -------------------------------------------------------------- drawing and serving */

  it("draws the fiscal file from its snapshot, serves it checked, refuses while switched off, re-draws a lost object identically", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder();
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    const fid = (r as { id: string }).id;
    const off = await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: envWith({}), fiscalDocumentIds: [fid] });
    expect(off.skipped).toBe("switch_off");
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ drawn: 1, failed: 0 });
    const file = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
    expect(file.storageKey).toMatch(/^(test|development)\/[0-9a-f]{32}$/);

    expect(await read.readServableGenerated(file.id, NOW, envWith({}))).toEqual({ kind: "unavailable", reason: "switch_off" });
    const ok = await read.readServableGenerated(file.id, NOW, on);
    expect(ok.kind).toBe("ok");
    if (ok.kind !== "ok") return;
    expect(sha256Of(ok.bytes)).toBe(file.sha256);
    expect(ok.document).toMatchObject({ orderId: o.orderId, kind: "tax_invoice", displayNumber: (r as { displayNumber: string }).displayNumber });

    // The object is lost: the read answers "re-drawing" and queues a new copy; drawn again it is byte-identical.
    await store.delete(file.storageKey!);
    expect(await read.readServableGenerated(file.id, NOW, on)).toEqual({ kind: "unavailable", reason: "redrawing" });
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ drawn: 1 });
    const again = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
    expect(again.id).not.toBe(file.id);
    expect(again.sha256).toBe(file.sha256);
    expect((await prisma.fiscalDocument.findUniqueOrThrow({ where: { id: fid } })).number).toBeGreaterThan(0n);
  });

  it("a fiscal file that fails for good raises a staff attention row; staff can re-queue it (finding 16)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder();
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    const fid = (r as { id: string }).id;
    const pending = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "pending" } });
    // The last allowed attempt, with a snapshot that cannot be drawn.
    await prisma.generatedDocument.update({ where: { id: pending.id }, data: { attempts: 4, snapshot: {} } });
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ failed: 1, drawn: 0 });
    expect((await prisma.generatedDocument.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("failed");
    const open = await prisma.fiscalAttention.findMany({ where: { entityId: o.ledgerId, resolvedAt: null } });
    expect(open.map((a) => a.reason)).toEqual(["fiscal_file_failed"]);
    // Staff fix the cause and re-queue: a new pending copy, the next version, the same number; the attention row closes.
    await prisma.generatedDocument.update({ where: { id: pending.id }, data: { snapshot: pending.snapshot as never } });
    expect(await generated.requeueFailedFiscalFile(fid, NOW)).toBe(true);
    expect(await generated.requeueFailedFiscalFile(fid, NOW)).toBe(false);
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ drawn: 1 });
    expect((await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } })).version).toBe(2);
    expect(await prisma.fiscalAttention.count({ where: { entityId: o.ledgerId, resolvedAt: null } })).toBe(0);
  });

  it("review 128 M1: a file is drawn with the layout its row names; version 1 is the plain layout, version 2 invoice layout 2, an unknown version fails closed", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const { pdfText } = await import("../../documents/generated/__tests__/pdf-text");
    const { LAYOUT_PENDING_BAND } = await import("../../documents/generated/layout/plain");
    const { INVOICE_LAYOUT_PRODUCER } = await import("../../documents/generated/layout/invoice");
    const { PDFDocument } = await import("@cantoo/pdf-lib");
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    const issue = async () => {
      const o = await paidOrder({ grosses: [5000n] });
      const fid = ((await fiscal.issueForLedgerEntry(o.ledgerId, deps())) as { id: string }).id;
      const pending = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "pending" } });
      // New documents are issued with the active layout.
      expect(pending.templateVersion).toBe(2);
      return { o, fid, pending };
    };
    const drawn = async (fid: string) => {
      const f = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
      const bytes = (await store.get(f.storageKey!, { maxBytes: 10 * 1024 * 1024 }))!;
      const producer = (await PDFDocument.load(bytes, { updateMetadata: false })).getProducer();
      return { text: (await pdfText(bytes)).join("\n"), producer };
    };

    // A stored version 1 row (drawn before invoice layout 2) is re-drawn with the plain layout.
    const v1 = await issue();
    await prisma.generatedDocument.update({ where: { id: v1.pending.id }, data: { templateVersion: 1 } });
    // A version 2 row is drawn with invoice layout 2.
    const v2 = await issue();
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [v1.fid, v2.fid] })).toMatchObject({ drawn: 2, failed: 0 });
    const one = await drawn(v1.fid);
    expect(one.text).toContain(LAYOUT_PENDING_BAND);
    expect(one.producer).toBe("OUTLYY documents (plain layout)");
    const two = await drawn(v2.fid);
    expect(two.text).not.toContain(LAYOUT_PENDING_BAND);
    expect(two.producer).toBe(INVOICE_LAYOUT_PRODUCER);

    // A version this build does not know is never drawn with another layout: on its last attempt it fails for good,
    // stores no file, and raises a staff attention row.
    const v99 = await issue();
    await prisma.generatedDocument.update({ where: { id: v99.pending.id }, data: { templateVersion: 99, attempts: 4 } });
    const objectsBefore = store.keys();
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [v99.fid] })).toMatchObject({ drawn: 0, failed: 1 });
    expect(await prisma.generatedDocument.findUniqueOrThrow({ where: { id: v99.pending.id } })).toMatchObject({ status: "failed", reasonCode: "template_unknown", storageKey: null, sha256: null });
    expect(await prisma.generatedDocument.count({ where: { fiscalDocumentId: v99.fid, status: "valid" } })).toBe(0);
    expect(store.keys()).toEqual(objectsBefore);
    const open = await prisma.fiscalAttention.findMany({ where: { entityId: v99.o.ledgerId, resolvedAt: null } });
    expect(open.map((a) => a.reason)).toEqual(["fiscal_file_failed"]);
  });

  it("the download route answers 404 for a bad id, an unknown id, a switched-off kind and a caller without access", async () => {
    const { GET } = await import("@/app/api/tickets/generated/[id]/route");
    const call = async (id: string) => {
      const res = await GET(new (await import("next/server")).NextRequest(`http://localhost:3000/api/tickets/generated/${id}`, { headers: { "x-forwarded-for": `10.9.${n % 250}.${(++n % 250) + 1}` } }), { params: Promise.resolve({ id }) });
      return res;
    };
    const file = await prisma.generatedDocument.findFirstOrThrow({ where: { kind: "tax_invoice", status: "valid", orderId: { in: (await prisma.order.findMany({ where: { leadName: { startsWith: `zz-c-${RUN}` } }, select: { id: true } })).map((x) => x.id) } } });
    for (const id of ["not-a-uuid", uuidv7(), file.id]) {
      const res = await call(id);
      expect(res.status, id).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    }
    process.env.FISCAL_DOCUMENTS_ENABLED = "true";
    resetEnvCache();
    try {
      // Switched on, but the caller has no session, grant or staff role.
      expect((await call(file.id)).status).toBe(404);
    } finally {
      delete process.env.FISCAL_DOCUMENTS_ENABLED;
      resetEnvCache();
    }
  });

  /* -------------------------------------------------------------- branded entry file */

  it("branded entry file from a SYNTHETIC supplier tickets PDF: switch off does nothing; on, one verified file; a reissue supersedes it", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const booking = await prisma.supplierBooking.create({
      data: {
        id: uuidv7(),
        orderId: o.orderId,
        orderItemId: o.items[0],
        supplierId,
        environment: "test",
        idempotencyKey: `zc-${RUN}-b`,
        clientRef: `OUTTD-ZC${RUN.toUpperCase()}`,
        bookingKind: "ticket_only",
        afterReserve: "await_payment",
        state: "confirmed",
        tourExternalId: "1",
        offerExternalId: "1",
        serviceDate: new Date("2027-02-20T00:00:00Z"),
        adults: 2,
        guestName: "Asha Specimen",
        expectedNetMinor: 1000n,
        expectedNetUsdMinor: 300n,
        supplierBookingId: "000000",
        confirmedAt: NOW,
        closedAt: NOW,
      },
    });
    // Two issued units (TKT-1 rows; the ciphertext is a placeholder, never read here).
    const codesDoc = await prisma.supplierDocument.create({ data: { id: uuidv7(), supplierBookingId: booking.id, orderId: o.orderId, orderItemId: o.items[0], kind: "ticket_codes", version: 1, status: "valid", source: "confirm_response", validatedAt: NOW } });
    for (const i of [0, 1]) {
      await prisma.supplierTicketCode.create({ data: { id: uuidv7(), documentId: codesDoc.id, supplierBookingId: booking.id, unitIndex: i, ticketFor: "adult", codeCiphertext: PLACEHOLDER_CIPHERTEXT, codeKeyId: "zz", codeHash: randomBytes(32).toString("hex") } });
    }
    const pdf = await syntheticSupplierPdf({ layout: [1, 1] });
    const key = `test/${randomBytes(16).toString("hex")}`;
    await store.put(key, pdf, "application/pdf");
    const src = await prisma.supplierDocument.create({
      data: { id: uuidv7(), supplierBookingId: booking.id, orderId: o.orderId, orderItemId: o.items[0], kind: "tickets_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: key, contentType: "application/pdf", byteSize: pdf.byteLength, sha256: sha256Of(pdf), validatedAt: NOW },
    });
    const scope = { sourceDocumentIds: [src.id] };
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: envWith({}), ...scope })).toMatchObject({ skipped: "switch_off" });
    expect(await prisma.generatedDocument.count({ where: { sourceDocumentId: src.id } })).toBe(0);

    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, ...scope })).toMatchObject({ drawn: 1, none: 0 });
    const file = await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id } });
    expect(file).toMatchObject({ kind: "entry_pdf", status: "valid", sourceSha256: src.sha256, orderItemId: o.items[0] });
    expect(JSON.stringify(file.snapshot)).not.toMatch(/SPECIMEN-NOT-VALID|placeholder|expectedNet/);
    // A second run does not make another.
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, ...scope })).toMatchObject({ drawn: 0 });
    expect((await read.readServableGenerated(file.id, NOW, on)).kind).toBe("ok");
    // Vouchers are not on the approved list yet (O12).
    expect(on.BRANDED_ENTRY_PDF_KINDS).toEqual(["tickets_pdf"]);

    // The supplier reissues: the old source is superseded, so the branded file is no longer served and is superseded.
    await prisma.supplierDocument.update({ where: { id: src.id }, data: { status: "superseded", invalidatedAt: NOW } });
    expect(await read.readServableGenerated(file.id, NOW, on)).toEqual({ kind: "unavailable", reason: "not_valid" });
    await generated.supersedeStaleEntries(NOW);
    expect((await prisma.generatedDocument.findUniqueOrThrow({ where: { id: file.id } })).status).toBe("superseded");
  }, 120_000);

  it("a cancelled booking hides its branded file from customers and supersedes it, like the operator's file (finding 3)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const { booking, src } = await entrySource(store, o);
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id] })).toMatchObject({ drawn: 1 });
    const file = await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id, status: "valid" } });
    const { ticketAccess } = await import("../capability.service");
    expect((await ticketAccess.documentOwner(src.id))?.customerVisible).toBe(true);
    expect((await read.generatedOwner(file.id))?.sourceDocumentId).toBe(src.id);

    // A verified cancellation (R-B5-8): the operator's file is hidden, and so is the branded one.
    await prisma.supplierBooking.update({ where: { id: booking.id }, data: { state: "cancelled" } });
    expect((await ticketAccess.documentOwner(src.id))?.customerVisible).toBe(false);
    expect(await read.readServableGenerated(file.id, NOW, on)).toEqual({ kind: "unavailable", reason: "not_valid" });
    await generated.supersedeStaleEntries(NOW);
    expect((await prisma.generatedDocument.findUniqueOrThrow({ where: { id: file.id } })).status).toBe("superseded");
    // And nothing new is made from it.
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id] })).toMatchObject({ drawn: 0, cover: 0, none: 0 });
    expect(await prisma.generatedDocument.count({ where: { sourceDocumentId: src.id, status: { in: ["pending", "valid"] } } })).toBe(0);
  }, 120_000);

  it("taking a kind off BRANDED_ENTRY_PDF_KINDS stops its files at serve time (finding 23); a lost object is made again (finding 15)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const { src } = await entrySource(store, o);
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id] })).toMatchObject({ drawn: 1 });
    const file = await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id, status: "valid" } });
    expect(await read.readServableGenerated(file.id, NOW, envWith({ BRANDED_ENTRY_PDF_ENABLED: true, BRANDED_ENTRY_PDF_KINDS: ["voucher_pdf"] }))).toEqual({ kind: "unavailable", reason: "switch_off" });
    // The stored object is lost: superseded at read, then made again with the next version.
    await store.delete(file.storageKey!);
    expect(await read.readServableGenerated(file.id, NOW, on)).toEqual({ kind: "unavailable", reason: "redrawing" });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id] })).toMatchObject({ drawn: 1 });
    const again = await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id, status: "valid" } });
    expect(again.id).not.toBe(file.id);
    expect(again.version).toBe(file.version + 1);
  }, 120_000);

  it("a code reader that cannot load claims nothing and is reported as waiting; a faulting file is retried, then failed and reported (findings 11, 13)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const { src } = await entrySource(store, o);
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true });
    const { DecoderUnavailableError } = await import("../../documents/generated/entry/code-decoder");
    const down = async () => {
      throw new DecoderUnavailableError("wasm_missing");
    };
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id], decoderReady: down })).toMatchObject({ skipped: "decoder_unavailable" });
    expect(await prisma.generatedDocument.count({ where: { sourceDocumentId: src.id } })).toBe(0);

    process.env.BRANDED_ENTRY_PDF_ENABLED = "true";
    resetEnvCache();
    try {
      const { entryFileIncidents, ENTRY_FILE_WAIT_ALERT_MS } = await import("../ops-alert.service");
      const waiting = await entryFileIncidents(new Date(NOW.getTime() - 3600_000), new Date(NOW.getTime() + ENTRY_FILE_WAIT_ALERT_MS + 60_000));
      expect(waiting.find((i) => i.entityId === src.id)).toMatchObject({ kind: "entry_file_waiting", entityKind: "supplier_document" });

      // Reads that throw: a fault, retried with a back-off, failed for good on the third attempt.
      const failing = new FailingReadStore();
      const times = [NOW, new Date(NOW.getTime() + 3 * 60_000), new Date(NOW.getTime() + 8 * 60_000)];
      for (const t of times) await generated.generatePendingEntries({ store: failing, now: t, max: 3, e: on, sourceDocumentIds: [src.id], decoderReady: async () => {} });
      const row = await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id } });
      expect(row).toMatchObject({ status: "failed", reasonCode: "fault_generate_error", attempts: 3 });
      // Not picked again for this source version.
      expect(await generated.generatePendingEntries({ store, now: new Date(NOW.getTime() + 3600_000), max: 3, e: on, sourceDocumentIds: [src.id] })).toMatchObject({ drawn: 0, failed: 0 });
      const failed = await entryFileIncidents(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() + 3600_000));
      expect(failed.find((i) => i.entityId === src.id && i.kind === "entry_file_failed")).toMatchObject({ reason: "fault_generate_error" });
    } finally {
      delete process.env.BRANDED_ENTRY_PDF_ENABLED;
      resetEnvCache();
    }
  }, 120_000);

  it("a row whose last attempt never returned is failed, not claimed again for ever (re-review N6)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    // Fiscal: a pending file at the attempt limit with an expired lock (the function was killed mid-draw).
    const o = await paidOrder();
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    const fid = (r as { id: string }).id;
    const pending = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "pending" } });
    await prisma.generatedDocument.update({ where: { id: pending.id }, data: { attempts: 5, lockedUntil: new Date(NOW.getTime() - 60_000) } });
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true, BRANDED_ENTRY_PDF_ENABLED: true });
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ failed: 1, drawn: 0 });
    expect(await prisma.generatedDocument.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: "failed", reasonCode: "fault_timeout" });
    expect((await prisma.fiscalAttention.findMany({ where: { entityId: o.ledgerId, resolvedAt: null } })).map((a) => a.reason)).toEqual(["fiscal_file_failed"]);
    // Entry: the same for a claimed row at the limit.
    const e2 = await paidOrder({ grosses: [5000n] });
    const { src } = await entrySource(store, e2);
    await prisma.generatedDocument.create({
      data: { id: uuidv7(), kind: "entry_pdf", orderId: e2.orderId, orderItemId: e2.items[0], sourceDocumentId: src.id, sourceSha256: src.sha256, templateVersion: 1, status: "pending", attempts: generated.ENTRY_MAX_ATTEMPTS, lockedUntil: new Date(NOW.getTime() - 60_000) },
    });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id], decoderReady: async () => {} })).toMatchObject({ failed: 1, drawn: 0 });
    expect(await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id } })).toMatchObject({ status: "failed", reasonCode: "fault_timeout" });
  }, 120_000);

  it("a file that faults the reader while the reader still works is the file's fault: retried, then failed (re-review N7)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const { src } = await entrySource(store, o);
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true });
    const { DecoderUnavailableError } = await import("../../documents/generated/entry/code-decoder");
    const faulting = () => ({
      async decode(): Promise<never> {
        throw new DecoderUnavailableError("read_failed");
      },
    });
    const run = (t: Date, works: boolean) => generated.generatePendingEntries({ store, now: t, max: 3, e: on, sourceDocumentIds: [src.id], decoderReady: async () => {}, decoder: faulting, decoderWorks: async () => works });
    // Reader down (the known-good decode fails too): the attempt is given back, nothing is failed.
    expect(await run(NOW, false)).toMatchObject({ failed: 0, retried: 1 });
    expect(await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id } })).toMatchObject({ status: "pending", attempts: 0, reasonCode: "decoder_unavailable" });
    // Reader fine, this file faults it every time: counted, failed for good on the third attempt.
    for (const minutes of [6, 9, 14]) await run(new Date(NOW.getTime() + minutes * 60_000), true);
    expect(await prisma.generatedDocument.findFirstOrThrow({ where: { sourceDocumentId: src.id } })).toMatchObject({ status: "failed", reasonCode: "fault_decoder", attempts: 3 });
  }, 120_000);

  it("a second source of an item that already has a live entry file waits and never takes a place in the run (re-review N8)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const { booking, src } = await entrySource(store, o);
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true, BRANDED_ENTRY_PDF_KINDS: ["tickets_pdf", "voucher_pdf"] });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [src.id] })).toMatchObject({ drawn: 1 });
    const pdf = await syntheticSupplierPdf({ layout: [1, 1] });
    const key = `test/${randomBytes(16).toString("hex")}`;
    await store.put(key, pdf, "application/pdf");
    const voucher = await prisma.supplierDocument.create({
      data: { id: uuidv7(), supplierBookingId: booking.id, orderId: o.orderId, orderItemId: o.items[0], kind: "voucher_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: key, contentType: "application/pdf", byteSize: pdf.byteLength, sha256: sha256Of(pdf), validatedAt: NOW },
    });
    expect(await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [voucher.id] })).toMatchObject({ drawn: 0, cover: 0, none: 0, failed: 0 });
    expect(await prisma.generatedDocument.count({ where: { sourceDocumentId: voucher.id } })).toBe(0);
  }, 120_000);

  it("each entry file is claimed just before it is processed: a file that never returns holds only its own claim (re-review D1)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const a = await entrySource(store, await paidOrder({ grosses: [5000n] }));
    const b = await entrySource(store, await paidOrder({ grosses: [5000n] }));
    // A is older, so it is processed first.
    await prisma.supplierDocument.update({ where: { id: a.src.id }, data: { validatedAt: new Date(NOW.getTime() - 60_000) } });
    const rowsOfBWhenAIsRead: number[] = [];
    // The read of A's file stands for the moment a hang or a kill would strike: B must not be claimed yet.
    class WatchingStore extends MemoryDocumentStore {
      override async get(key: string, opts: { maxBytes: number }): Promise<Uint8Array | null> {
        if (key === a.src.storageKey) rowsOfBWhenAIsRead.push(await prisma.generatedDocument.count({ where: { sourceDocumentId: b.src.id } }));
        return store.get(key, opts);
      }
    }
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true });
    const out = await generated.generatePendingEntries({ store: new WatchingStore(), now: NOW, max: 3, e: on, sourceDocumentIds: [a.src.id, b.src.id], decoderReady: async () => {} });
    expect(rowsOfBWhenAIsRead).toEqual([0]);
    expect(out).toMatchObject({ drawn: 2 });
  }, 120_000);

  it("a second source of an item whose first file ended as a cover page is never processed: one item, one live file (re-review E1)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    // B: the operator's tickets PDF with its codes (would become an entry_pdf).
    const { booking, src: b } = await entrySource(store, o);
    // A: an older voucher PDF of the same item with no code at all (becomes a cover_page).
    const pdf = await syntheticSupplierPdf({ layout: [0] });
    const key = `test/${randomBytes(16).toString("hex")}`;
    await store.put(key, pdf, "application/pdf");
    const a = await prisma.supplierDocument.create({
      data: { id: uuidv7(), supplierBookingId: booking.id, orderId: o.orderId, orderItemId: o.items[0], kind: "voucher_pdf", version: 1, status: "valid", source: "pdf_download", storageKey: key, contentType: "application/pdf", byteSize: pdf.byteLength, sha256: sha256Of(pdf), validatedAt: new Date(NOW.getTime() - 60_000) },
    });
    const on = envWith({ BRANDED_ENTRY_PDF_ENABLED: true, BRANDED_ENTRY_PDF_KINDS: ["tickets_pdf", "voucher_pdf"] });
    // Both sources are in the run's fresh list; A is processed first and ends as a valid cover page.
    const out = await generated.generatePendingEntries({ store, now: NOW, max: 3, e: on, sourceDocumentIds: [a.id, b.id] });
    expect(out).toMatchObject({ cover: 1, drawn: 0 });
    expect(await prisma.generatedDocument.count({ where: { sourceDocumentId: b.id } })).toBe(0);
    const live = await prisma.generatedDocument.findMany({ where: { orderItemId: o.items[0], status: { in: ["pending", "valid"] } } });
    expect(live.map((g) => [g.kind, g.sourceDocumentId])).toEqual([["cover_page", a.id]]);
    // A later run (an overlapping run's stale list) still leaves B alone.
    expect(await generated.generatePendingEntries({ store, now: new Date(NOW.getTime() + 60_000), max: 3, e: on, sourceDocumentIds: [b.id] })).toMatchObject({ drawn: 0, cover: 0, none: 0, failed: 0 });
    expect(await prisma.generatedDocument.count({ where: { sourceDocumentId: b.id } })).toBe(0);
  }, 120_000);

  /* -------------------------------------------------------------- payment email */

  it("payment email: once per order, ids-only row, no link, no attachment while the fiscal switch is off", async () => {
    const o = await paidOrder();
    sent.length = 0;
    const r = await notifications.notificationService.onPaymentCaptured({ orderId: o.orderId, paymentId: o.paymentId }, NOW);
    expect(r?.outcome).toBe("sent");
    const row = await prisma.notification.findUniqueOrThrow({ where: { id: r!.id } });
    expect(row.event).toBe("PAYMENT_RECEIVED");
    expect(row.payload).toEqual({ kind: "payment_message", orderId: o.orderId, paymentId: o.paymentId, attachGeneratedDocumentId: null });
    expect(sent).toHaveLength(1);
    expect(sent[0].key).toBe(row.id);
    expect(sent[0].msg.text).toContain("This email is not your entry ticket.");
    expect(sent[0].msg.text).toContain("AED 420.00");
    expect(sent[0].msg.html).not.toMatch(/<a\s/i);
    expect(sent[0].msg.attachments).toBeUndefined();
    const again = await notifications.notificationService.onPaymentCaptured({ orderId: o.orderId, paymentId: o.paymentId }, NOW);
    expect(again).toMatchObject({ id: r!.id, duplicate: true });
    expect(sent).toHaveLength(1);
    // The sweep (scoped) finds nothing left to send for it.
    expect(await notifications.notificationService.sweepPaymentReceived(new Date(NOW.getTime() + 60_000), 25, { orderIds: [o.orderId] })).toMatchObject({ scanned: 0 });
    // No email address: nothing.
    const silent = await paidOrder({ email: null });
    expect(await notifications.notificationService.onPaymentCaptured({ orderId: silent.orderId, paymentId: silent.paymentId }, NOW)).toBeNull();
  });

  it("payment email sweep: a recent capture with no email yet gets one; an old capture never does", async () => {
    const recent = await paidOrder();
    sent.length = 0;
    const s1 = await notifications.notificationService.sweepPaymentReceived(new Date(NOW.getTime() + 5 * 60_000), 25, { orderIds: [recent.orderId] });
    expect(s1).toMatchObject({ scanned: 1, sent: 1 });
    const old = await paidOrder();
    const s2 = await notifications.notificationService.sweepPaymentReceived(new Date(NOW.getTime() + 2 * 3600_000), 25, { orderIds: [old.orderId] });
    expect(s2).toMatchObject({ scanned: 0 });
  });

  it("payment email attaches the combined invoice only when the switch is on and the file exists (O8)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder();
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    const fid = (r as { id: string }).id;
    process.env.FISCAL_DOCUMENTS_ENABLED = "true";
    resetEnvCache();
    try {
      await generated.drawPendingFiscal({ store, now: NOW, max: 5, fiscalDocumentIds: [fid] });
      sent.length = 0;
      const res = await notifications.notificationService.onPaymentCaptured({ orderId: o.orderId, paymentId: o.paymentId }, NOW);
      expect(res?.outcome).toBe("sent");
      expect(sent).toHaveLength(1);
      const att = sent[0].msg.attachments ?? [];
      expect(att).toHaveLength(1);
      expect(att[0].filename).toBe(`OUTLYY-tax-invoice-${(r as { displayNumber: string }).displayNumber}.pdf`);
      expect(Buffer.from(att[0].content).subarray(0, 5).toString()).toBe("%PDF-");
      expect(sent[0].msg.text).toContain((r as { displayNumber: string }).displayNumber);
      // The payment email carried the invoice: no follow-up invoice email for it.
      expect(await notifications.notificationService.sweepInvoiceIssued(new Date(NOW.getTime() + 60_000), 5, { orderIds: [o.orderId] })).toMatchObject({ scanned: 0 });
    } finally {
      delete process.env.FISCAL_DOCUMENTS_ENABLED;
      resetEnvCache();
    }
  });

  it("follow-up invoice email: an invoice drawn after the payment email is sent once, attached, only with the fiscal switch on (finding 14)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder();
    sent.length = 0;
    // The payment email goes first, before any invoice exists.
    expect((await notifications.notificationService.onPaymentCaptured({ orderId: o.orderId, paymentId: o.paymentId }, NOW))?.outcome).toBe("sent");
    expect(sent[0].msg.attachments).toBeUndefined();
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    const fid = (r as { id: string }).id;
    const later = new Date(NOW.getTime() + 2 * 60_000);
    // Fiscal switch off: nothing.
    expect(await notifications.notificationService.sweepInvoiceIssued(later, 5, { orderIds: [o.orderId] })).toMatchObject({ skipped: "switch_off" });
    process.env.FISCAL_DOCUMENTS_ENABLED = "true";
    resetEnvCache();
    try {
      await generated.drawPendingFiscal({ store, now: NOW, max: 5, fiscalDocumentIds: [fid] });
      sent.length = 0;
      // Re-review N5: the fiscal switch alone never starts customer email; the payment email switch gates it too.
      process.env.PAYMENT_RECEIVED_EMAIL_ENABLED = "false";
      resetEnvCache();
      expect(await notifications.notificationService.sweepInvoiceIssued(later, 5, { orderIds: [o.orderId] })).toMatchObject({ skipped: "switch_off" });
      process.env.PAYMENT_RECEIVED_EMAIL_ENABLED = "true";
      resetEnvCache();
      // The window is on the capture time (owner answer D4: seven days): past it, nothing; three days in, sent.
      expect(notifications.INVOICE_ISSUED_WINDOW_MS).toBe(7 * 24 * 3600_000);
      expect(await notifications.notificationService.sweepInvoiceIssued(new Date(NOW.getTime() + notifications.INVOICE_ISSUED_WINDOW_MS + 60_000), 5, { orderIds: [o.orderId] })).toMatchObject({ scanned: 0 });
      expect(await notifications.notificationService.sweepInvoiceIssued(new Date(NOW.getTime() + 3 * 24 * 3600_000), 5, { orderIds: [o.orderId] })).toMatchObject({ scanned: 1, sent: 1 });
      expect(sent).toHaveLength(1);
      expect(sent[0].msg.subject).toContain((r as { displayNumber: string }).displayNumber);
      expect(sent[0].msg.text).toContain("This email is not your entry ticket.");
      expect(sent[0].msg.text).not.toContain("separate email");
      expect(sent[0].msg.html).not.toMatch(/<a\s/i);
      expect(sent[0].msg.attachments?.[0].filename).toBe(`OUTLYY-tax-invoice-${(r as { displayNumber: string }).displayNumber}.pdf`);
      // Once per invoice.
      expect(await notifications.notificationService.sweepInvoiceIssued(new Date(NOW.getTime() + 3 * 24 * 3600_000 + 60_000), 5, { orderIds: [o.orderId] })).toMatchObject({ scanned: 0 });
      expect(sent).toHaveLength(1);
    } finally {
      delete process.env.FISCAL_DOCUMENTS_ENABLED;
      resetEnvCache();
    }
  });

  it("invoice emails: orders that must be skipped never hold the run's places (re-review D2)", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    process.env.FISCAL_DOCUMENTS_ENABLED = "true";
    resetEnvCache();
    try {
      const orders: Awaited<ReturnType<typeof paidOrder>>[] = [];
      // Five that must be skipped (oldest first), then one that must be mailed.
      for (let i = 0; i < 6; i++) orders.push(await paidOrder({ grosses: [5000n], email: i === 0 ? null : undefined }));
      for (const o of orders) {
        const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
        await generated.drawPendingFiscal({ store, now: NOW, max: 5, fiscalDocumentIds: [(r as { id: string }).id] });
      }
      const [, cancelled, refunding, refunded, endedOrder, good] = orders;
      await prisma.order.update({ where: { id: cancelled.orderId }, data: { status: "cancelled" } });
      await prisma.refund.create({ data: { id: uuidv7(), paymentId: refunding.paymentId, orderItemId: refunding.items[0], provider: "stripe", providerRefundId: `re_d2a_${RUN}`, idempotencyKey: `zc-d2a-${RUN}`, amountMinor: 5000n, currency: "AED", status: "requested", reason: "supplier_failed" } });
      await prisma.payment.update({ where: { id: refunded.paymentId }, data: { refundedMinor: 1000n, status: "partially_refunded" } });
      await prisma.order.update({ where: { id: endedOrder.orderId }, data: { status: "refunded" } });
      sent.length = 0;
      const out = await notifications.notificationService.sweepInvoiceIssued(new Date(NOW.getTime() + 2 * 60_000), 1, { orderIds: orders.map((o) => o.orderId) });
      // With one place per run, the only order selected is the one that can be mailed.
      expect(out).toMatchObject({ scanned: 1, sent: 1 });
      expect(sent).toHaveLength(1);
      expect((await prisma.notification.findMany({ where: { orderId: { in: orders.map((o) => o.orderId) }, event: "INVOICE_ISSUED" } })).map((n) => n.orderId)).toEqual([good.orderId]);
    } finally {
      delete process.env.FISCAL_DOCUMENTS_ENABLED;
      resetEnvCache();
    }
  }, 120_000);

  it("payment email kill switch: off writes and sends nothing, and a row already written is not sent (PAYMENT_RECEIVED_EMAIL_ENABLED)", async () => {
    const o = await paidOrder();
    sent.length = 0;
    process.env.PAYMENT_RECEIVED_EMAIL_ENABLED = "false";
    resetEnvCache();
    try {
      expect(await notifications.notificationService.onPaymentCaptured({ orderId: o.orderId, paymentId: o.paymentId }, NOW)).toBeNull();
      expect(await notifications.notificationService.sweepPaymentReceived(new Date(NOW.getTime() + 60_000), 5, { orderIds: [o.orderId] })).toMatchObject({ skipped: "switch_off", scanned: 0 });
      expect(await prisma.notification.count({ where: { orderId: o.orderId, event: "PAYMENT_RECEIVED" } })).toBe(0);
    } finally {
      process.env.PAYMENT_RECEIVED_EMAIL_ENABLED = "true";
      resetEnvCache();
    }
    expect(sent).toHaveLength(0);
  });

  it("no payment email for an order whose money is being refunded, and only captured items are listed (finding 9)", async () => {
    sent.length = 0;
    // The supplier failed after capture and the saga started the refund: no "we have received your payment".
    const refunding = await paidOrder({ grosses: [5000n] });
    await prisma.refund.create({ data: { id: uuidv7(), paymentId: refunding.paymentId, orderItemId: refunding.items[0], provider: "stripe", providerRefundId: `re_auto_${RUN}`, idempotencyKey: `zc-auto-${RUN}`, amountMinor: 5000n, currency: "AED", status: "requested", reason: "supplier_failed" } });
    expect(await notifications.notificationService.onPaymentCaptured({ orderId: refunding.orderId, paymentId: refunding.paymentId }, NOW)).toBeNull();
    expect(await notifications.notificationService.sweepPaymentReceived(new Date(NOW.getTime() + 60_000), 5, { orderIds: [refunding.orderId] })).toMatchObject({ sent: 0 });
    const cancelled = await paidOrder({ grosses: [5000n] });
    await prisma.order.update({ where: { id: cancelled.orderId }, data: { status: "cancelled" } });
    expect(await notifications.notificationService.onPaymentCaptured({ orderId: cancelled.orderId, paymentId: cancelled.paymentId }, NOW)).toBeNull();
    expect(sent).toHaveLength(0);
    // A partial capture: the item rejected before it is not listed.
    const partial = await paidOrder({ grosses: [40000n, 2000n], captured: 40000n });
    await prisma.orderItem.update({ where: { id: partial.items[1] }, data: { status: "rejected" } });
    expect((await notifications.notificationService.onPaymentCaptured({ orderId: partial.orderId, paymentId: partial.paymentId }, NOW))?.outcome).toBe("sent");
    expect(sent[0].msg.text).toContain("Specimen Activity 1");
    expect(sent[0].msg.text).not.toContain("Specimen Activity 2");
  });
  /* -------------------------------------------------------------- erasure (A13) */

  it("A13: erasure blanks the buyer on the fiscal documents and redraws the PDF without the name; entry snapshots lose the guest and hotel", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const erasure = await import("../../repositories/generated-document-erasure");
    const { pdfText } = await import("../../documents/generated/__tests__/pdf-text");
    const o = await paidOrder({ grosses: [5000n] });
    const r = await fiscal.issueForLedgerEntry(o.ledgerId, deps());
    const fid = (r as { id: string; displayNumber: string }).id;
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ drawn: 1 });
    const first = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
    // A new document is issued and drawn with the active layout (invoice layout 2).
    expect(first.templateVersion).toBe(2);
    expect((await pdfText((await store.get(first.storageKey!, { maxBytes: 10 * 1024 * 1024 }))!)).join("\n")).toContain("Asha Specimen");
    // An entry file of the same order with the lead guest and the pickup hotel in its snapshot.
    const { src } = await entrySource(store, o);
    const entryBytes = await syntheticSupplierPdf({ layout: [0] });
    const entryKey = `test/${randomBytes(16).toString("hex")}`;
    await store.put(entryKey, entryBytes, "application/pdf");
    const entry = await prisma.generatedDocument.create({
      data: {
        id: uuidv7(), kind: "cover_page", orderId: o.orderId, orderItemId: o.items[0], sourceDocumentId: src.id, sourceSha256: src.sha256!, version: 1, templateVersion: 1, status: "valid",
        storageKey: entryKey, contentType: "application/pdf", byteSize: entryBytes.byteLength, sha256: sha256Of(entryBytes), validatedAt: NOW,
        snapshot: { activity: "Specimen Activity 1", leadGuest: "Asha Specimen", where: "Pickup from Specimen Hotel at 08:00 Dubai time", bookingReference: o.reference },
      },
    });
    const before = await prisma.fiscalDocument.findUniqueOrThrow({ where: { id: fid } });

    const out = await prisma.$transaction((tx) => erasure.eraseGeneratedForOrders(tx, [o.orderId], NOW));
    expect(out).toMatchObject({ fiscalParties: 1, generatedDocuments: 2 });
    expect(out.storageObjects.map((x) => x.storageKey).sort()).toEqual([first.storageKey, entryKey].sort());
    const party = await prisma.fiscalDocumentParty.findUniqueOrThrow({ where: { fiscalDocumentId: fid } });
    expect(party).toMatchObject({ buyerName: null, buyerEmail: null, buyerAddress: null, buyerTrn: null });
    expect(party.erasedAt).not.toBeNull();
    // Number, dates, lines, VAT and totals stay (the row is append-only anyway).
    const after = await prisma.fiscalDocument.findUniqueOrThrow({ where: { id: fid } });
    expect(after).toEqual(before);
    expect(await prisma.generatedDocument.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: "superseded", reasonCode: "erased" });
    const e2 = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: entry.id } });
    expect(e2).toMatchObject({ status: "superseded", reasonCode: "erased" });
    expect(e2.snapshot).toMatchObject({ activity: "Specimen Activity 1", leadGuest: null, where: null, bookingReference: o.reference });
    // The queued copy is drawn again under the same number, without the name.
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] })).toMatchObject({ drawn: 1 });
    const redrawn = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
    expect(redrawn.version).toBe(first.version + 1);
    // The re-draw keeps the layout that first drew the document.
    expect(redrawn.templateVersion).toBe(first.templateVersion);
    const text = (await pdfText((await store.get(redrawn.storageKey!, { maxBytes: 10 * 1024 * 1024 }))!)).join("\n");
    expect(text).toContain(before.displayNumber);
    expect(text).not.toContain("Asha Specimen");
    // After the objects are deleted, the rows forget their keys; a second erasure changes nothing.
    for (const x of out.storageObjects) {
      await store.delete(x.storageKey);
      await erasure.forgetGeneratedStorageKey(x.generatedDocumentId, x.storageKey);
    }
    expect((await prisma.generatedDocument.findUniqueOrThrow({ where: { id: first.id } })).storageKey).toBeNull();
    expect(await prisma.$transaction((tx) => erasure.eraseGeneratedForOrders(tx, [o.orderId], NOW))).toMatchObject({ fiscalParties: 0, generatedDocuments: 0, storageObjects: [] });
    expect(erasure.scrubEntrySnapshot({ leadGuest: null, where: "Specimen Station" })).toBeNull();
  }, 60_000);
  /* -------------------------------------------------------------- pre-launch round 2 (review 109c, owner C-P1 to C-P4) */

  const staffActor = (): import("../../lib/actor").Actor => ({ type: "admin", id: uuidv7(), roles: ["finance"], permissions: new Set(["payments.reconcile"]) });
  const fixtureTrn = () => ["1", "0".repeat(13), "7"].join("");

  it("C-P1: an INR-paid order is invoiced in AED at the staff-entered CBUAE rate of its capture date; credits net to zero; a used rate cannot change", async () => {
    const { createFiscalStaffService } = await import("../fiscal-staff.service");
    const staff = createFiscalStaffService({ stepUp: async () => null, env: () => envWith({}) });
    await prisma.setting.deleteMany({ where: { key: { in: [RATE_KEY, JUMP_RATE_KEY] } } });
    const o = await paidOrder({ currency: "INR", grosses: [40000n, 2000n] });
    expect(await fiscal.issueForLedgerEntry(o.ledgerId, deps())).toEqual({ kind: "blocked", reason: "fx_rate_missing" });
    const o2 = await paidOrder({ currency: "INR", grosses: [10000n] });
    expect(await fiscal.issueForLedgerEntry(o2.ledgerId, deps())).toEqual({ kind: "blocked", reason: "fx_rate_missing" });
    // R7: every held INR capture keeps its own row, but staff are alerted once for the day.
    const { fiscalIncidents } = await import("../ops-alert.service");
    expect((await fiscalIncidents(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() + 1000))).filter((i) => i.reason === "fx_rate_missing")).toHaveLength(1);
    expect(await prisma.fiscalAttention.count({ where: { entityId: { in: [o.ledgerId, o2.ledgerId] }, reason: "fx_rate_missing", resolvedAt: null } })).toBe(2);
    // Staff enter the rate (validated, step-up, audited); a future date and an implausible rate are refused.
    await expect(staff.recordCbuaeRate(staffActor(), { date: "2027-02-15", aedPerInr: "0.0435", totpCode: "000000" }, NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(staff.recordCbuaeRate(staffActor(), { date: "2027-02-14", aedPerInr: "4.35", totpCode: "000000" }, NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await staff.recordCbuaeRate(staffActor(), { date: "2027-02-14", aedPerInr: "0.0435", totpCode: "000000" }, NOW)).toEqual({ date: "2027-02-14", aedPerInr: "0.04350000", replaced: null });
    expect((await fiscal.issueForLedgerEntry(o.ledgerId, deps())).kind).toBe("issued");
    const doc = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: o.ledgerId }, include: { files: true } });
    // INR 400.00 → AED 17.40 (VAT 0.83), INR 20.00 → AED 0.87 (VAT 0.04). Every amount in AED.
    expect(doc).toMatchObject({ currency: "AED", grossMinor: 1827n, vatMinor: 87n, netMinor: 1740n });
    const lines = doc.lines as unknown as import("../../documents/generated/fiscal/snapshot").FiscalLine[];
    expect(lines.map((l) => [l.grossMinor, l.source?.grossMinor, l.source?.aedPerInr, l.source?.rateDate, l.source?.rateSource])).toEqual([
      ["1740", "40000", "0.04350000", "2027-02-14", "CBUAE"],
      ["87", "2000", "0.04350000", "2027-02-14", "CBUAE"],
    ]);
    expect((doc.files[0].snapshot as { fx?: unknown }).fx).toEqual({ from: "INR", aedPerInr: "0.04350000", rateDate: "2027-02-14", source: "CBUAE" });
    // Two INR refunds of item 1 at the invoice's own rate: the second takes the exact AED remainder.
    const r1 = await settledRefund(o, 0, 20000n, { currency: "INR" });
    const r2 = await settledRefund(o, 0, 20000n, { currency: "INR" });
    expect((await fiscal.issueForLedgerEntry(r1.ledgerId, deps())).kind).toBe("issued");
    expect((await fiscal.issueForLedgerEntry(r2.ledgerId, deps())).kind).toBe("issued");
    const c1 = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: r1.ledgerId } });
    const c2 = await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: r2.ledgerId } });
    expect([c1.grossMinor, c1.vatMinor, c2.grossMinor, c2.vatMinor]).toEqual([870n, 41n, 870n, 42n]);
    expect(c1.currency).toBe("AED");
    // Review 109e S3: o's row is resolved now; the day still has exactly one incident (keyed on the day's first row).
    expect((await fiscalIncidents(new Date(NOW.getTime() - 1000), new Date(NOW.getTime() + 1000))).filter((i) => i.reason === "fx_rate_missing")).toHaveLength(1);
    // Review 109e S2: a rate more than 5 % from the last entered one needs a confirmation.
    await expect(staff.recordCbuaeRate(staffActor(), { date: "2027-02-12", aedPerInr: "0.0480", totpCode: "000000" }, NOW)).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "rate_jump_unconfirmed", previous: "0.04350000" } });
    expect(await prisma.setting.count({ where: { key: JUMP_RATE_KEY } })).toBe(0);
    expect(await staff.recordCbuaeRate(staffActor(), { date: "2027-02-12", aedPerInr: "0.0480", totpCode: "000000", confirmJump: true }, NOW)).toMatchObject({ aedPerInr: "0.04800000" });
    // The rate is now part of documents: it cannot be changed.
    await expect(staff.recordCbuaeRate(staffActor(), { date: "2027-02-14", aedPerInr: "0.0436", totpCode: "000000" }, NOW)).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "rate_in_use" } });
    // A refused code: nothing written.
    const refusing = createFiscalStaffService({ stepUp: async () => "invalid_code", env: () => envWith({}) });
    await expect(refusing.recordCbuaeRate(staffActor(), { date: "2027-02-13", aedPerInr: "0.0435", totpCode: "000000" }, NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await prisma.setting.count({ where: { key: "fiscal.cbuae_aed_per_inr.2027-02-13" } })).toBe(0);
  });

  it("C-P2: staff reissue a simplified invoice as a full tax invoice: a cancelling credit note and a new invoice under the next numbers, the buyer's TRN printed", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const { createFiscalStaffService } = await import("../fiscal-staff.service");
    const { pdfText } = await import("../../documents/generated/__tests__/pdf-text");
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    const staff = createFiscalStaffService({ stepUp: async () => null, env: () => on });
    const o = await paidOrder({ grosses: [40000n, 2000n] });
    const inv = (await fiscal.issueForLedgerEntry(o.ledgerId, deps())) as { id: string; displayNumber: string };
    const trn = fixtureTrn();
    const input = { displayNumber: inv.displayNumber, legalName: "Specimen Trading LLC", trn, address: "Specimen Tower 1, Business Bay, Dubai", totpCode: "000000" };
    // Validation, step-up and the switch come first.
    await expect(staff.reissueFullTaxInvoice(staffActor(), { ...input, trn: "123" }, NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED", details: { fields: { trn: expect.any(String) } } });
    await expect(createFiscalStaffService({ stepUp: async () => "invalid_code", env: () => on }).reissueFullTaxInvoice(staffActor(), input, NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(createFiscalStaffService({ stepUp: async () => null, env: () => envWith({}) }).reissueFullTaxInvoice(staffActor(), input, NOW)).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "switch_off" } });
    const noPermission = { ...staffActor(), permissions: new Set<string>() };
    await expect(staff.reissueFullTaxInvoice(noPermission, input, NOW)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const invSeries = await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_invoice" } });
    const cnSeries = await prisma.fiscalSeries.findFirstOrThrow({ where: { legalEntity: ENTITY, docType: "tax_credit_note" } });
    const out = await staff.reissueFullTaxInvoice(staffActor(), input, NOW);
    expect(out.cancelled.displayNumber).toBe(inv.displayNumber);
    expect(out.invoice.displayNumber).toBe(fiscal.displayNumberOf(PREFIX, invSeries.nextNumber, 6));
    expect(out.creditNote.displayNumber).toBe(fiscal.displayNumberOf(CN_PREFIX, cnSeries.nextNumber, 6));
    const original = await prisma.fiscalDocument.findUniqueOrThrow({ where: { id: inv.id } });
    const cn = await prisma.fiscalDocument.findUniqueOrThrow({ where: { id: out.creditNote.id }, include: { party: true } });
    const full = await prisma.fiscalDocument.findUniqueOrThrow({ where: { id: out.invoice.id }, include: { party: true } });
    expect(cn).toMatchObject({ docType: "tax_credit_note", issueReason: "reissue_cancel", refersToId: inv.id, refundId: null, ledgerEntryId: null, grossMinor: original.grossMinor, vatMinor: original.vatMinor });
    expect(full).toMatchObject({ docType: "tax_invoice", issueReason: "reissue_full", replacesId: inv.id, ledgerEntryId: null, grossMinor: original.grossMinor, vatMinor: original.vatMinor, supplyDate: original.supplyDate });
    expect(JSON.stringify(full.lines)).toBe(JSON.stringify(original.lines));
    expect(full.party).toMatchObject({ buyerName: "Specimen Trading LLC", buyerTrn: trn, buyerAddress: "Specimen Tower 1, Business Bay, Dubai", buyerEmail: null });
    // Audit names fields and numbers only.
    const auditRow = await prisma.auditLog.findFirstOrThrow({ where: { action: "fiscal.reissued_full", entityId: inv.displayNumber }, orderBy: { createdAt: "desc" } });
    expect(JSON.stringify(auditRow.after)).not.toContain(trn);
    // Both files drawn: the full invoice carries the TRN, the credit note says no money was refunded.
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [cn.id, full.id] })).toMatchObject({ drawn: 2 });
    const textOf = async (id: string) => {
      const f = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: id, status: "valid" } });
      return (await pdfText((await store.get(f.storageKey!, { maxBytes: 10 * 1024 * 1024 }))!)).join("\n");
    };
    const fullText = await textOf(full.id);
    for (const t of ["Tax Invoice", full.displayNumber, "Specimen Trading LLC", trn, "Customer address", inv.displayNumber]) expect(fullText, t).toContain(t);
    expect(fullText).not.toContain("Tax Invoice / Receipt");
    expect(await textOf(cn.id)).toContain("No money was refunded.");
    // Once only; a later refund is credited against the full invoice.
    await expect(staff.reissueFullTaxInvoice(staffActor(), input, NOW)).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "already_reissued" } });
    const again = await fiscal.reissueAsFullTaxInvoice(inv.displayNumber, { legalName: "Specimen Trading LLC", trn, address: "Specimen Tower 1, Dubai" }, deps());
    expect(again).toEqual({ kind: "refused", reason: "already_reissued" });
    expect(await fiscal.reissueAsFullTaxInvoice(full.displayNumber, { legalName: "Specimen Trading LLC", trn, address: "Specimen Tower 1, Dubai" }, deps())).toEqual({ kind: "refused", reason: "not_simplified" });
    const refund = await settledRefund(o, 1, 2000n);
    expect((await fiscal.issueForLedgerEntry(refund.ledgerId, deps())).kind).toBe("issued");
    expect((await prisma.fiscalDocument.findUniqueOrThrow({ where: { ledgerEntryId: refund.ledgerId } })).refersToId).toBe(full.id);
    // R8: the result names the new files; the admin listing shows the cancelled invoice with its replacement.
    expect(out.invoice.fileId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await prisma.generatedDocument.findUniqueOrThrow({ where: { id: out.invoice.fileId } })).toMatchObject({ fiscalDocumentId: full.id });
    const { listRecentReissues } = await import("../fiscal-staff.service");
    const listed = (await listRecentReissues(staffActor(), 200)).find((r) => r.invoice.displayNumber === full.displayNumber);
    expect(listed).toMatchObject({ cancelled: { displayNumber: inv.displayNumber }, creditNote: { displayNumber: cn.displayNumber } });
    expect(listed?.invoice.fileId).toBeTruthy();
    // R1: erasing the order blanks the consumer on the simplified invoice and its credit note, never the company on the full one.
    const erasure = await import("../../repositories/generated-document-erasure");
    await prisma.$transaction((tx) => erasure.eraseGeneratedForOrders(tx, [o.orderId], NOW));
    expect(await prisma.fiscalDocumentParty.findUniqueOrThrow({ where: { fiscalDocumentId: full.id } })).toMatchObject({ buyerName: "Specimen Trading LLC", buyerTrn: trn, erasedAt: null });
    expect((await prisma.fiscalDocumentParty.findUniqueOrThrow({ where: { fiscalDocumentId: inv.id } })).erasedAt).not.toBeNull();
    expect(await prisma.generatedDocument.count({ where: { fiscalDocumentId: full.id, status: "valid" } })).toBe(1);
    // An invoice with a refund is not reissued automatically.
    const o2 = await paidOrder({ grosses: [5000n] });
    const inv2 = (await fiscal.issueForLedgerEntry(o2.ledgerId, deps())) as { displayNumber: string };
    await settledRefund(o2, 0, 1000n);
    expect(await fiscal.reissueAsFullTaxInvoice(inv2.displayNumber, { legalName: "Specimen Trading LLC", trn, address: "Specimen Tower 1, Dubai" }, deps())).toEqual({ kind: "refused", reason: "refunds_exist" });
  }, 60_000);

  it("C-P4: every closed month goes once to the accountant, oldest first, no consumer name; a failure alerts staff and is retried; staff can send a month again; a send left in flight is never repeated", async () => {
    await prisma.$executeRaw`DELETE FROM fiscal_attention WHERE entity_kind = 'fiscal_export' AND entity_id IN (SELECT id FROM fiscal_exports WHERE environment = 'test' AND period = ANY(${EXPORT_PERIODS}::text[]))`;
    await prisma.fiscalExport.deleteMany({ where: { environment: "test", period: { in: EXPORT_PERIODS } } });
    const exporter = await import("../fiscal-export.service");
    const { createFiscalStaffService } = await import("../fiscal-staff.service");
    const o = await paidOrder({ grosses: [5000n] });
    const inv = (await fiscal.issueForLedgerEntry(o.ledgerId, deps())) as { displayNumber: string };
    const e = envWith({ FISCAL_DOCUMENTS_ENABLED: true, FISCAL_ACCOUNTANT_EMAIL: "accountant@example.com", recipientAllowlist: ["@example.com"] });
    const mails: { msg: EmailSend; opts: EmailSendOptions }[] = [];
    const ok = async (msg: EmailSend, opts: EmailSendOptions): Promise<EmailOutcome> => {
      mails.push({ msg, opts });
      return { kind: "sent", providerId: `fake-${opts.idempotencyKey}` };
    };
    // Off without an address; nothing before the start's month has closed.
    expect(await exporter.runMonthlyExport(new Date("2027-03-01T06:00:00Z"), { e: envWith({ FISCAL_ACCOUNTANT_EMAIL: null }), send: ok })).toEqual({ skipped: "off" });
    expect(await exporter.runMonthlyExport(new Date("2027-01-01T06:00:00Z"), { e, send: ok })).toEqual({ skipped: "before_start" });
    // Review 109e S6: nothing is created or sent while the fiscal switch is off.
    expect(await exporter.runMonthlyExport(new Date("2027-03-01T06:00:00Z"), { e: { ...e, FISCAL_DOCUMENTS_ENABLED: false }, send: ok })).toEqual({ skipped: "switch_off" });
    expect(await prisma.fiscalExport.count({ where: { environment: "test", period: { in: EXPORT_PERIODS } } })).toBe(0);
    expect(exporter.closedPeriods(START_AT, new Date("2027-03-01T06:00:00Z"))).toEqual(["2027-01", "2027-02"]);

    // 1 Feb 2027: January is refused by the provider: a staff alert, a retry after the back-off, the alert closed on success.
    const refuse = async (_m: EmailSend, opts: EmailSendOptions): Promise<EmailOutcome> => {
      mails.push({ msg: _m, opts });
      return { kind: "failed", retryable: true, httpStatus: 429, reason: "rate_limited" };
    };
    expect(await exporter.runMonthlyExport(new Date("2027-02-01T06:00:00Z"), { e, send: refuse })).toMatchObject({ period: "2027-01", status: "failed" });
    const jan = await prisma.fiscalExport.findFirstOrThrow({ where: { environment: "test", period: "2027-01" } });
    expect(jan).toMatchObject({ status: "failed", errorCode: "retryable:rate_limited", generation: 1 });
    expect(await prisma.fiscalAttention.count({ where: { entityKind: "fiscal_export", entityId: jan.id, resolvedAt: null, reason: "export_failed" } })).toBe(1);
    const { fiscalIncidents } = await import("../ops-alert.service");
    expect((await fiscalIncidents(new Date("2027-02-01T05:00:00Z"), new Date("2027-02-01T07:00:00Z"))).find((i) => i.entityId === jan.id)).toMatchObject({ entityKind: "fiscal_export", reason: "export_failed" });
    expect(await exporter.runMonthlyExport(new Date("2027-02-01T06:10:00Z"), { e, send: ok })).toEqual({ skipped: "not_due" });
    expect(await exporter.runMonthlyExport(new Date("2027-02-01T07:00:00Z"), { e, send: ok })).toMatchObject({ period: "2027-01", status: "sent" });
    expect(await prisma.fiscalAttention.count({ where: { entityKind: "fiscal_export", entityId: jan.id, resolvedAt: null } })).toBe(0);
    // R2: the same idempotency key for the retry of the same month.
    expect(mails.map((m) => m.opts.idempotencyKey)).toEqual(["fiscal-export-test-2027-01-g1", "fiscal-export-test-2027-01-g1"]);

    // 1 March 2027: January is sent, so February goes, once.
    mails.length = 0;
    expect(await exporter.runMonthlyExport(new Date("2027-03-01T06:00:00Z"), { e, send: ok })).toMatchObject({ period: "2027-02", status: "sent" });
    expect(mails).toHaveLength(1);
    expect(mails[0].msg.to).toBe("accountant@example.com");
    const att = mails[0].msg.attachments ?? [];
    expect(att.map((a) => [a.filename, a.contentType])).toEqual([["OUTLYY-fiscal-documents-2027-02-TEST.csv", "text/csv"]]);
    // Review 109e S1: the attachment starts with the UTF-8 byte order mark (a default TextDecoder would strip it).
    expect([...att[0].content.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder("utf-8", { ignoreBOM: true }).decode(att[0].content);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(`${inv.displayNumber},Tax invoice (simplified),2027-02-14,2027-02-14,${o.reference},,,,Specimen Activity 1,standard,47.62,2.38,50.00,AED`);
    // R4: no consumer name is exported.
    expect(csv).not.toContain("Asha Specimen");
    expect(await exporter.runMonthlyExport(new Date("2027-03-01T08:00:00Z"), { e, send: ok })).toEqual({ skipped: "not_due" });
    expect(mails).toHaveLength(1);

    // R3: staff send February again (step-up, audit): the next run sends it under the next generation's key.
    const staff = createFiscalStaffService({ stepUp: async () => null, env: () => e });
    await expect(staff.resendExport(staffActor(), { period: "2027-13", totpCode: "000000" }, new Date("2027-03-02T06:00:00Z"))).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await staff.resendExport(staffActor(), { period: "2027-02", totpCode: "000000" }, new Date("2027-03-02T06:00:00Z"))).toEqual({ period: "2027-02", generation: 2 });
    expect(await exporter.runMonthlyExport(new Date("2027-03-02T06:05:00Z"), { e, send: ok })).toMatchObject({ period: "2027-02", status: "sent" });
    expect(mails.map((m) => m.opts.idempotencyKey)).toEqual(["fiscal-export-test-2027-02-g1", "fiscal-export-test-2027-02-g2"]);

    // R2: a send left in flight (the function died after claiming) becomes an unknown outcome for staff, never a second email.
    await staff.resendExport(staffActor(), { period: "2027-02", totpCode: "000000" }, new Date("2027-03-03T06:00:00Z"));
    await prisma.fiscalExport.updateMany({ where: { environment: "test", period: "2027-02" }, data: { status: "unknown", errorCode: "in_flight", lockedUntil: new Date("2027-03-03T06:01:00Z") } });
    mails.length = 0;
    expect(await exporter.runMonthlyExport(new Date("2027-03-03T06:10:00Z"), { e, send: ok })).toEqual({ skipped: "not_due" });
    expect(mails).toHaveLength(0);
    const feb = await prisma.fiscalExport.findFirstOrThrow({ where: { environment: "test", period: "2027-02" } });
    expect(feb).toMatchObject({ status: "unknown", errorCode: "unknown:killed" });
    expect(await prisma.fiscalAttention.count({ where: { entityKind: "fiscal_export", entityId: feb.id, resolvedAt: null, reason: "export_unknown" } })).toBe(1);
  }, 60_000);

  it("review 109c N2, N3: erased files' objects are deleted by a retrying sweep; a file being drawn when the erasure commits never ends valid with the name", async () => {
    const erasure = await import("../../repositories/generated-document-erasure");
    const on = envWith({ FISCAL_DOCUMENTS_ENABLED: true });
    // N2: the delete after the erasure fails; the sweep deletes the object later; a repeat erasure collects it again.
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const o = await paidOrder({ grosses: [5000n] });
    const fid = ((await fiscal.issueForLedgerEntry(o.ledgerId, deps())) as { id: string }).id;
    await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid] });
    const first = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
    const out = await prisma.$transaction((tx) => erasure.eraseGeneratedForOrders(tx, [o.orderId], NOW));
    expect(out.storageObjects.map((x) => x.storageKey)).toContain(first.storageKey);
    // (The delete is never attempted here: as if storage were down after the commit.)
    const again = await prisma.$transaction((tx) => erasure.eraseGeneratedForOrders(tx, [o.orderId], NOW));
    expect(again.fiscalParties).toBe(0);
    expect(again.storageObjects.map((x) => x.storageKey)).toContain(first.storageKey);
    expect(await prisma.generatedDocument.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: "superseded", reasonCode: "erased" });
    // The sweep sees every erased row with an object in the shared database: run until this one is gone.
    for (let i = 0; i < 20 && (await store.get(first.storageKey!, { maxBytes: 10 * 1024 * 1024 })); i++) await generated.sweepErasedObjects({ store, max: 50 });
    expect(await store.get(first.storageKey!, { maxBytes: 10 * 1024 * 1024 })).toBeNull();
    expect((await prisma.generatedDocument.findUniqueOrThrow({ where: { id: first.id } })).storageKey).toBeNull();

    // N3: the erasure commits while the file is being stored (inside the put): the row never turns valid, the object goes.
    const o3 = await paidOrder({ grosses: [5000n] });
    const fid3 = ((await fiscal.issueForLedgerEntry(o3.ledgerId, deps())) as { id: string }).id;
    let putKey: string | null = null;
    class ErasingStore extends MemoryDocumentStore {
      override async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
        putKey = key;
        await prisma.$transaction((tx) => erasure.eraseGeneratedForOrders(tx, [o3.orderId], NOW));
        return super.put(key, bytes, contentType);
      }
    }
    const racing = new ErasingStore();
    expect(await generated.drawPendingFiscal({ store: racing, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid3] })).toMatchObject({ drawn: 0 });
    expect(putKey).not.toBeNull();
    expect(await racing.get(putKey!, { maxBytes: 10 * 1024 * 1024 })).toBeNull();
    expect(await prisma.generatedDocument.count({ where: { fiscalDocumentId: fid3, status: "valid" } })).toBe(0);
    // The re-queued copy is drawn without the name.
    const { pdfText } = await import("../../documents/generated/__tests__/pdf-text");
    expect(await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: on, fiscalDocumentIds: [fid3] })).toMatchObject({ drawn: 1 });
    const redrawn = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid3, status: "valid" } });
    expect((await pdfText((await store.get(redrawn.storageKey!, { maxBytes: 10 * 1024 * 1024 }))!)).join("\n")).not.toContain("Asha Specimen");
  }, 60_000);

  it("review 109c N6: an order erased before its invoice gets a neutral buyer line; N1: production captures before the start are counted", async () => {
    const store = new MemoryDocumentStore();
    storeMod.setDocumentStoreForTests(store);
    const { pdfText } = await import("../../documents/generated/__tests__/pdf-text");
    const o = await paidOrder({ grosses: [5000n] });
    await prisma.order.update({ where: { id: o.orderId }, data: { leadName: "[deleted-0123456789ab]", leadEmail: null } });
    const fid = ((await fiscal.issueForLedgerEntry(o.ledgerId, deps())) as { id: string }).id;
    const party = await prisma.fiscalDocumentParty.findUniqueOrThrow({ where: { fiscalDocumentId: fid } });
    expect(party).toMatchObject({ buyerName: null, buyerEmail: null });
    expect(party.erasedAt).not.toBeNull();
    await generated.drawPendingFiscal({ store, now: NOW, max: 5, e: envWith({ FISCAL_DOCUMENTS_ENABLED: true }), fiscalDocumentIds: [fid] });
    const f = await prisma.generatedDocument.findFirstOrThrow({ where: { fiscalDocumentId: fid, status: "valid" } });
    const text = (await pdfText((await store.get(f.storageKey!, { maxBytes: 10 * 1024 * 1024 }))!)).join("\n");
    expect(text).toContain("Private customer");
    expect(text).not.toContain("deleted-");
    // N1: a production capture before the start is counted (shared database: compared before and after).
    const later = new Date(NOW.getTime() + 3600_000);
    const before = await fiscal.countCapturesBeforeStart(later);
    await paidOrder({ environment: "production", grosses: [5000n] });
    expect(await fiscal.countCapturesBeforeStart(later)).toBe(before + 1);
  });
});
