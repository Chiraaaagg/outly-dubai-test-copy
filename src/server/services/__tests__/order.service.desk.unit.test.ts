import { beforeEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_ACTOR, type Actor } from "../../lib/actor";
import { orderService, type CreateOrderInput, type CreateOrderItemInput, type CreateOrderOptions } from "../order.service";

/**
 * Staff Desk rules of order.service.ts (plan 31 §2.4, §2.8): who may create a
 * `staff_desk` order and from what, no manual payment on it, and the lead won
 * at supplier confirmation. Pure: the database module and audit are replaced
 * and every call gets a fake transaction. The database side runs in
 * src/server/payments/__tests__/desk-saga.db.test.ts.
 */

const state = vi.hoisted(() => ({ audits: [] as unknown[][] }));

vi.mock("../../lib/db", () => ({
  prisma: { $transaction: vi.fn(async () => { throw new Error("tests pass their own transaction"); }) },
  TX_OPTIONS: {},
}));
vi.mock("../../lib/audit", () => ({ audit: vi.fn(async (...args: unknown[]) => void state.audits.push(args)) }));

type Tx = NonNullable<Parameters<typeof orderService.createOrder>[2]>;

const STAFF_ID = "00000000-0000-7000-8000-000000000001";
const LEAD = "00000000-0000-7000-8000-000000000002";
const QUOTE = "00000000-0000-7000-8000-000000000003";
const deskAgent: Actor = { type: "agent", id: STAFF_ID, roles: ["desk_agent"], permissions: new Set(["desk.use", "desk.commit"]) };
const OPTS: CreateOrderOptions = { staffDesk: { quoteId: QUOTE } };

/** Synthetic: 11_000 charged, 1_500 discount, 500 tax = 10_000 to pay. */
function item(over: Partial<CreateOrderItemInput> = {}): CreateOrderItemInput {
  return {
    titleSnapshot: "Synthetic tour",
    tierSnapshot: "A",
    slugSnapshot: "synthetic-tour",
    kindSnapshot: "activity",
    confirmationSnapshot: "instant",
    fulfilmentModeSnapshot: "instant",
    freeCancellationHoursSnapshot: 0,
    durationMinutesSnapshot: 60,
    serviceDate: "2030-01-15",
    pax: { adult: 1, child: 0, infant: 0, senior: 0 },
    addons: [],
    unitInr: 0n,
    unitAed: 11_000n,
    totalInr: 0n,
    totalAed: 11_000n,
    fulfilmentOrigin: "staff_desk",
    quoteId: QUOTE,
    chargedCurrency: "AED",
    chargedAmountMinor: 11_000n,
    discountAllocMinor: 1_500n,
    taxAllocMinor: 500n,
    ...over,
  };
}

function input(over: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    rail: "assisted",
    currency: "AED",
    paymentCollection: "gateway",
    sourceInquiryId: LEAD,
    traveller: { fullName: "Synthetic Traveller", phoneE164: "+971501234567" },
    items: [item()],
    ...over,
  };
}

interface QuoteRow {
  status?: string;
  currency?: string;
  total_minor?: bigint;
  ownerKind?: string;
  expired?: boolean;
}

function createTx(q: QuoteRow = {}) {
  const orders: Array<{ data: Record<string, unknown> }> = [];
  const now = new Date("2030-01-10T08:00:00Z");
  const tx = {
    // The quote row FOR UPDATE, or the next order reference.
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) =>
      sql.join("").includes("FROM quotes")
        ? [{ status: q.status ?? "active", currency: q.currency ?? "AED", total_minor: q.total_minor ?? 10_000n, expires_at: new Date(now.getTime() + (q.expired ? -1 : 600_000)), now }]
        : [{ n: 1n }],
    ),
    quote: { findUnique: vi.fn(async () => ({ ownerKind: q.ownerKind ?? "staff" })) },
    guest: { create: vi.fn(async () => ({ id: "guest-1" })) },
    order: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        orders.push(args);
        return { id: "order-1", totalInr: 0n, totalAed: 10_000n };
      }),
    },
  };
  return { orders, raw: tx, tx: tx as unknown as Tx };
}

beforeEach(() => {
  state.audits.length = 0;
});

