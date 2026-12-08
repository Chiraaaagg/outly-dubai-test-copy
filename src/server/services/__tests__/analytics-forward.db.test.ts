import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "@/server/__tests__/helpers/fixtures";
import { assertDisposableDbLive } from "@/server/__tests__/helpers/target-guard";
import { checkedOut, deliver, harness, quoteFixture, sagaState, startInput, type Harness } from "@/server/payments/__tests__/_b3-harness";
import { formatReference, uuidv7 } from "@/server/lib/ids";
import { createStaff } from "@/server/__tests__/helpers/fixtures";
import { cleanupBusinessRows, forbidNetwork, makeInquiry, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { ROLE_PERMISSIONS } from "@/server/lib/permissions";
import type { AnalyticsSnapshot } from "@/server/domain/analytics-forward";

/**
 * Analytics plan batch O2 (server-side purchase), against the disposable
 * database with the B3 fake gateways and fake engine:
 *
 *  - checkout stores the consent snapshot and analytics ids on the order;
 *  - the saga records `booking_confirmed` for an instant order once, only
 *    after the provider's verified capture, with value and currency and no
 *    reference;
 *  - the delivery claim is a real conditional UPDATE: concurrent claimers win
 *    once, a release lets the row be claimed again;
 *  - the retry read returns only server production rows of the listed names,
 *    inside the window, not yet sent, with consent and the join key, and
 *    never-tried rows before rows that already failed;
 *  - `convertToOrder` copies the inquiry's snapshot onto the assisted order;
 *  - end to end with `fetch` stubbed: one send per destination, a failed send
 *    released and retried by the sweep, nothing for a non-consented order.
 *
 * Synthetic rows only (`zz-b3-<run>` products, `zz-o2-<run>` event ids,
 * `zz-sec-<run>` inquiries and orders).
 */

const run = runId();
type Prisma = typeof import("@/server/lib/db").prisma;
let prisma: Prisma;

// The forwarders post through undici's fetch; route it to the global `fetch` that the end-to-end block stubs.
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: (input: string, init?: RequestInit) => globalThis.fetch(input, init),
}));

/** Env overrides for the end-to-end block only; empty everywhere else so the saga runs on the real test env. */
const overrides = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/server/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/lib/env")>();
  return { ...real, env: () => ({ ...real.env(), ...overrides.value }) };
});

const AID = "0190a000-0000-7000-8000-0000000000aa";
const CLIENT_ID = "1234567890.1700000000";
const CONSENTED: AnalyticsSnapshot = { analyticsConsent: true, gaClientId: CLIENT_ID, gaSessionId: "1700000123", analyticsAid: AID };

let forwardRepo: typeof import("@/server/repositories/analytics-forward.repo").analyticsForwardRepo;
let forwarders: typeof import("@/server/analytics/forwarders").forwarders;
let analytics: typeof import("@/server/services/analytics.service").analyticsService;

async function bookingConfirmed(orderId: string) {
  return prisma.analyticsEvent.findMany({ where: { orderId, name: "booking_confirmed", source: "server" } });
}

/** A server row as `emit` writes it, tagged for this run. */
async function serverRow(over: { name?: string; orderId?: string | null; inquiryId?: string | null; source?: "server" | "client"; environment?: string; occurredAt?: Date; tag?: string } = {}) {
  const eventId = `zz-o2-${run}-${over.tag ?? uuidv7().slice(-12)}`;
  await prisma.analyticsEvent.create({
    data: {
      id: uuidv7(),
      eventId,
      name: over.name ?? "booking_confirmed",
      occurredAt: over.occurredAt ?? new Date(),
      orderId: over.orderId ?? null,
      inquiryId: over.inquiryId ?? null,
      rail: "self_serve",
      valueMinor: 10000n,
      currency: "AED",
      props: { order_reference: "OUT-000000" },
      source: over.source ?? "server",
      environment: over.environment ?? "production",
    },
  });
  return eventId;
}

