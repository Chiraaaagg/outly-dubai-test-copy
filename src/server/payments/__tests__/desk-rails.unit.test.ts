import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Staff Desk and the website's checkout (plan 31 §2.4, §2.27, §2.18 rows
 * "Exposure" and "INR and the website"): a rail listed in
 * `STRIPE_DESK_ONLY_RAILS` is refused by the public checkout only, and staff
 * payments never use up the website's exposure limits. The database is a
 * fake; synthetic amounts only. The saga's side of an INR staff order runs on
 * Postgres in desk-saga.db.test.ts.
 */

interface SagaRow {
  rail: string;
  state: string;
  order: { rail: "self_serve" | "assisted" };
}
interface CountWhere {
  rail: string;
  order?: { rail?: string };
}

const state = vi.hoisted(() => ({
  quote: null as Record<string, unknown> | null,
  holds: [] as SagaRow[],
  risky: [] as Array<{ rail: string; order: { rail: "self_serve" | "assisted" } }>,
}));

vi.mock("../../lib/db", () => {
  const count = (rows: Array<{ rail: string; order: { rail: string } }>, where: CountWhere) =>
    rows.filter((r) => r.rail === where.rail && (where.order?.rail === undefined || r.order.rail === where.order.rail)).length;
  return {
    prisma: {
      quote: { findUnique: async () => state.quote },
      setting: { findUnique: async () => null },
      paymentSaga: { count: async ({ where }: { where: CountWhere }) => count(state.holds, where) },
      payment: { count: async ({ where }: { where: CountWhere }) => count(state.risky, where) },
      customerRemedy: { aggregate: async () => ({ _sum: { amountMinor: null } }) },
    },
    TX_OPTIONS: {},
  };
});

const { resetEnvCache } = await import("../../lib/env");
const { checkoutService, createCheckoutService } = await import("../checkout.service");
const { configurePaymentGateways, createGatewayRegistry, paymentGateways, publicPaymentGateways, withoutRails } = await import("../registry");
const { StripeGateway } = await import("../stripe/stripe-gateway");
const { stripeConfigFrom, stripeConfigProblems, stripeDeskOnlyRails, stripeDeskOnlyRailsProblem } = await import("../stripe/stripe.config");
const { ACCOUNT_ID, FakeStripe, TEST_KEY, testConfig, WEBHOOK_SECRET } = await import("./_stripe-fake");

const NOW = new Date("2030-01-10T08:00:00Z");
const gateway = () => new StripeGateway({ config: testConfig({ rails: ["aed_card", "inr_pacb"] }), client: new FakeStripe(() => NOW), now: () => NOW });
const NOT_CONFIGURED = expect.objectContaining({ code: "NOT_CONFIGURED" });

const BASE = { APP_ENV: "development" as const, PAYMENTS_STRIPE: "test", STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_ACCOUNT_ID: ACCOUNT_ID };

const MALFORMED = ["inr", "INR_PACB", "inr_pacb,", "inr_pacb,inr_pacb", "inr_pacb;aed_card", "aed_crad"];

const GUEST = "00000000-0000-7000-8000-0000000000a1";
const QUOTE = "00000000-0000-7000-8000-0000000000b1";

function quote(currency: "AED" | "INR") {
  return {
    id: QUOTE,
    ownerKind: "guest",
    guestSessionId: GUEST,
    customerId: null,
    currency,
    status: "active",
    usedByOrderId: null,
    totalMinor: 10_000n,
    // The production service reads the real clock.
    expiresAt: new Date(Date.now() + 10 * 60_000),
    lines: [
      {
        productId: "00000000-0000-7000-8000-0000000000c1",
        variantId: "v1",
        mappingId: "00000000-0000-7000-8000-0000000000d1",
        supplierEnvironment: "test",
        serviceDate: "2030-01-15",
        slotRef: null,
        units: { adult: 1 },
        unitDefinitions: [{ unitId: "adult", supplierUnit: "adult" }],
        chargedMinor: "10000",
        discountAllocMinor: "0",
        taxAllocMinor: "0",
        supplierNetAedMinor: "5000",
        margin: {},
        freeCancellationUntilUtc: null,
        nonRefundableAfterConfirm: true,
      },
    ],
  };
}