describe("createOrder for the staff Desk", () => {
  it("writes an unpaid assisted order with gateway collection, in the name of the person, for the lead", async () => {
    const f = createTx();
    await orderService.createOrder(input(), deskAgent, f.tx, OPTS);
    expect(f.orders).toHaveLength(1);
    expect(f.orders[0].data).toMatchObject({ rail: "assisted", paymentCollection: "gateway", status: "pending_payment", createdByAgent: STAFF_ID, sourceInquiryId: LEAD, totalAed: 10_000n });
    expect((f.orders[0].data.items as { create: Array<Record<string, unknown>> }).create.map((i) => i.fulfilmentOrigin)).toEqual(["staff_desk"]);
  });

  it("needs desk.commit; orders.create alone is not enough, and desk.commit opens no other order", async () => {
    const f = createTx();
    const opsAgent: Actor = { ...deskAgent, permissions: new Set(["orders.create", "desk.use"]) };
    await expect(orderService.createOrder(input(), opsAgent, f.tx, OPTS)).rejects.toMatchObject({ status: 403 });
    const assisted = input({ paymentCollection: "manual_link", items: [item({ fulfilmentOrigin: "assisted_conversion" })] });
    await expect(orderService.createOrder(assisted, deskAgent, f.tx)).rejects.toMatchObject({ status: 403 });
    expect(f.orders).toHaveLength(0);
  });

  it("is never written in nobody's name: the system, a customer and an actor without an id are refused", async () => {
    const f = createTx();
    const actors: Actor[] = [SYSTEM_ACTOR, { type: "customer", id: STAFF_ID, roles: [], permissions: new Set(["desk.commit"]) }, { ...deskAgent, id: undefined }];
    for (const actor of actors) await expect(orderService.createOrder(input(), actor, f.tx, OPTS)).rejects.toMatchObject({ status: 403 });
    expect(f.orders).toHaveLength(0);
  });

  it.each<[string, Partial<CreateOrderInput>, CreateOrderOptions, string]>([
    ["mixed with an assisted item", { items: [item(), item({ fulfilmentOrigin: "assisted_conversion" })] }, OPTS, "mixed_fulfilment_origins"],
    ["mixed with a website item", { items: [item(), item({ fulfilmentOrigin: "instant_checkout" })] }, OPTS, "mixed_fulfilment_origins"],
    ["no quote", {}, {}, "staff_desk_needs_quote"],
    ["the website's option as well", {}, { ...OPTS, instantCheckout: { quoteId: QUOTE } }, "staff_desk_needs_quote"],
    ["the website's test switch", {}, { allowInstantCheckout: "test-only" }, "staff_desk_needs_quote"],
    ["the self-serve rail", { rail: "self_serve" }, OPTS, "staff_desk_needs_gateway"],
    ["a manual link", { paymentCollection: "manual_link" }, OPTS, "staff_desk_needs_gateway"],
    ["already paid", { initialStatus: "paid" }, OPTS, "staff_desk_needs_gateway"],
    ["no lead", { sourceInquiryId: undefined }, OPTS, "staff_desk_needs_lead"],
  ])("refuses %s", async (_name, over, opts, reason) => {
    const f = createTx();
    await expect(orderService.createOrder(input(over), deskAgent, f.tx, opts)).rejects.toMatchObject({ status: 409, details: { reason } });
    expect(f.orders).toHaveLength(0);
  });

  it("refuses the Desk option on an order with no staff item", async () => {
    const f = createTx();
    const agent: Actor = { ...deskAgent, permissions: new Set(["orders.create", "desk.commit"]) };
    await expect(orderService.createOrder(input({ items: [item({ fulfilmentOrigin: "assisted_conversion" })] }), agent, f.tx, OPTS)).rejects.toMatchObject({ details: { reason: "mixed_fulfilment_origins" } });
  });

  it("every item names the quote, in the order's currency, with its allocations (422)", async () => {
    const f = createTx();
    const wrong: Array<Partial<CreateOrderItemInput>> = [{ quoteId: undefined }, { quoteId: LEAD }, { chargedCurrency: "INR" }, { chargedAmountMinor: 0n }, { discountAllocMinor: undefined }, { taxAllocMinor: undefined }];
    for (const over of wrong) await expect(orderService.createOrder(input({ items: [item(over)] }), deskAgent, f.tx, OPTS)).rejects.toMatchObject({ status: 422 });
    expect(f.orders).toHaveLength(0);
  });

  it.each<[string, QuoteRow, string]>([
    ["a used quote", { status: "used" }, "quote_not_active"],
    ["an expired quote", { expired: true }, "quote_not_active"],
    ["another currency", { currency: "INR" }, "quote_currency_mismatch"],
    ["another total", { total_minor: 10_001n }, "quote_total_mismatch"],
    ["a website quote", { ownerKind: "guest" }, "quote_not_staff"],
  ])("refuses %s in the transaction", async (_name, q, reason) => {
    const f = createTx(q);
    await expect(orderService.createOrder(input(), deskAgent, f.tx, OPTS)).rejects.toMatchObject({ status: 409, details: { reason } });
    expect(f.orders).toHaveLength(0);
  });
});

