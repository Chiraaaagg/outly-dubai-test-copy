import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "../lib/ids";
import { dbEnabled } from "./helpers/fixtures";
import { assertDisposableDb, assertDisposableDbLive } from "./helpers/target-guard";

/**
 * Migration 20261225150000_after_sale on the disposable database (doc 34
 * section 4.3): the rules of `booking_change_requests` the database holds even
 * when the service is wrong. Each wrong row is refused next to a right one that
 * passes. Every row is synthetic and written inside a transaction that is
 * always rolled back.
 */

type Client = typeof import("../lib/db").prisma;
type Tx = Prisma.TransactionClient;
type Row = Prisma.BookingChangeRequestUncheckedCreateInput;

const TABLE = "booking_change_requests";
const ROLLBACK = new Error("ROLLBACK");
const HOUR = 3_600_000;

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
  await tx.$executeRawUnsafe("SAVEPOINT change_probe");
  let error: unknown = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT change_probe");
  expect(String(error)).toMatch(pattern);
}

async function staffUser(tx: Tx): Promise<string> {
  const id = uuidv7();
  await tx.adminUser.create({ data: { id, email: `zz-change-${id}@outlyy.test`, fullName: "test-change", passwordHash: "zz-no-login" } });
  return id;
}

async function sale(tx: Tx): Promise<{ orderId: string; itemId: string }> {
  const orderId = uuidv7();
  const itemId = uuidv7();
  const tag = orderId.replace(/-/g, "").slice(-12);
  const guest = await tx.guest.create({ data: { id: uuidv7(), phoneE164: "+910000000000", fullName: "test-change" } });
  const combo = await tx.combo.create({ data: { id: uuidv7(), slug: `zz-change-${tag}`, name: "test-change", confirmation: "manual" } });
  await tx.order.create({
    data: {
      id: orderId,
      reference: `OUT-ZZ${tag}`,
      rail: "assisted",
      paymentCollection: "gateway",
      status: "pending_payment",
      guestId: guest.id,
      currency: "AED",
      subtotalInr: 0n,
      subtotalAed: 10_000n,
      totalInr: 0n,
      totalAed: 10_000n,
      leadName: "test-change",
      leadPhone: "+910000000000",
    },
  });
  await tx.orderItem.create({
    data: {
      id: itemId,
      orderId,
      comboId: combo.id,
      titleSnapshot: "test-change",
      tierSnapshot: "C",
      slugSnapshot: `zz-change-${tag}`,
      kindSnapshot: "combo",
      confirmationSnapshot: "manual",
      fulfilmentModeSnapshot: "inquiry",
      freeCancellationHoursSnapshot: 24,
      durationMinutesSnapshot: 60,
      serviceDate: new Date("2030-01-15"),
      pax: { adult: 1, child: 0, infant: 0 },
      unitInr: 0n,
      unitAed: 10_000n,
      totalInr: 0n,
      totalAed: 10_000n,
      fulfilmentOrigin: "assisted_conversion",
    },
  });
  return { orderId, itemId };
}

