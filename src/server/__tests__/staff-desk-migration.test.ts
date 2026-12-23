import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "../lib/ids";
import { dbEnabled, runId } from "./helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "./helpers/target-guard";

/**
 * Migration 20261223100000_staff_desk on the disposable database (doc 31 §2.2,
 * §2.5, §2.6, §2.26): the rules the database holds even when a service is wrong.
 * Each wrong pair is refused next to the right one that passes, so a test cannot
 * go green because everything is refused.
 *
 * Every row is synthetic and written inside a transaction that is always rolled
 * back. Amounts are synthetic, in fils and paise.
 */

type Client = typeof import("../lib/db").prisma;
type Tx = Prisma.TransactionClient;

const NEW_TABLES = ["desk_files", "desk_file_handlers", "desk_pay_links", "desk_sale_approvals", "desk_sale_reviews", "staff_booking_authorisations"];
const API_ROLES = ["anon", "authenticated"];
const ROLLBACK = new Error("ROLLBACK");
const UNIQUE_VIOLATION = /23505|Unique constraint|duplicate key/;
/** The owner's rule: a manager approves from AED 2,500. */
const FROM = 250_000n;
const HOUR = 3_600_000;

const hex = (s: string) => createHash("sha256").update(s).digest("hex");

async function rolledBack(prisma: Client, fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx);
        throw ROLLBACK;
      },
      { timeout: 30_000 },
    );
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
}

/** A savepoint, so an expected refusal does not abort the outer transaction. */
async function refused(tx: Tx, run: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  await tx.$executeRawUnsafe("SAVEPOINT desk_probe");
  let error: unknown = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT desk_probe");
  expect(String(error)).toMatch(pattern);
}

async function staffUser(tx: Tx): Promise<string> {
  const id = uuidv7();
  await tx.adminUser.create({ data: { id, email: `zz-desk-${id}@outlyy.test`, fullName: "test-desk", passwordHash: "zz-no-login" } });
  return id;
}