describe("a staff Desk order takes no manual payment", () => {
  it("is refused with its own reason, whatever the amount or variance reason", async () => {
    const payments = vi.fn();
    const tx = {
      order: { findUnique: async () => ({ id: "order-1", currency: "AED", totalInr: 0n, totalAed: 10_000n, items: [{ fulfilmentOrigin: "staff_desk" }] }), update: vi.fn() },
      payment: { create: payments },
    } as unknown as Tx;
    const actor: Actor = { ...deskAgent, permissions: new Set(["payments.record"]) };
    for (const varianceReason of [undefined, "Synthetic reason"]) {
      await expect(orderService.recordManualPayment(actor, "order-1", { amountMinor: 10_000n, currency: "AED", varianceReason }, tx)).rejects.toMatchObject({ status: 409, details: { reason: "staff_desk_order" } });
    }
    expect(payments).not.toHaveBeenCalled();
  });
});

describe("the lead is won when the supplier confirms", () => {
  const AT = new Date("2030-01-10T09:00:00Z");

  function outcomeTx(o: { moved?: number; lead?: { status: string; convertedOrderId: string | null } | null; claimed?: number } = {}) {
    const calls = {
      findOrder: vi.fn(async () => ({ reference: "OUT-SYNTH", sourceInquiryId: LEAD })),
      findLead: vi.fn(async () => (o.lead === undefined ? { status: "contacted", convertedOrderId: null } : o.lead)),
      updateLead: vi.fn(async (_args: unknown) => ({ count: o.claimed ?? 1 })),
      event: vi.fn(async (_args: unknown) => ({})),
    };
    const tx = {
      order: { updateMany: async () => ({ count: o.moved ?? 1 }), findUnique: calls.findOrder },
      orderItem: { updateMany: async () => ({ count: 1 }) },
      inquiry: { findUnique: calls.findLead, updateMany: calls.updateLead },
      inquiryEvent: { create: calls.event },
    } as unknown as Tx;
    return { calls, tx };
  }

  it("on a full or partial confirmation: won, tied to this order, with a history row and an audit row", async () => {
    for (const outcome of ["confirmed", "partially_confirmed"] as const) {
      state.audits.length = 0;
      const f = outcomeTx();
      expect(await orderService.applyPaymentOutcome(f.tx, "order-1", outcome, AT, { deskOrder: true })).toBe(true);
      expect(f.calls.updateLead).toHaveBeenCalledWith({ where: { id: LEAD, convertedOrderId: null }, data: { status: "won", convertedOrderId: "order-1", nextFollowupAt: null } });
      expect(f.calls.event).toHaveBeenCalledTimes(1);
      expect(state.audits.map((a) => [a[1], a[2]])).toEqual([["desk.lead_won", { type: "desk_file", id: LEAD }]]);
    }
  });

  it("never at payment, on a failure or on a refund, and not when the order did not move", async () => {
    for (const outcome of ["paid", "payment_failed", "refunded"] as const) {
      const f = outcomeTx();
      await orderService.applyPaymentOutcome(f.tx, "order-1", outcome, AT, { deskOrder: true });
      expect(f.calls.findOrder, outcome).not.toHaveBeenCalled();
    }
    const late = outcomeTx({ moved: 0 });
    expect(await orderService.applyPaymentOutcome(late.tx, "order-1", "confirmed", AT, { deskOrder: true })).toBe(false);
    expect(late.calls.findOrder).not.toHaveBeenCalled();
  });

  it("a later order of a won lead changes nothing", async () => {
    const f = outcomeTx({ lead: { status: "won", convertedOrderId: "order-0" } });
    await orderService.applyPaymentOutcome(f.tx, "order-1", "confirmed", AT, { deskOrder: true });
    expect(f.calls.updateLead).not.toHaveBeenCalled();
    // Two orders confirming at the same moment: the one that lost the row writes no history.
    const raced = outcomeTx({ claimed: 0 });
    await orderService.applyPaymentOutcome(raced.tx, "order-1", "confirmed", AT, { deskOrder: true });
    expect(raced.calls.event).not.toHaveBeenCalled();
    expect(state.audits).toHaveLength(0);
  });

  it("a website order asks nothing about a lead", async () => {
    for (const opts of [undefined, {}, { deskOrder: false }]) {
      const f = outcomeTx();
      await orderService.applyPaymentOutcome(f.tx, "order-1", "confirmed", AT, opts);
      expect(f.calls.findOrder).not.toHaveBeenCalled();
      expect(f.calls.findLead).not.toHaveBeenCalled();
    }
  });
});