const START = {
  owner: { kind: "guest" as const, guestSessionId: GUEST },
  quoteId: QUOTE,
  verificationId: "00000000-0000-7000-8000-0000000000e1",
  method: "card",
  traveller: { fullName: "Synthetic Traveller", phoneE164: "+971501234567", email: null },
  returnUrl: "http://localhost:3000/checkout/return",
  ip: null,
};

beforeEach(() => {
  state.quote = null;
  state.holds = [];
  state.risky = [];
});

afterEach(() => {
  configurePaymentGateways(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("STRIPE_DESK_ONLY_RAILS", () => {
  it("empty or unset lists no rail; a valid list is read in order", () => {
    for (const v of [undefined, "", "  "]) expect(stripeDeskOnlyRails({ STRIPE_DESK_ONLY_RAILS: v })).toEqual([]);
    expect(stripeDeskOnlyRails({ STRIPE_DESK_ONLY_RAILS: "inr_pacb" })).toEqual(["inr_pacb"]);
    expect(stripeDeskOnlyRails({ STRIPE_DESK_ONLY_RAILS: " inr_pacb , aed_card " })).toEqual(["inr_pacb", "aed_card"]);
  });

  it("a malformed list keeps Stripe on and leaves the website its default rail only", () => {
    for (const v of MALFORMED) {
      expect(stripeDeskOnlyRails({ STRIPE_DESK_ONLY_RAILS: v }), v).toEqual(["inr_pacb"]);
      expect(stripeConfigProblems({ ...BASE, STRIPE_DESK_ONLY_RAILS: v }), v).toEqual([]);
      expect(stripeConfigFrom({ ...BASE, STRIPE_DESK_ONLY_RAILS: v }), v).toEqual(stripeConfigFrom(BASE));
    }
  });

  it("the problem names the setting, never its value, and only while Stripe is on", () => {
    for (const v of MALFORMED) expect(stripeDeskOnlyRailsProblem({ ...BASE, STRIPE_DESK_ONLY_RAILS: v }), v).toContain("STRIPE_DESK_ONLY_RAILS must be");
    // A key pasted into the wrong setting must not be repeated.
    expect(stripeDeskOnlyRailsProblem({ ...BASE, STRIPE_DESK_ONLY_RAILS: TEST_KEY })).not.toContain(TEST_KEY);
    for (const v of [undefined, "", "  ", "inr_pacb", "aed_card,inr_pacb"]) expect(stripeDeskOnlyRailsProblem({ ...BASE, STRIPE_DESK_ONLY_RAILS: v }), String(v)).toBeNull();
    expect(stripeDeskOnlyRailsProblem({ ...BASE, PAYMENTS_STRIPE: "off", STRIPE_DESK_ONLY_RAILS: "inr" })).toBeNull();
  });

  it("a valid list changes nothing in the Stripe configuration itself", () => {
    const rails = { ...BASE, STRIPE_RAILS: "aed_card,inr_pacb" };
    expect(stripeConfigFrom({ ...rails, STRIPE_DESK_ONLY_RAILS: "inr_pacb" })).toEqual(stripeConfigFrom(rails));
  });
});

describe("the wiring and the health warnings, from the environment", () => {
  /** A fresh process: the wiring logs once per process and reads the environment on first use. */
  async function boot(vars: Record<string, string | undefined>) {
    for (const [k, v] of Object.entries({ ...BASE, STRIPE_RAILS: "aed_card,inr_pacb", ...vars })) vi.stubEnv(k, v);
    vi.resetModules();
    const { log } = await import("../../lib/logger");
    const error = vi.spyOn(log, "error").mockImplementation(() => {});
    await import("../../wiring");
    const registry = await import("../registry");
    const { assertBootEnv } = await import("../../lib/env");
    const stripeWarnings = () => assertBootEnv().filter((p) => p.startsWith("Stripe"));
    return { ...registry, error, stripeWarnings };
  }

  it("a malformed list: the website takes AED cards only, the Desk both rails, one error is logged and health shows it", async () => {
    const p = await boot({ STRIPE_DESK_ONLY_RAILS: "inr_pcab" });
    expect(p.publicPaymentGateways.forRail("aed_card").account().provider).toBe("stripe");
    expect(() => p.publicPaymentGateways.forRail("inr_pacb")).toThrow(NOT_CONFIGURED);
    for (const rail of ["aed_card", "inr_pacb"] as const) expect(p.paymentGateways.forRail(rail).account().provider).toBe("stripe");
    expect(p.error.mock.calls).toEqual([["payments.desk_only_rails_invalid", { problem: expect.stringContaining("STRIPE_DESK_ONLY_RAILS") }]]);
    expect(JSON.stringify(p.error.mock.calls)).not.toContain("inr_pcab");
    expect(p.stripeWarnings()).toEqual([expect.stringMatching(/^Stripe setting ignored: STRIPE_DESK_ONLY_RAILS must be/)]);
  });

  it("empty restricts nothing and a valid list restricts its rails, both without an error", async () => {
    const open = await boot({ STRIPE_DESK_ONLY_RAILS: "" });
    for (const rail of ["aed_card", "inr_pacb"] as const) expect(open.publicPaymentGateways.forRail(rail).account().provider).toBe("stripe");
    expect(open.error).not.toHaveBeenCalled();
    expect(open.stripeWarnings()).toEqual([]);

    const valid = await boot({ STRIPE_DESK_ONLY_RAILS: "aed_card" });
    expect(() => valid.publicPaymentGateways.forRail("aed_card")).toThrow(NOT_CONFIGURED);
    expect(valid.publicPaymentGateways.forRail("inr_pacb").account().provider).toBe("stripe");
    expect(valid.error).not.toHaveBeenCalled();
  });

  it("any other Stripe problem still refuses every rail", async () => {
    const p = await boot({ STRIPE_WEBHOOK_SECRET: undefined, STRIPE_DESK_ONLY_RAILS: "inr_pcab" });
    for (const registry of [p.paymentGateways, p.publicPaymentGateways]) expect(() => registry.forRail("aed_card")).toThrow(NOT_CONFIGURED);
    expect(p.error.mock.calls.map(([event]) => event)).toEqual(["payments.stripe_refused", "payments.desk_only_rails_invalid"]);
    expect(p.stripeWarnings()).toEqual(["Stripe refused: STRIPE_WEBHOOK_SECRET is missing", expect.stringMatching(/^Stripe setting ignored: /)]);
  });
});

describe("the public view of the registry", () => {
  it("refuses a listed rail and serves the others; the full registry serves them all", () => {
    const g = gateway();
    configurePaymentGateways(() => ({ gateways: [g], production: false, deskOnlyRails: ["inr_pacb"] }));
    expect(() => publicPaymentGateways.forRail("inr_pacb")).toThrow(NOT_CONFIGURED);
    expect(publicPaymentGateways.forRail("aed_card")).toBe(g);
    // The saga, the inbox and the refund driver find a staff order's gateway here.
    expect(paymentGateways.forRail("inr_pacb")).toBe(g);
    expect(paymentGateways.forRail("aed_card")).toBe(g);
    expect(paymentGateways.forProvider("stripe")).toBe(g);
    expect(publicPaymentGateways.forProvider("stripe")).toBe(g);
  });

  it("an empty or absent list equals today", () => {
    const g = gateway();
    for (const deskOnlyRails of [undefined, []]) {
      configurePaymentGateways(() => ({ gateways: [g], production: false, deskOnlyRails }));
      for (const rail of ["aed_card", "inr_pacb"] as const) expect(publicPaymentGateways.forRail(rail)).toBe(g);
    }
    const all = createGatewayRegistry([g], { production: false });
    expect(withoutRails(all, [])).toBe(all);
  });

  it("no gateway configured: both views answer NOT_CONFIGURED", () => {
    for (const registry of [paymentGateways, publicPaymentGateways]) expect(() => registry.forRail("aed_card")).toThrow(NOT_CONFIGURED);
  });
});

describe("the website's checkout, as the process wires it", () => {
  const start = async (currency: "AED" | "INR", deskOnlyRails?: Array<"aed_card" | "inr_pacb">) => {
    vi.stubEnv("INSTANT_RELEASE_ENABLED", "true");
    resetEnvCache();
    configurePaymentGateways(() => ({ gateways: [gateway()], production: false, deskOnlyRails }));
    state.quote = quote(currency);
    return checkoutService.start(START);
  };

  it("INR is not configured while its rail is for the Desk only; AED goes on", async () => {
    expect(await start("INR", ["inr_pacb"])).toEqual({ ok: false, reason: "payments_not_configured" });
    // The next gate: no exposure row in this fake database.
    expect(await start("AED", ["inr_pacb"])).toEqual({ ok: false, reason: "exposure_cap" });
  });

  it("with the list empty INR passes the rail gate as today", async () => {
    expect(await start("INR")).toEqual({ ok: false, reason: "exposure_cap" });
    expect(await start("INR", [])).toEqual({ ok: false, reason: "exposure_cap" });
  });
});

describe("exposure counts website orders only", () => {
  const service = createCheckoutService({
    gateways: publicPaymentGateways,
    releaseEnabled: () => true,
    readiness: { evaluate: async () => { throw new Error("not asked"); } } as never,
    salesOpen: async () => true,
    admission: async () => true,
    exposureLimits: async () => ({ maxUncapturedHolds: 3, maxRiskyPaymentsPer15Min: 2, outlyFundedWindowDays: 30, outlyFundedCapMinor: { INR: 0, AED: 0 }, maxInstantOrderAedMinor: 50_000 }),
    fxInrPerAed: async () => null,
    now: () => NOW,
  });
  const hold = (rail: "self_serve" | "assisted"): SagaRow => ({ rail: "aed_card", state: "authorized", order: { rail } });
  const failedPayment = (rail: "self_serve" | "assisted") => ({ rail: "aed_card", order: { rail } });

  it("three staff holds do not block the website; three website holds do", async () => {
    state.holds = [hold("assisted"), hold("assisted"), hold("assisted")];
    expect(await service.exposure("aed_card", "AED")).toBe(true);
    state.holds = [hold("self_serve"), hold("self_serve"), hold("self_serve")];
    expect(await service.exposure("aed_card", "AED")).toBe(false);
  });

  it("the website's own count is the same with and without staff holds beside it", async () => {
    state.holds = [hold("self_serve"), hold("self_serve")];
    expect(await service.exposure("aed_card", "AED")).toBe(true);
    state.holds.push(hold("assisted"), hold("assisted"));
    expect(await service.exposure("aed_card", "AED")).toBe(true);
    state.holds.push(hold("self_serve"));
    expect(await service.exposure("aed_card", "AED")).toBe(false);
  });

  it("a staff client's declined cards do not block the website; the website's own do", async () => {
    state.risky = [failedPayment("assisted"), failedPayment("assisted"), failedPayment("assisted")];
    expect(await service.exposure("aed_card", "AED")).toBe(true);
    state.risky.push(failedPayment("self_serve"), failedPayment("self_serve"));
    expect(await service.exposure("aed_card", "AED")).toBe(false);
  });
});