async function lead(tx: Tx): Promise<string> {
  const id = uuidv7();
  await tx.inquiry.create({
    data: { id, reference: `INQ-ZZ${id.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: "test-desk", leadPhone: "+910000000000", countryCode: "AE" },
  });
  return id;
}

async function staffQuote(tx: Tx, staffId: string, fingerprint?: string): Promise<string> {
  const id = uuidv7();
  await tx.quote.create({
    data: { id, fingerprint: fingerprint ?? hex(id), ownerKind: "staff", staffUserId: staffId, currency: "AED", totalMinor: 10_000n, lines: [], request: { lines: [] }, status: "active", expiresAt: new Date(Date.now() + HOUR) },
  });
  return id;
}

interface World {
  staffId: string;
  leadId: string;
  quoteId: string;
}

async function world(tx: Tx): Promise<World> {
  const staffId = await staffUser(tx);
  return { staffId, leadId: await lead(tx), quoteId: await staffQuote(tx, staffId) };
}

type Money = { currency?: "AED" | "INR"; total: bigint; aed?: bigint };

async function approval(tx: Tx, w: World, m: Money, over: { leadId?: string; draftHash?: string } = {}): Promise<string> {
  const id = uuidv7();
  const now = Date.now();
  await tx.deskSaleApproval.create({
    data: {
      id,
      inquiryId: over.leadId ?? w.leadId,
      quoteId: w.quoteId,
      draftHash: over.draftHash ?? "draft-1",
      currency: m.currency ?? "AED",
      totalMinor: m.total,
      totalAedMinor: m.aed ?? m.total,
      snapshot: {},
      approvedBy: w.staffId,
      approvedAt: new Date(now),
      sessionId: uuidv7(),
      expiresAt: new Date(now + HOUR),
    },
  });
  return id;
}

async function payLink(tx: Tx, w: World, m: Money, over: { approvalId?: string; approvalFromMinor?: bigint; fx?: string; hours?: number } = {}): Promise<string> {
  const id = uuidv7();
  const now = Date.now();
  await tx.deskPayLink.create({
    data: {
      id,
      inquiryId: w.leadId,
      idempotencyKey: id,
      draftHash: "draft-1",
      snapshot: {},
      currency: m.currency ?? "AED",
      rail: m.currency === "INR" ? "inr_pacb" : "aed_card",
      totalMinor: m.total,
      totalAedMinor: m.aed ?? m.total,
      fxInrPerAed: over.fx,
      reservedNetAedMinor: 5_000n,
      approvalFromMinor: over.approvalFromMinor ?? FROM,
      approvalId: over.approvalId,
      issuedBy: w.staffId,
      issuedAt: new Date(now),
      sessionId: uuidv7(),
      tokenHash: hex(id),
      tokenCiphertext: "zz-ciphertext",
      expiresAt: new Date(now + (over.hours ?? 1) * HOUR),
    },
  });
  return id;
}

const closeLink = (tx: Tx, id: string, closeReason = "cancelled") => tx.deskPayLink.update({ where: { id }, data: { closedAt: new Date(), closeReason, tokenCiphertext: null } });

interface Sale {
  orderId: string;
  itemId: string;
  paymentId: string;
}

/** An order as the Desk writes it: assisted, gateway collection, on the lead, with one gateway payment. */
async function sale(tx: Tx, w: World, m: Money, over: { origin?: string; leadId?: string; status?: "pending_payment" | "cancelled"; paymentSource?: string } = {}): Promise<Sale> {
  const orderId = uuidv7();
  const tag = orderId.replace(/-/g, "").slice(-12);
  const inr = m.currency === "INR";
  const guest = await tx.guest.create({ data: { id: uuidv7(), phoneE164: "+910000000000", fullName: "test-desk" } });
  const combo = await tx.combo.create({ data: { id: uuidv7(), slug: `zz-desk-${tag}`, name: "test-desk", confirmation: "manual" } });
  await tx.order.create({
    data: {
      id: orderId,
      reference: `OUT-ZZ${tag}`,
      rail: "assisted",
      paymentCollection: "gateway",
      status: over.status ?? "pending_payment",
      sourceInquiryId: over.leadId ?? w.leadId,
      guestId: guest.id,
      currency: inr ? "INR" : "AED",
      subtotalInr: inr ? m.total : 0n,
      subtotalAed: inr ? 0n : m.total,
      totalInr: inr ? m.total : 0n,
      totalAed: inr ? 0n : m.total,
      leadName: "test-desk",
      leadPhone: "+910000000000",
    },
  });
  const itemId = uuidv7();
  await tx.orderItem.create({
    data: {
      id: itemId,
      orderId,
      comboId: combo.id,
      titleSnapshot: "test-desk",
      tierSnapshot: "C",
      slugSnapshot: `zz-desk-${tag}`,
      kindSnapshot: "combo",
      confirmationSnapshot: "manual",
      fulfilmentModeSnapshot: "inquiry",
      freeCancellationHoursSnapshot: 24,
      durationMinutesSnapshot: 60,
      serviceDate: new Date("2030-01-15"),
      pax: { adult: 1, child: 0, infant: 0 },
      unitInr: 0n,
      unitAed: m.total,
      totalInr: 0n,
      totalAed: m.total,
      fulfilmentOrigin: over.origin ?? "staff_desk",
    },
  });
  const paymentId = uuidv7();
  await tx.payment.create({
    data: {
      id: paymentId,
      orderId,
      gateway: "stripe",
      source: over.paymentSource ?? "gateway_verified",
      rail: inr ? "inr_pacb" : "aed_card",
      provider: "stripe",
      providerAccountId: "acct_zz_test",
      environment: "test",
      amountMinor: m.total,
      currency: inr ? "INR" : "AED",
      status: "created",
    },
  });
  return { orderId, itemId, paymentId };
}

interface AuthorisationOver {
  approvalId?: string;
  payLinkId?: string;
  paymentId?: string | null;
  receiptId?: string;
  basis?: string;
  approvalFromMinor?: bigint;
  /** A total stated by the writer instead of the order's own. */
  statedTotal?: bigint;
  orderId?: string;
}

async function authorise(tx: Tx, w: World, s: Sale, m: Money, over: AuthorisationOver = {}): Promise<string> {
  const id = uuidv7();
  await tx.staffBookingAuthorisation.create({
    data: {
      id,
      orderId: over.orderId ?? s.orderId,
      orderItemId: s.itemId,
      quoteId: w.quoteId,
      quoteLineIndex: 0,
      environment: "test",
      mappingId: uuidv7(),
      approvedOfferHash: "zz-hash",
      expectedNetAedMinor: 5_000n,
      sellCurrency: m.currency ?? "AED",
      sellMinor: m.total,
      listMinor: m.total,
      floorMinor: 0n,
      marginBps: 1500,
      marginPolicyVersion: 1,
      basis: over.basis ?? "gateway",
      paymentId: over.paymentId === undefined ? s.paymentId : over.paymentId,
      receiptId: over.receiptId,
      payLinkId: over.payLinkId,
      preparedBy: w.staffId,
      authorisedBy: w.staffId,
      sessionId: uuidv7(),
      orderTotalMinor: over.statedTotal ?? m.total,
      orderTotalAedMinor: over.statedTotal ?? m.aed ?? m.total,
      approvalFromMinor: over.approvalFromMinor ?? FROM,
      approvalId: over.approvalId,
      intakeExpiresAt: new Date(Date.now() + HOUR),
      requestHash: "zz-request",
    },
  });
  return id;
}

async function supplier(tx: Tx): Promise<string> {
  const id = uuidv7();
  await tx.supplier.create({ data: { id, code: `zz-desk-${id.slice(-12)}`, name: "test-desk", source: "api", adapter: "manual" } });
  return id;
}

async function book(tx: Tx, supplierId: string, s: Sale, basis: string | null, over: { net?: bigint; attempt?: number } = {}): Promise<string> {
  const id = uuidv7();
  const attempt = over.attempt ?? 1;
  await tx.$executeRaw`
    INSERT INTO supplier_bookings
      (id, order_id, order_item_id, supplier_id, environment, attempt, idempotency_key, client_ref, booking_kind,
       state, tour_external_id, offer_external_id, service_date, adults, guest_name, expected_net_minor, expected_net_usd_minor, commit_basis)
    VALUES
      (${id}::uuid, ${s.orderId}::uuid, ${s.itemId}::uuid, ${supplierId}::uuid, 'test', ${attempt},
       ${`order:${s.orderId}:item:${s.itemId}:try:${attempt}`}, ${`ZZD${id.slice(-12)}`}, 'live_book',
       'queued', 'tour-test', 'offer-test', DATE '2030-01-15', 1, 'test-desk', ${over.net ?? 5_000n}, 1, ${basis})`;
  return id;
}

const consume = (tx: Tx, id: string, bookingId: string) => tx.staffBookingAuthorisation.update({ where: { id }, data: { consumedAt: new Date(), consumedBySupplierBookingId: bookingId } });
const revoke = (tx: Tx, id: string) => tx.staffBookingAuthorisation.update({ where: { id }, data: { revokedAt: new Date(), revokeReason: "payment_cancelled" } });
const confirmEvent = (tx: Tx, bookingId: string, kind: "request_sent" | "not_sent") =>
  tx.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: bookingId, kind, operation: "bookings.confirm" } });

describe.skipIf(!dbEnabled)("migration 20261223100000: staff Desk", () => {
  let prisma: Client;

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../lib/db"));
    await assertDisposableDbLive(prisma);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("the new tables have row level security on and no Supabase API-role privilege", async () => {
    const rows = await prisma.$queryRaw<Array<{ name: string; rls: boolean }>>`
      SELECT c.relname::text AS name, c.relrowsecurity AS rls
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${NEW_TABLES}::text[])`;
    expect(rows.map((r) => r.name).sort()).toEqual([...NEW_TABLES].sort());
    expect(rows.filter((r) => !r.rls)).toEqual([]);
    for (const role of API_ROLES) {
      const granted = await prisma.$queryRaw<Array<{ name: string }>>`
        SELECT t AS name FROM unnest(${NEW_TABLES}::text[]) AS t
        WHERE has_table_privilege(${role}, ('public.' || t)::regclass, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')`;
      expect(granted, role).toEqual([]);
    }
  });

  it("the constraints added to live tables are validated", async () => {
    const rows = await prisma.$queryRaw<Array<{ name: string; ok: boolean }>>`
      SELECT conname::text AS name, convalidated AS ok FROM pg_constraint
      WHERE conname IN ('oi_fulfilment_origin_check', 'quotes_staff_user_id_fkey', 'quotes_owner_check', 'sb_commit_basis_check')`;
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
  });

  describe("quotes and files", () => {
    it("a staff quote names a staff member and nobody else; its fingerprint is unique per person while active", async () => {
      await rolledBack(prisma, async (tx) => {
        const a = await staffUser(tx);
        const b = await staffUser(tx);
        const fingerprint = hex(runId());
        const id = await staffQuote(tx, a, fingerprint);
        await staffQuote(tx, b, fingerprint);
        await refused(tx, () => staffQuote(tx, a, fingerprint), UNIQUE_VIOLATION);
        await refused(tx, () => tx.quote.update({ where: { id }, data: { staffUserId: null } }), /quotes_owner_check/);
        await refused(tx, () => tx.quote.update({ where: { id }, data: { ownerKind: "guest" } }), /quotes_owner_check/);
        await tx.quote.update({ where: { id }, data: { status: "superseded" } });
        await staffQuote(tx, a, fingerprint);
      });
    });

    it("a file takes the two delivery choices only, and a checked contact needs its channel and hash", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        await tx.deskFile.create({ data: { inquiryId: w.leadId, createdBy: w.staffId } });
        const set = (data: Prisma.DeskFileUncheckedUpdateInput) => tx.deskFile.update({ where: { inquiryId: w.leadId }, data });
        await set({ deliveryChoice: "by_staff" });
        await set({ deliveryChoice: "email" });
        await refused(tx, () => set({ deliveryChoice: "printed" }), /desk_files_delivery_choice_check/);
        await refused(tx, () => set({ contactVerifiedAt: new Date() }), /desk_files_contact_check/);
        await set({ contactChannel: "email", contactHash: hex("contact"), contactVerifiedAt: new Date() });
        await refused(tx, () => set({ approvalRequestedAt: new Date() }), /desk_files_approval_request_check/);
      });
    });

    it("one person is a current handler of a file once", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const add = () => tx.deskFileHandler.create({ data: { id: uuidv7(), inquiryId: w.leadId, staffUserId: w.staffId, addedBy: w.staffId } });
        const first = await add();
        await refused(tx, add, UNIQUE_VIOLATION);
        await tx.deskFileHandler.update({ where: { id: first.id }, data: { removedAt: new Date() } });
        await add();
      });
    });
  });

  describe("payment links", () => {
    it("no link from AED 2,500 without an approval, and the threshold cannot be raised", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        await refused(tx, () => payLink(tx, w, { total: FROM }), /desk_pay_links_approval_check/);
        await refused(tx, () => payLink(tx, w, { total: FROM }, { approvalFromMinor: FROM + 1n }), /desk_pay_links_approval_check/);
        // A lower limit asks earlier.
        await refused(tx, () => payLink(tx, w, { total: 100_000n }, { approvalFromMinor: 100_000n }), /desk_pay_links_approval_check/);
        await payLink(tx, w, { total: FROM - 1n });
      });
    });

    it("the approval must be for the same file, draft, currency and total, and serves once", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const wrong = [
          await approval(tx, w, { total: FROM }, { leadId: await lead(tx) }),
          await approval(tx, w, { total: FROM }, { draftHash: "draft-2" }),
          await approval(tx, w, { total: FROM + 100n }),
          await approval(tx, w, { currency: "INR", total: FROM, aed: FROM }),
        ];
        for (const approvalId of wrong) await refused(tx, () => payLink(tx, w, { total: FROM }, { approvalId }), /does not cover this link/);

        const withdrawn = await approval(tx, w, { total: FROM });
        await tx.deskSaleApproval.update({ where: { id: withdrawn }, data: { withdrawnAt: new Date(), withdrawnBy: w.staffId } });
        await refused(tx, () => payLink(tx, w, { total: FROM }, { approvalId: withdrawn }), /does not cover this link/);

        const approvalId = await approval(tx, w, { total: FROM });
        const linkId = await payLink(tx, w, { total: FROM }, { approvalId });
        await tx.deskSaleApproval.update({ where: { id: approvalId }, data: { usedPayLinkId: linkId } });
        await closeLink(tx, linkId);
        await refused(tx, () => payLink(tx, w, { total: FROM }, { approvalId }), /does not cover this link/);
      });
    });

    it("the AED value of a rupee link is never below the total at its stored rate", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const total = 2_500_000n; // 100_000 fils at 25.00
        await refused(tx, () => payLink(tx, w, { currency: "INR", total, aed: 99_999n }, { fx: "25.00" }), /desk_pay_links_aed_value_check/);
        await refused(tx, () => payLink(tx, w, { currency: "INR", total, aed: 100_000n }), /desk_pay_links_aed_value_check/);
        await refused(tx, () => payLink(tx, w, { total: 10_000n, aed: 9_999n }), /desk_pay_links_aed_value_check/);
        await payLink(tx, w, { currency: "INR", total, aed: 100_000n }, { fx: "25.00" });
      });
    });

    it("one open link per file, at most 24 hours", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        await refused(tx, () => payLink(tx, w, { total: 10_000n }, { hours: 25 }), /desk_pay_links_expiry_check/);
        const id = await payLink(tx, w, { total: 10_000n }, { hours: 24 });
        await refused(tx, () => payLink(tx, w, { total: 10_000n }), UNIQUE_VIOLATION);
        await closeLink(tx, id, "expired");
        await payLink(tx, w, { total: 10_000n });
      });
    });

    it("an issued link is not edited, reopened or deleted, and its token goes at close", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const id = await payLink(tx, w, { total: 10_000n });
        const set = (data: Prisma.DeskPayLinkUncheckedUpdateInput) => tx.deskPayLink.update({ where: { id }, data });
        await refused(tx, () => set({ totalMinor: 9_000n, totalAedMinor: 9_000n }), /cannot be edited/);
        await refused(tx, () => set({ expiresAt: new Date(Date.now() + 2 * HOUR) }), /cannot be edited/);
        await refused(tx, () => set({ tokenCiphertext: "zz-other" }), /cleared only at close/);
        await refused(tx, () => set({ closedAt: new Date(), closeReason: "cancelled" }), /desk_pay_links_close_check/);
        await set({ firstPressedAt: new Date(), termsVersion: "v1", termsAcceptedAt: new Date() });
        await refused(tx, () => set({ firstPressedAt: new Date(Date.now() + 1_000) }), /first press/);
        await set({ closedAt: new Date(), closeReason: "changed", tokenCiphertext: null, changedTo: { totalMinor: 11_000 } });
        await refused(tx, () => set({ closedAt: null, closeReason: null, changedTo: Prisma.DbNull }), /is closed/);
        await refused(tx, () => tx.deskPayLink.delete({ where: { id } }), /append-only/);
      });
    });

    it("an erasure can close the open link, clear the file and clear the review note", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: FROM };
        await tx.deskFile.create({
          data: {
            inquiryId: w.leadId,
            createdBy: w.staffId,
            draft: { lines: [{ pickup: "zz" }] },
            lastCheck: { AED: {} },
            approvalBaseline: {},
            approvalRequestedAt: new Date(),
            approvalRequestedBy: w.staffId,
            contactChannel: "email",
            contactHash: hex("contact"),
            contactVerifiedAt: new Date(),
            unpaidReason: "zz",
          },
        });
        // Also a link that already used its approval.
        const approvalId = await approval(tx, w, m);
        const linkId = await payLink(tx, w, m, { approvalId });
        await tx.deskSaleApproval.update({ where: { id: approvalId }, data: { usedPayLinkId: linkId } });
        const { orderId } = await sale(tx, w, m);
        await tx.deskSaleReview.create({ data: { orderId, kind: "approved", note: "zz", reviewedAt: new Date(), reviewedBy: w.staffId } });

        const closed = await tx.deskPayLink.updateMany({ where: { inquiryId: w.leadId, closedAt: null }, data: { closedAt: new Date(), closeReason: "cancelled", tokenCiphertext: null } });
        expect(closed.count).toBe(1);
        expect((await tx.deskPayLink.findUniqueOrThrow({ where: { id: linkId } })).closedBy).toBeNull();
        await tx.deskFile.update({
          where: { inquiryId: w.leadId },
          data: { draft: { lines: [] }, lastCheck: Prisma.DbNull, approvalBaseline: Prisma.DbNull, approvalRequestedAt: null, approvalRequestedBy: null, contactHash: hex("unlinkable"), unpaidReason: null },
        });
        // The other shape: no hash at all, then the check time goes too.
        await tx.deskFile.update({ where: { inquiryId: w.leadId }, data: { contactHash: null, contactVerifiedAt: null } });
        await tx.deskSaleReview.update({ where: { orderId }, data: { note: null } });
      });
    });
  });

  describe("approvals", () => {
    it("is used once, for the order it covers, and never edited, withdrawn after use or deleted", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: FROM };
        const id = await approval(tx, w, m);
        const set = (data: Prisma.DeskSaleApprovalUncheckedUpdateInput) => tx.deskSaleApproval.update({ where: { id }, data });
        const cheaper = await sale(tx, w, { total: FROM - 1n }, { status: "cancelled" });
        const elsewhere = await sale(tx, w, m, { leadId: await lead(tx) });
        const right = await sale(tx, w, m);
        await refused(tx, () => set({ usedOrderId: cheaper.orderId }), /is not the sale/);
        await refused(tx, () => set({ usedOrderId: elsewhere.orderId }), /is not the sale/);
        await refused(tx, () => set({ totalMinor: 1n, totalAedMinor: 1n }), /cannot be edited/);
        await set({ usedOrderId: right.orderId });
        await refused(tx, () => set({ usedOrderId: null }), /already used or withdrawn/);
        await refused(tx, () => set({ withdrawnAt: new Date(), withdrawnBy: w.staffId }), /already used or withdrawn/);
        await refused(tx, () => tx.deskSaleApproval.delete({ where: { id } }), /append-only/);
      });
    });

    it("one that carries a link serves no direct order and is not withdrawn", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: FROM };
        const id = await approval(tx, w, m);
        await payLink(tx, w, m, { approvalId: id });
        const s = await sale(tx, w, m);
        await refused(tx, () => tx.deskSaleApproval.update({ where: { id }, data: { usedOrderId: s.orderId } }), /already carries a payment link/);
        await refused(tx, () => tx.deskSaleApproval.update({ where: { id }, data: { withdrawnAt: new Date(), withdrawnBy: w.staffId } }), /already carries a payment link/);
      });
    });
  });

  describe("authorisations", () => {
    it("none from AED 2,500 without the approval this order used", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: FROM };
        const s = await sale(tx, w, m);
        await refused(tx, () => authorise(tx, w, s, m), /sba_approval_check/);
        await refused(tx, () => authorise(tx, w, s, m, { approvalFromMinor: FROM + 1n }), /sba_approval_check/);
        // The total is the order's own: it cannot be stated lower to slip under the limit.
        await refused(tx, () => authorise(tx, w, s, m, { statedTotal: 1_000n }), /total differs/);

        const approvalId = await approval(tx, w, m);
        await refused(tx, () => authorise(tx, w, s, m, { approvalId }), /does not cover order/);
        const borrowed = await approval(tx, w, m, { leadId: await lead(tx) });
        await refused(tx, () => authorise(tx, w, s, m, { approvalId: borrowed }), /does not cover order/);

        await tx.deskSaleApproval.update({ where: { id: approvalId }, data: { usedOrderId: s.orderId } });
        await authorise(tx, w, s, m, { approvalId });
      });
    });

    it("below the limit it needs no approval; one unrevoked row per item", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: FROM - 1n };
        const s = await sale(tx, w, m);
        const id = await authorise(tx, w, s, m);
        await refused(tx, () => authorise(tx, w, s, m), UNIQUE_VIOLATION);
        await revoke(tx, id);
        await authorise(tx, w, s, m);
      });
    });

    it("only for a Desk item, on its own order, with a gateway payment of that order and exactly the proof of its basis", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const s = await sale(tx, w, m);
        const website = await sale(tx, w, m, { origin: "instant_checkout", leadId: await lead(tx) });
        const manual = await sale(tx, w, m, { leadId: await lead(tx), paymentSource: "manual" });
        await refused(tx, () => authorise(tx, w, website, m), /was not sold on the Desk/);
        await refused(tx, () => authorise(tx, w, s, m, { orderId: website.orderId }), /is not on order/);
        await refused(tx, () => authorise(tx, w, s, m, { paymentId: website.paymentId }), /is not a gateway payment/);
        await refused(tx, () => authorise(tx, w, manual, m), /is not a gateway payment/);
        await refused(tx, () => authorise(tx, w, s, m, { paymentId: null }), /sba_basis_check/);
        await refused(tx, () => authorise(tx, w, s, m, { basis: "cash" }), /sba_basis_check/);
        await refused(tx, () => authorise(tx, w, s, m, { receiptId: uuidv7() }), /sba_basis_check/);
        await authorise(tx, w, s, m);
      });
    });

    it("from a link it carries the link's own values, while the link is open", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: FROM };
        const approvalId = await approval(tx, w, m);
        const payLinkId = await payLink(tx, w, m, { approvalId });
        await tx.deskSaleApproval.update({ where: { id: approvalId }, data: { usedPayLinkId: payLinkId } });
        const s = await sale(tx, w, m);
        const small = await sale(tx, w, { total: 10_000n }, { status: "cancelled" });
        await refused(tx, () => authorise(tx, w, s, m, { payLinkId }), /link .* does not cover order/);
        await refused(tx, () => authorise(tx, w, s, m, { payLinkId, approvalId, approvalFromMinor: 200_000n }), /link .* does not cover order/);
        await refused(tx, () => authorise(tx, w, small, { total: 10_000n }, { payLinkId }), /link .* does not cover order/);
        await authorise(tx, w, s, m, { payLinkId, approvalId });
      });
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const payLinkId = await payLink(tx, w, m);
        const s = await sale(tx, w, m);
        await closeLink(tx, payLinkId);
        await refused(tx, () => authorise(tx, w, s, m, { payLinkId }), /link .* does not cover order/);
      });
    });

    it("is not edited or deleted", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const id = await authorise(tx, w, await sale(tx, w, m), m);
        await refused(tx, () => tx.staffBookingAuthorisation.update({ where: { id }, data: { expectedNetAedMinor: 9_000n } }), /cannot be edited/);
        await refused(tx, () => tx.staffBookingAuthorisation.delete({ where: { id } }), /append-only/);
      });
    });
  });

  describe("supplier bookings", () => {
    it("a Desk item needs an open authorisation at the same cost and basis", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const s = await sale(tx, w, m);
        const supplierId = await supplier(tx);
        await refused(tx, () => book(tx, supplierId, s, "staff_gateway"), /no open authorisation/);
        const authId = await authorise(tx, w, s, m);
        await refused(tx, () => book(tx, supplierId, s, null), /needs a staff basis/);
        await refused(tx, () => book(tx, supplierId, s, "gateway_evidence"), /needs a staff basis/);
        await refused(tx, () => book(tx, supplierId, s, "staff_manual"), /no open authorisation/);
        await refused(tx, () => book(tx, supplierId, s, "staff_gateway", { net: 5_001n }), /no open authorisation/);

        const bookingId = await book(tx, supplierId, s, "staff_gateway");
        await consume(tx, authId, bookingId);
        await refused(tx, () => tx.$executeRaw`UPDATE supplier_bookings SET commit_basis = NULL WHERE id = ${bookingId}::uuid`, /is fixed/);
        // One authorisation, one booking: another attempt needs a new one.
        await refused(tx, () => book(tx, supplierId, s, "staff_gateway", { attempt: 2 }), /no open authorisation/);
      });
    });

    it("a revoked authorisation books nothing", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const s = await sale(tx, w, m);
        const supplierId = await supplier(tx);
        await revoke(tx, await authorise(tx, w, s, m));
        await refused(tx, () => book(tx, supplierId, s, "staff_gateway"), /no open authorisation/);
      });
    });

    it("no other item may claim a staff basis, and website and converted items book as before", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const supplierId = await supplier(tx);
        const website = await sale(tx, w, m, { origin: "instant_checkout" });
        const converted = await sale(tx, w, m, { origin: "assisted_conversion", leadId: await lead(tx) });
        await refused(tx, () => book(tx, supplierId, website, "staff_gateway"), /needs an item sold on the Desk/);
        await refused(tx, () => book(tx, supplierId, converted, "staff_gateway"), /needs an item sold on the Desk/);
        await refused(tx, () => book(tx, supplierId, converted, "zz_unknown"), /sb_commit_basis_check/);
        await book(tx, supplierId, website, null);
        await book(tx, supplierId, converted, null);
      });
    });

    it("an authorisation is revoked until a confirm was sent, and consumed only by a booking of its item", async () => {
      await rolledBack(prisma, async (tx) => {
        const w = await world(tx);
        const m = { total: 10_000n };
        const s = await sale(tx, w, m);
        const other = await sale(tx, w, m, { origin: "assisted_conversion", leadId: await lead(tx) });
        const supplierId = await supplier(tx);
        const id = await authorise(tx, w, s, m);
        const foreign = await book(tx, supplierId, other, null);
        await refused(tx, () => consume(tx, id, foreign), /is for another item/);
        const bookingId = await book(tx, supplierId, s, "staff_gateway");
        await consume(tx, id, bookingId);
        await confirmEvent(tx, bookingId, "request_sent");
        await refused(tx, () => revoke(tx, id), /a confirm was already sent/);
        // The request is known not to have left: revoking is possible again.
        await confirmEvent(tx, bookingId, "not_sent");
        await revoke(tx, id);
        await refused(tx, () => tx.staffBookingAuthorisation.update({ where: { id }, data: { revokedAt: null, revokeReason: null } }), /is revoked/);
      });
    });
  });

  it("one open payment per file; a closed one frees it, and other kinds of order do not count", async () => {
    await rolledBack(prisma, async (tx) => {
      const w = await world(tx);
      const m = { total: 10_000n };
      const first = await sale(tx, w, m);
      await refused(tx, () => sale(tx, w, m), UNIQUE_VIOLATION);
      // A converted order is collected by hand and stays outside the rule.
      await tx.order.update({ where: { id: first.orderId }, data: { paymentCollection: "manual_link" } });
      const second = await sale(tx, w, m);
      await tx.order.update({ where: { id: second.orderId }, data: { status: "cancelled" } });
      await sale(tx, w, m);
    });
  });

  it("the migration stops when an order from before it looks like a Desk sale", async () => {
    const sql = readFileSync(path.join(process.cwd(), "prisma/migrations/20261223100000_staff_desk/migration.sql"), "utf8");
    const end = sql.indexOf('CREATE UNIQUE INDEX "orders_one_open_desk_payment"');
    const block = sql.slice(sql.lastIndexOf("DO $$", end), end);
    expect(block).toMatch(/^DO \$\$[\s\S]+\$\$;\s*$/);
    await rolledBack(prisma, async (tx) => {
      // A closed order counts too: it would still be read as a Desk sale.
      const { orderId } = await sale(tx, await world(tx), { total: 10_000n }, { status: "cancelled" });
      await refused(tx, () => tx.$executeRawUnsafe(block), /staff Desk migration stopped: \d+ order\(s\)/);
      // With no such order it passes, as on every database it was applied to.
      await tx.order.updateMany({ where: { rail: "assisted", paymentCollection: "gateway" }, data: { paymentCollection: "manual_link" } });
      await tx.$executeRawUnsafe(block);
      expect(await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { paymentCollection: true } })).toEqual({ paymentCollection: "manual_link" });
    });
  });

  it("a review row names its reviewer when it is reviewed", async () => {
    await rolledBack(prisma, async (tx) => {
      const w = await world(tx);
      const { orderId } = await sale(tx, w, { total: 10_000n });
      await refused(tx, () => tx.deskSaleReview.create({ data: { orderId, kind: "other" } }), /desk_sale_reviews_kind_check/);
      await tx.deskSaleReview.create({ data: { orderId, kind: "direct" } });
      await refused(tx, () => tx.deskSaleReview.update({ where: { orderId }, data: { reviewedAt: new Date() } }), /desk_sale_reviews_reviewed_check/);
      await tx.deskSaleReview.update({ where: { orderId }, data: { reviewedAt: new Date(), reviewedBy: w.staffId } });
    });
  });
});