describe.skipIf(!dbEnabled)("change requests: what the database holds", () => {
  let prisma: Client;

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../lib/db"));
    await assertDisposableDbLive(prisma);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  /** An order, a person, and `add`, which writes a request on it. */
  const world = (fn: (tx: Tx, w: { orderId: string; itemId: string; staffId: string; add: (over?: Partial<Row>) => Promise<string> }) => Promise<void>) =>
    rolledBack(prisma, async (tx) => {
      const staffId = await staffUser(tx);
      const { orderId, itemId } = await sale(tx);
      const add = async (over: Partial<Row> = {}) => {
        const id = uuidv7();
        await tx.bookingChangeRequest.create({ data: { id, orderId, orderItemId: itemId, kind: "date", details: "zz one day later", requestedBy: staffId, dueAt: new Date(Date.now() + HOUR), ...over } });
        return id;
      };
      await fn(tx, { orderId, itemId, staffId, add });
    });

  it("has row level security on and no Supabase API-role privilege", async () => {
    const rows = await prisma.$queryRaw<Array<{ rls: boolean }>>`
      SELECT c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname::text = ${TABLE}`;
    expect(rows).toEqual([{ rls: true }]);
    for (const role of ["anon", "authenticated"]) {
      const [{ granted }] = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT has_table_privilege(${role}, ('public.' || ${TABLE}::text)::regclass, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS granted`;
      expect(granted, role).toBe(false);
    }
  });

  it("the operator's booking number has its index", async () => {
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`SELECT indexname::text AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'sb_supplier_booking_id_idx'`;
    expect(rows).toHaveLength(1);
  });

  it("one open request per booked activity; a new one after the first is closed", async () => {
    await world(async (tx, w) => {
      const first = await w.add();
      await refused(tx, () => w.add(), /23505|Unique constraint|duplicate key|booking_change_requests_one_open_per_item/);
      await tx.bookingChangeRequest.update({ where: { id: first }, data: { status: "withdrawn", resolvedBy: w.staffId, resolvedAt: new Date() } });
      await w.add();
      const other = await sale(tx);
      await w.add({ orderId: other.orderId, orderItemId: other.itemId });
    });
  });

  it("the booked activity is on the order it names", async () => {
    await world(async (tx, w) => {
      const other = await sale(tx);
      await refused(tx, () => w.add({ orderItemId: other.itemId }), /is not on order/);
      await w.add();
    });
  });

  it("known kinds and outcomes only, and lengths", async () => {
    await world(async (tx, w) => {
      await refused(tx, () => w.add({ kind: "price" }), /booking_change_requests_kind_check/);
      await refused(tx, () => w.add({ details: "x".repeat(501) }), /booking_change_requests_length_check/);
      const id = await w.add({ details: "x".repeat(500) });
      const close = (data: Prisma.BookingChangeRequestUncheckedUpdateInput) => tx.bookingChangeRequest.update({ where: { id }, data: { resolvedBy: w.staffId, resolvedAt: new Date(), ...data } });
      await refused(tx, () => close({ status: "done" }), /booking_change_requests_status_check/);
      await refused(tx, () => close({ status: "refused", outcomeNote: "x".repeat(301) }), /booking_change_requests_length_check/);
      await close({ status: "refused", outcomeNote: "x".repeat(300) });
    });
  });

  it("closed means that a person closed it, and an open one holds no answer", async () => {
    await world(async (tx, w) => {
      const id = await w.add();
      const set = (data: Prisma.BookingChangeRequestUncheckedUpdateInput) => tx.bookingChangeRequest.update({ where: { id }, data });
      await refused(tx, () => set({ status: "refused" }), /booking_change_requests_resolved_check/);
      await refused(tx, () => set({ status: "refused", resolvedAt: new Date() }), /booking_change_requests_resolved_check/);
      await refused(tx, () => set({ resolvedBy: w.staffId, resolvedAt: new Date() }), /booking_change_requests_resolved_check/);
      await refused(tx, () => set({ outcomeNote: "zz early" }), /booking_change_requests_open_fields_check/);
      await refused(tx, () => set({ newOrderReference: "zz" }), /booking_change_requests_open_fields_check/);
      await set({ status: "refused", resolvedBy: w.staffId, resolvedAt: new Date(), outcomeNote: "zz no seats" });
    });
  });

  it("what was asked, by whom and until when is fixed", async () => {
    await world(async (tx, w) => {
      const id = await w.add();
      const other = await sale(tx);
      const someone = await staffUser(tx);
      const fixed = /order, item, kind, writer and times are fixed/;
      const set = (data: Prisma.BookingChangeRequestUncheckedUpdateInput) => tx.bookingChangeRequest.update({ where: { id }, data });
      await refused(tx, () => set({ orderId: other.orderId, orderItemId: other.itemId }), fixed);
      await refused(tx, () => set({ kind: "name" }), fixed);
      await refused(tx, () => set({ requestedBy: someone }), fixed);
      await refused(tx, () => set({ requestedAt: new Date(0) }), fixed);
      await refused(tx, () => set({ dueAt: new Date(Date.now() + 9 * HOUR) }), fixed);
      // The data deletion flow may clear the words of an open request.
      await set({ details: "[deleted-zz]" });
    });
  });

  it("a closed request stays as it was closed; its words may still be cleared", async () => {
    await world(async (tx, w) => {
      const id = await w.add();
      const someone = await staffUser(tx);
      const closed = /a closed request stays as it was closed/;
      const set = (data: Prisma.BookingChangeRequestUncheckedUpdateInput) => tx.bookingChangeRequest.update({ where: { id }, data });
      await set({ status: "refused", resolvedBy: w.staffId, resolvedAt: new Date(), outcomeNote: "zz no seats" });
      await refused(tx, () => set({ status: "withdrawn" }), closed);
      await refused(tx, () => set({ status: "open", resolvedBy: null, resolvedAt: null, outcomeNote: null }), closed);
      await refused(tx, () => set({ resolvedBy: someone }), closed);
      await refused(tx, () => set({ resolvedAt: new Date(0) }), closed);
      await set({ details: "[deleted-zz]", outcomeNote: null, evidenceRef: null });
    });
  });
});