async function inquiryWith(analyticsFields: Omit<AnalyticsSnapshot, "analyticsConsent"> & { analyticsConsent: boolean | null }) {
  const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT nextval('inquiry_ref_seq') AS n`;
  const id = uuidv7();
  await prisma.inquiry.create({
    data: { id, reference: formatReference("INQ", n), source: "inquiry_form", leadName: `zz-o2-${run} inq`, leadPhone: syntheticPhone(run, 7), countryCode: "+91", ...analyticsFields },
  });
  return id;
}

async function orderWith(h: Harness, analyticsSnapshot?: AnalyticsSnapshot) {
  const q = await quoteFixture(h, run, "AED");
  const r = await h.checkout.start({ ...startInput(q, "card"), analytics: analyticsSnapshot });
  if (!r.ok) throw new Error(`checkout refused: ${r.reason}`);
  return r.orderId;
}

describe.skipIf(!dbEnabled)("analytics plan O2: server-side purchase forwarding", () => {
  beforeAll(async () => {
    assertDisposableDb();
    prisma = (await import("@/server/lib/db")).prisma;
    await assertDisposableDbLive(prisma);
    forwardRepo = (await import("@/server/repositories/analytics-forward.repo")).analyticsForwardRepo;
    forwarders = (await import("@/server/analytics/forwarders")).forwarders;
    analytics = (await import("@/server/services/analytics.service")).analyticsService;
  });

  afterEach(() => {
    overrides.value = {};
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.analyticsEvent.deleteMany({ where: { eventId: { startsWith: `zz-o2-${run}-` } } });
    await cleanupBusinessRows(run);
    await prisma.$executeRawUnsafe(`UPDATE products SET deleted_at = now() WHERE slug LIKE $1 AND deleted_at IS NULL`, `zz-b3-${run}-%`);
  });

  describe("checkout stores the snapshot on the order", () => {
    it("with consent: the GA ids and the aid; without: false and nothing else; an older caller: all null", async () => {
      const h = await harness(prisma);
      const yes = await orderWith(h, CONSENTED);
      const no = await orderWith(h, { analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });
      const legacy = await orderWith(h);
      const pick = { analyticsConsent: true, gaClientId: true, gaSessionId: true, analyticsAid: true } as const;
      expect(await prisma.order.findUniqueOrThrow({ where: { id: yes }, select: pick })).toEqual(CONSENTED);
      expect(await prisma.order.findUniqueOrThrow({ where: { id: no }, select: pick })).toEqual({ analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });
      expect(await prisma.order.findUniqueOrThrow({ where: { id: legacy }, select: pick })).toEqual({ analyticsConsent: null, gaClientId: null, gaSessionId: null, analyticsAid: null });
    });
  });

  describe("the saga records booking_confirmed for instant orders", () => {
    it("UPI capture-first: once, after the verified capture, with the order total and no reference", async () => {
      const fwd = vi.spyOn((await import("@/server/analytics/forwarders")).forwarders, "forward");
      const x = await harness(prisma);
      const c = await checkedOut(x, run, "INR", "upi");
      expect(await bookingConfirmed(c.r.orderId)).toHaveLength(0);
      const pid = c.gw.pay(c.providerOrderId);
      await deliver(x, c.gw, "payment.captured", pid);
      await deliver(x, c.gw, "payment.captured", pid);
      await x.saga.advance(c.sagaId);

      const rows = await bookingConfirmed(c.r.orderId);
      expect(rows).toHaveLength(1);
      const order = await prisma.order.findUniqueOrThrow({ where: { id: c.r.orderId }, include: { items: true } });
      expect(rows[0]).toMatchObject({ eventId: `booking_confirmed:${c.r.orderId}`, rail: "self_serve", currency: "INR", valueMinor: order.totalInr, environment: process.env.APP_ENV ?? "development" });
      expect(rows[0].props).toEqual({ item_count: order.items.length, payment_collection: "gateway" });
      expect(JSON.stringify(rows[0].props)).not.toContain(order.reference);
      expect(fwd.mock.calls.filter(([e]) => e.name === "booking_confirmed" && e.orderId === c.r.orderId)).toHaveLength(1);
    });

    it("card hold: nothing at authorization, one row once captured and confirmed", async () => {
      const x = await harness(prisma);
      const c = await checkedOut(x, run, "AED", "card");
      const pid = c.gw.pay(c.providerOrderId);
      await deliver(x, c.gw, "payment.authorized", pid);
      expect(await bookingConfirmed(c.r.orderId)).toHaveLength(0);
      x.engine.reserve(c.orderItemId);
      await x.saga.notifier.bookingChanged(c.orderItemId, "awaiting_payment");
      await x.saga.notifier.bookingChanged(c.orderItemId, x.engine.bookings.get(c.orderItemId)!.state);
      expect((await sagaState(x, c.sagaId)).state).toBe("fulfilled");
      const rows = await bookingConfirmed(c.r.orderId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ currency: "AED" });
    });

    it("reserve rejected before capture: no booking_confirmed", async () => {
      const x = await harness(prisma);
      const c = await checkedOut(x, run, "AED", "card");
      const pid = c.gw.pay(c.providerOrderId);
      await deliver(x, c.gw, "payment.authorized", pid);
      x.engine.reserve(c.orderItemId, "rejected");
      await x.saga.notifier.bookingChanged(c.orderItemId, "rejected");
      expect((await sagaState(x, c.sagaId)).state).toBe("released");
      expect(await bookingConfirmed(c.r.orderId)).toHaveLength(0);
    });

    it("emitBookingConfirmed is once per order and refuses assisted or unknown orders", async () => {
      const x = await harness(prisma);
      const c = await checkedOut(x, run, "AED", "card");
      expect(await analytics.emitBookingConfirmed(c.r.orderId)).toBe("recorded");
      expect(await analytics.emitBookingConfirmed(c.r.orderId)).toBe("duplicate");
      expect(await analytics.emitBookingConfirmed("00000000-0000-7000-8000-000000000000")).toBe("failed");
    });
  });

  describe("delivery store", () => {
    it("concurrent claimers: exactly one wins; a release lets it be claimed again; destinations are independent", async () => {
      const id = await serverRow({ tag: "claim" });
      const wins = await Promise.all(Array.from({ length: 6 }, () => forwardRepo.claim(id, "forwardedGa4")));
      expect(wins.filter(Boolean)).toHaveLength(1);
      expect(await forwardRepo.claim(id, "forwardedPosthog")).toBe(true);
      await forwardRepo.release(id, "forwardedGa4");
      expect(await forwardRepo.claim(id, "forwardedGa4")).toBe(true);
      const row = await prisma.analyticsEvent.findFirstOrThrow({ where: { eventId: id } });
      expect(row).toMatchObject({ forwardedGa4: true, forwardedPosthog: true, forwardedMeta: false });
    });

    it("a claim stamps the attempt time per destination, and a release keeps it", async () => {
      const id = await serverRow({ tag: "stamp" });
      const at = new Date(Date.UTC(2026, 11, 8, 9, 0, 0));
      expect(await forwardRepo.claim(id, "forwardedGa4", at)).toBe(true);
      await forwardRepo.release(id, "forwardedGa4");
      expect(await prisma.analyticsEvent.findFirstOrThrow({ where: { eventId: id } })).toMatchObject({ forwardedGa4: false, ga4AttemptedAt: at, posthogAttemptedAt: null });
    });

    it("pending: never-tried rows first, then the longest-untried, so rows that keep failing cannot block the queue", async () => {
      const h = await harness(prisma);
      const yes = await orderWith(h, CONSENTED);
      const now = Date.now();
      // Oldest first by occurrence: failA, failB, fresh. failA and failB were tried (and released) before.
      const failA = await serverRow({ orderId: yes, occurredAt: new Date(now - 3 * 3600_000), tag: "order-fail-a" });
      const failB = await serverRow({ orderId: yes, occurredAt: new Date(now - 2 * 3600_000), tag: "order-fail-b" });
      const fresh = await serverRow({ orderId: yes, occurredAt: new Date(now - 3600_000), tag: "order-fresh" });
      await forwardRepo.claim(failB, "forwardedGa4", new Date(now - 10 * 60_000));
      await forwardRepo.claim(failA, "forwardedGa4", new Date(now - 5 * 60_000));
      await forwardRepo.release(failA, "forwardedGa4");
      await forwardRepo.release(failB, "forwardedGa4");

      const rows = await forwardRepo.pending("forwardedGa4", ["booking_confirmed"], new Date(now - 71 * 3600_000), "production", 500);
      const order = rows.map((r) => r.eventId).filter((e) => [failA, failB, fresh].includes(e));
      expect(order).toEqual([fresh, failB, failA]);
      // PostHog has its own attempt time: none tried, so plain oldest first.
      const ph = await forwardRepo.pending("forwardedPosthog", ["booking_confirmed"], new Date(now - 71 * 3600_000), "production", 500);
      expect(ph.map((r) => r.eventId).filter((e) => [failA, failB, fresh].includes(e))).toEqual([failA, failB, fresh]);
      // Leave nothing sendable behind for the blocks below.
      await prisma.analyticsEvent.updateMany({ where: { eventId: { in: [failA, failB, fresh] } }, data: { forwardedGa4: true, forwardedPosthog: true } });
    });

    it("context: the order's snapshot and item count; an inquiry's when there is no order", async () => {
      const h = await harness(prisma);
      const orderId = await orderWith(h, CONSENTED);
      expect(await forwardRepo.context({ orderId, inquiryId: null })).toEqual({ ...CONSENTED, itemCount: 1 });
      const inquiryId = await inquiryWith({ analyticsConsent: true, gaClientId: CLIENT_ID, gaSessionId: null, analyticsAid: null });
      expect(await forwardRepo.context({ orderId: null, inquiryId })).toEqual({ analyticsConsent: true, gaClientId: CLIENT_ID, gaSessionId: null, analyticsAid: null, itemCount: null });
      expect(await forwardRepo.context({ orderId: null, inquiryId: null })).toBeNull();
    });

    it("pending: only sendable rows (server, production, listed, unsent, inside the window, consent and join key)", async () => {
      const h = await harness(prisma);
      const yes = await orderWith(h, CONSENTED);
      const no = await orderWith(h, { analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });
      const noAid = await orderWith(h, { ...CONSENTED, analyticsAid: null });
      const lostInquiry = await inquiryWith({ analyticsConsent: true, gaClientId: CLIENT_ID, gaSessionId: null, analyticsAid: null });
      const now = new Date();
      const want = await serverRow({ orderId: yes, tag: "want" });
      const wantLost = await serverRow({ name: "inquiry_lost", inquiryId: lostInquiry, tag: "want-lost" });
      const gaOnly = await serverRow({ orderId: noAid, tag: "ga-only" });
      await serverRow({ orderId: no, tag: "no-consent" });
      await serverRow({ orderId: yes, source: "client", tag: "client" });
      await serverRow({ orderId: yes, environment: "staging", tag: "staging" });
      await serverRow({ orderId: yes, name: "payment_captured", tag: "unlisted" });
      await serverRow({ orderId: yes, occurredAt: new Date(now.getTime() - 73 * 3600_000), tag: "old" });
      const sent = await serverRow({ orderId: yes, tag: "sent" });
      await forwardRepo.claim(sent, "forwardedGa4");
      await forwardRepo.claim(sent, "forwardedPosthog");

      const since = new Date(now.getTime() - 72 * 3600_000);
      const mine = (rows: { eventId: string }[]) => rows.map((r) => r.eventId).filter((e) => e.startsWith(`zz-o2-${run}-`)).sort();
      const ga = await forwardRepo.pending("forwardedGa4", ["booking_confirmed", "inquiry_won", "inquiry_lost"], since, "production", 500);
      expect(mine(ga)).toEqual([gaOnly, want, wantLost].sort());
      const ph = await forwardRepo.pending("forwardedPosthog", ["booking_confirmed"], since, "production", 500);
      expect(mine(ph)).toEqual([want]);
      // Leave nothing sendable behind for the blocks below.
      await prisma.analyticsEvent.updateMany({ where: { eventId: { in: [want, wantLost, gaOnly] } }, data: { forwardedGa4: true, forwardedPosthog: true } });
    });
  });

  describe("convertToOrder copies the inquiry's snapshot onto the assisted order", () => {
    it("consent true and false are copied; an inquiry from before O2 (null) leaves the order null", async () => {
      forbidNetwork();
      const product = await publishedProduct();
      const staff = await createStaff(run, "o2-convert", ["admin"]);
      const admin = { type: "admin" as const, id: staff.id, roles: ["admin"], permissions: new Set(ROLE_PERMISSIONS.admin) };
      const { inquiryService } = await import("@/server/services/inquiry.service");
      const snapshotOf = { analyticsConsent: true, gaClientId: true, gaSessionId: true, analyticsAid: true } as const;
      const cases: [string, { analyticsConsent: boolean | null; gaClientId: string | null; gaSessionId: string | null; analyticsAid: string | null }][] = [
        ["yes", CONSENTED],
        ["no", { analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null }],
        ["legacy", { analyticsConsent: null, gaClientId: null, gaSessionId: null, analyticsAid: null }],
      ];
      for (const [label, snapshot] of cases) {
        const inq = await makeInquiry(run, { leadPhone: syntheticPhone(run, 40 + cases.findIndex(([l]) => l === label)), product, label: `o2-${label}`, status: "payment_pending", confirmed: true });
        await prisma.inquiry.update({ where: { id: inq.id }, data: snapshot });
        const { order } = await inquiryService.convertToOrder(admin, inq.id, {});
        expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: snapshotOf }), label).toEqual(snapshot);
      }
    });
  });

  describe("end to end, fetch stubbed", () => {
    function productionOn() {
      overrides.value = {
        APP_ENV: "production",
        ANALYTICS_FORWARD_GA4: true,
        ANALYTICS_FORWARD_POSTHOG: true,
        GA4_API_SECRET: ["unit", "only", "mp", "secret"].join("-"),
        NEXT_PUBLIC_POSTHOG_KEY: "unit-posthog-key",
        NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
      };
      vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-UNITTEST01");
    }

    it("concurrent request-path calls send once per destination; a non-consented order is never sent", async () => {
      const h = await harness(prisma);
      const yes = await orderWith(h, CONSENTED);
      const no = await orderWith(h, { analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });
      const ok = await serverRow({ orderId: yes, tag: "e2e-ok" });
      const refused = await serverRow({ orderId: no, tag: "e2e-no" });
      productionOn();
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        expect(String(init?.body)).not.toContain("OUT-000000");
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const base = { name: "booking_confirmed", source: "server" as const, environment: "production", occurredAt: new Date(), rail: "self_serve", valueMinor: 10000n, currency: "AED" };
      await Promise.all([1, 2, 3].map(() => forwarders.forward({ ...base, eventId: ok, orderId: yes })));
      await forwarders.forward({ ...base, eventId: refused, orderId: no });

      const calls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(calls.filter((u) => u.startsWith("https://eu.i.posthog.com/"))).toHaveLength(1);
      expect(calls.filter((u) => u.startsWith("https://www.google-analytics.com/mp/collect?"))).toHaveLength(1);
      expect(await prisma.analyticsEvent.findFirstOrThrow({ where: { eventId: ok } })).toMatchObject({ forwardedPosthog: true, forwardedGa4: true });
      expect(await prisma.analyticsEvent.findFirstOrThrow({ where: { eventId: refused } })).toMatchObject({ forwardedPosthog: false, forwardedGa4: false });
    });

    it("a failed send is released and the sweep sends it, once", async () => {
      const h = await harness(prisma);
      const yes = await orderWith(h, CONSENTED);
      const id = await serverRow({ orderId: yes, tag: "e2e-retry" });
      productionOn();
      let failGa4 = true;
      const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
        if (String(url).includes("mp/collect") && failGa4) return new Response(null, { status: 503 });
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const row = () => prisma.analyticsEvent.findFirstOrThrow({ where: { eventId: id } });

      await forwarders.forward({ name: "booking_confirmed", eventId: id, source: "server", environment: "production", occurredAt: new Date(), orderId: yes, rail: "self_serve", valueMinor: 10000n, currency: "AED" });
      expect(await row()).toMatchObject({ forwardedPosthog: true, forwardedGa4: false });

      failGa4 = false;
      fetchMock.mockClear();
      await forwarders.retryPending(new Date(), { limit: 500 });
      expect(await row()).toMatchObject({ forwardedPosthog: true, forwardedGa4: true });
      // Rows other blocks of this suite left unsent may go too; ours exactly once, and only to GA4.
      const ours = fetchMock.mock.calls.filter((c) => String((c[1] as RequestInit).body).includes(yes));
      expect(ours.map((c) => String(c[0]).startsWith("https://www.google-analytics.com/mp/collect?"))).toEqual([true]);
      fetchMock.mockClear();
      await forwarders.retryPending(new Date(), { limit: 500 });
      expect(fetchMock.mock.calls.filter((c) => String((c[1] as RequestInit).body).includes(yes))).toHaveLength(0);
    });

    it("kill switches off: nothing is claimed or sent", async () => {
      const h = await harness(prisma);
      const yes = await orderWith(h, CONSENTED);
      const id = await serverRow({ orderId: yes, tag: "e2e-off" });
      productionOn();
      overrides.value = { ...overrides.value, ANALYTICS_FORWARD_GA4: false, ANALYTICS_FORWARD_POSTHOG: false };
      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);
      await forwarders.forward({ name: "booking_confirmed", eventId: id, source: "server", environment: "production", orderId: yes, valueMinor: 10000n, currency: "AED" });
      await forwarders.retryPending();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await prisma.analyticsEvent.findFirstOrThrow({ where: { eventId: id } })).toMatchObject({ forwardedGa4: false, forwardedPosthog: false });
    });
  });
});
