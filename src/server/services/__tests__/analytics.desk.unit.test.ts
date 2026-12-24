import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Desk's own analytics row (doc 31 §2.24): one `desk_sale_paid` per paid
 * order, in our table only. The database is a fake that keeps the real unique
 * key (event id, source); the saga, the reports and the relations run against
 * Postgres in desk-saga.db.test.ts and b5/desk-order-readers.test.ts.
 * Synthetic data only.
 */

interface FakeOrder {
  reference: string;
  rail: string;
  currency: "AED" | "INR";
  totalInr: bigint;
  totalAed: bigint;
  desk: boolean;
  viaLink: boolean;
  /** What must never reach the row. */
  leadName: string;
  leadPhone: string;
  leadEmail: string;
  netCostAed: bigint;
}
type Row = Record<string, unknown> & { eventId: string; source: string };

const state = vi.hoisted(() => ({ order: null as unknown, rows: [] as unknown[], broken: false }));
const forward = vi.hoisted(() => vi.fn());

vi.mock("../../lib/db", () => {
  const read = () => {
    const o = state.order as FakeOrder | null;
    return o && { ...o, items: o.desk ? [{ id: "item", tierSnapshot: "A" }] : [], staffAuthorisations: o.viaLink ? [{ id: "auth" }] : [] };
  };
  return {
    prisma: {
      order: {
        findUnique: async () => read(),
        // Only the Desk row is read this way, and it asks for a Desk item.
        findFirst: async ({ where }: { where: { items: { some: { fulfilmentOrigin: string } } } }) => (where.items.some.fulfilmentOrigin === "staff_desk" && (state.order as FakeOrder).desk ? read() : null),
      },
      analyticsEvent: {
        create: async ({ data }: { data: Row }) => void state.rows.push(data),
        createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
          if (state.broken) throw new Error("analytics table down (test)");
          const fresh = data.filter((d) => !(state.rows as Row[]).some((r) => r.eventId === d.eventId && r.source === d.source));
          if (fresh.length < data.length && !skipDuplicates) throw new Error("unique violation (test)");
          state.rows.push(...fresh);
          return { count: fresh.length };
        },
      },
    },
  };
});
vi.mock("../../analytics/forwarders", () => ({ forwarders: { forward, list: () => [], retryPending: vi.fn() } }));
vi.mock("../../lib/defer", () => ({ defer: (_name: string, run: () => unknown) => void run() }));

const { analyticsService } = await import("../analytics.service");
const { parseEventsBody } = await import("../../schemas/events.schemas");

const ORDER = "00000000-0000-7000-8000-0000000000d1";
const AT = new Date("2030-01-10T08:00:00Z");

const order = (over: Partial<FakeOrder> = {}): FakeOrder => ({
  reference: "OUT-TEST01",
  rail: "assisted",
  currency: "AED",
  totalInr: 0n,
  totalAed: 45_000n,
  desk: true,
  viaLink: false,
  leadName: "Synthetic Traveller",
  leadPhone: "+000 synthetic phone",
  leadEmail: "guest@outlyy.test",
  netCostAed: 31_234n,
  ...over,
});
const captured = () => analyticsService.emitVerified({ name: "payment_captured", orderId: ORDER, occurredAt: AT });

beforeEach(() => {
  state.order = order();
  state.rows = [];
  state.broken = false;
  forward.mockClear();
});

describe("desk_sale_paid", () => {
  it("one row for a paid Desk sale, exactly these fields, however often the capture is reported", async () => {
    expect(await captured()).toBe("skipped");
    expect(await captured()).toBe("skipped");
    expect(await analyticsService.emitDeskSalePaid(ORDER)).toBe("duplicate");
    expect(state.rows).toEqual([
      {
        id: expect.any(String),
        eventId: `desk_sale_paid:${ORDER}`,
        name: "desk_sale_paid",
        occurredAt: AT,
        orderId: ORDER,
        rail: "assisted",
        valueMinor: 45_000n,
        currency: "AED",
        props: { sale_channel: "staff_desk", way_to_pay: "qr" },
        source: "server",
        environment: expect.any(String),
      },
    ]);
  });

  it("a sale by payment link in INR holds the charged currency, its total and the way to pay", async () => {
    state.order = order({ currency: "INR", totalInr: 1_125_000n, totalAed: 0n, viaLink: true });
    await captured();
    expect(state.rows).toMatchObject([{ currency: "INR", valueMinor: 1_125_000n, props: { sale_channel: "staff_desk", way_to_pay: "link" } }]);
  });

  it("only the capture records it: not the card approval, the confirmation, the ticket or the website's conversion", async () => {
    for (const name of ["payment_authorized", "supplier_confirmed", "ticket_ready", "order_partially_fulfilled"] as const) {
      expect(await analyticsService.emitVerified({ name, orderId: ORDER }), name).toBe("skipped");
    }
    expect(await analyticsService.emitBookingConfirmed(ORDER)).toBe("failed");
    expect(state.rows).toEqual([]);
  });

  it("is never handed to the forwarders, not even through the general emit", async () => {
    await captured();
    await analyticsService.emit({ name: "desk_sale_paid", orderId: ORDER });
    expect(forward).not.toHaveBeenCalled();
  });

  it("a website order records its own event and never this one", async () => {
    state.order = order({ rail: "self_serve", desk: false });
    expect(await captured()).toBe("recorded");
    expect(await analyticsService.emitDeskSalePaid(ORDER)).toBe("failed");
    expect(state.rows).toMatchObject([{ name: "payment_captured", rail: "self_serve" }]);
  });

  it("a failed write never throws into the payment saga", async () => {
    state.broken = true;
    await expect(captured()).resolves.toBe("skipped");
    await expect(analyticsService.emitDeskSalePaid(ORDER)).resolves.toBe("failed");
  });

  it("a browser cannot send it", () => {
    expect(parseEventsBody([{ event: "desk_sale_paid", event_id: "ev-desk-0001" }])).toMatchObject({ events: [], rejected: 1 });
  });
});
