import { describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/types";
import type { Permission } from "../../lib/permissions";
import { QUOTE_TTL_MS, type SupplierQuoteResult } from "../../quotes/contracts";
import { storedLineJson } from "../../services/quote.service";
import { tieredPolicyText } from "../../quotes/supplier-line-rules";
import { assessReadiness, READINESS_RULES_VERSION, type MappingReadiness } from "../../services/readiness.service";
import type { StaffSupplierQuoteResult } from "../../services/supplier-quote.service";
import { ADULT, CHILD, fakeMargin, instantDoc, mapping, MAPPING_ID, product, PRODUCT_ID } from "../../services/__tests__/_b2-fakes";
import { draftHashOf } from "../desk-commit";
import { createDeskQuoteService, type DeskQuoteDeps, type DeskQuoteStore, type SavePriceInput } from "../desk-quote.service";
import { deskRefusal, deskRefusalCode } from "../desk-refusal";
import type { DeskActor, DeskDraft, DeskLimits, DeskLineDraft } from "../contracts";

/**
 * The Desk's price check (plan 2.3 step 1, 2.8, 2.9, 2.12, 2.18). The real readiness, line
 * and floor rules; fakes for the supplier, the rate and the database. Synthetic figures only.
 */

type DeskFile = Awaited<ReturnType<DeskQuoteStore["file"]>>;

const NOW = new Date("2026-11-01T08:00:00Z"); // 12:00 in Dubai
const DATE = "2026-11-05";
const FILE_ID = "0190a000-0000-7000-8000-0000000000f1";

const LIMITS: DeskLimits = {
  maxOrderSellAedMinor: 350_000,
  approvalFromTotalAedMinor: 250_000,
  maxNetPerBookingMinor: 50_000,
  maxNetPerStaffPerDayMinor: 250_000,
  minWalletAfterMinor: 0,
  maxItemsPerOrder: 1,
  maxDeskUncapturedHolds: 5,
  maxDeskRiskyPaymentsPer15Min: 10,
  staffReadsPerMinute: 6,
  pilotStaffIds: [],
  linkCurrencies: ["AED"],
  linkMaxHours: 24,
};

const actor = (...permissions: Permission[]): DeskActor => ({ type: "agent", id: "0190a000-0000-7000-8000-0000000000b1", email: "agent@example.test", displayName: "Agent", roles: [], permissions: new Set(permissions), sessionId: "0190a000-0000-7000-8000-0000000000b2" });
const AGENT = actor("desk.use", "desk.commit");
const MANAGER = actor("desk.use", "desk.commit", "desk.approve", "desk.costs.view");

type Yes = Extract<SupplierQuoteResult, { ok: true }>;
/** Two adults sell at AED 400; the invented net is AED 200. */
const yes = (over: Partial<Yes> = {}): Yes => ({
  ok: true,
  slotRef: "17@09:00",
  netAedMinor: 20_000n,
  netUsdMinor: 5_400n,
  checkedAt: NOW.toISOString(),
  capacity: "limited",
  seatsLeft: 12,
  cutoffUtc: "2026-11-05T03:00:00.000Z",
  issuesTicketsAtConfirm: "yes",
  supplierFreeCancellationUntilUtc: null,
  ticketValidUntil: null,
  ...over,
});

const line = (over: Partial<DeskLineDraft> = {}): DeskLineDraft => ({ productId: PRODUCT_ID, variantId: "shared", mappingId: MAPPING_ID, serviceDate: DATE, slotRef: "09:00", units: { adult: 2 }, pickup: null, ...over });

interface WorldOptions {
  lines?: DeskLineDraft[];
  supplier?: StaffSupplierQuoteResult;
  limits?: Partial<DeskLimits> | null;
  doc?: Partial<Activity>;
  mapping?: Partial<MappingReadiness>;
  file?: Partial<DeskFile>;
  requestOpen?: boolean;
  link?: { totalMinor: bigint; totalAedMinor: bigint } | null;
  rate?: string | null;
  margin?: ReturnType<typeof fakeMargin>;
  store?: Partial<DeskQuoteStore>;
  enabled?: boolean;
  /** The switch for partial refund steps (doc 32); "down": its read fails. */
  partial?: boolean | "down";
}

function world(opts: WorldOptions = {}) {
  const draft: DeskDraft = { lines: opts.lines ?? [line()] };
  const file = { inquiryId: FILE_ID, draft, approvalBaseline: null, approvalRequestedAt: null, ...opts.file } as unknown as DeskFile;
  const saves: SavePriceInput[] = [];
  const supplierQuote = vi.fn<DeskQuoteDeps["supplierQuote"]>(async () => opts.supplier ?? yes());
  const margin = opts.margin ?? fakeMargin();
  const svc = createDeskQuoteService({
    enabled: () => opts.enabled ?? true,
    limits: async () => (opts.limits === null ? null : { ...LIMITS, ...opts.limits }),
    readiness: {
      async assess(productId) {
        const a = await assessReadiness({ product: product({}, instantDoc(opts.doc)), mappings: [mapping({ accountId: "synthetic-account", ...opts.mapping })], releaseEnabled: true, margin: fakeMargin() });
        return { ...a, result: { productId, requested: a.requested, effective: a.effective, reasons: a.reasons, readinessVersion: READINESS_RULES_VERSION, evaluatedAt: NOW.toISOString() } };
      },
    },
    supplierQuote,
    margin,
    inrPerAed: async () => (opts.rate === undefined ? "25.00" : opts.rate),
    partialRefundSteps: async () => {
      if (opts.partial === "down") throw new Error("connect ECONNREFUSED");
      return opts.partial ?? false;
    },
    store: {
      file: async () => file,
      linkFile: async () => ({ file, link: opts.link ?? null }),
      requestOpen: async () => opts.requestOpen ?? false,
      save: async (input) => {
        saves.push(input);
        return [];
      },
      ...opts.store,
    },
    now: () => NOW,
  });
  return { svc, saves, supplierQuote, margin, draft };
}

const refusal = async (p: Promise<unknown>) => deskRefusalCode(await p.then(() => null, (e: unknown) => e));
const json = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x));

describe("deskQuoteService.price", () => {
  it("answers the website price from one fresh read, for ten minutes", async () => {
    const w = world();
    const check = await w.svc.price(AGENT, FILE_ID);
    expect(check).toEqual({
      quoteId: expect.any(String),
      draftHash: draftHashOf(w.draft),
      currency: "AED",
      totalMinor: 40_000,
      totalAedMinor: 40_000,
      seatsLeft: 12,
      slotLabel: "09:00",
      termsHash: "a".repeat(64),
      freeCancellationUntil: null,
      nonRefundableAfterConfirm: true,
      withinPolicy: true,
      checkedAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + QUOTE_TTL_MS).toISOString(),
    });
    expect(w.supplierQuote).toHaveBeenCalledExactlyOnceWith({ mappingId: MAPPING_ID, serviceDate: DATE, slotRef: "09:00", supplierUnits: { adult: 2 }, pickup: null }, 6);
    expect(w.saves).toHaveLength(1);
    expect(w.saves[0]).toMatchObject({ fileId: FILE_ID, link: null, compare: false });
  });

  it("never lives past the supplier's cut-off, and keeps the cut-off for the link", async () => {
    const cutoffUtc = new Date(NOW.getTime() + 6 * 60_000).toISOString();
    const w = world({ supplier: yes({ cutoffUtc }) });
    expect((await w.svc.price(AGENT, FILE_ID)).expiresAt).toBe(cutoffUtc);
    const [save] = w.saves;
    expect(save.outcome.ok && save.outcome.priced[0].cutoffUtc).toBe(cutoffUtc);
  });

  it("no cost in the check, whoever asks", async () => {
    for (const who of [AGENT, MANAGER]) {
      const w = world({ supplier: yes({ netAedMinor: 23_457n, netUsdMinor: 6_389n }) });
      const check = await w.svc.price(who, FILE_ID);
      const [save] = w.saves;
      const stored = save.outcome.ok ? save.outcome.priced[0].check : null;
      for (const shown of [check, stored]) {
        expect(Object.values(shown!)).not.toContain(23_457);
        expect(Object.values(shown!)).not.toContain(6_389);
        expect(Object.keys(shown!).filter((k) => /net|cost|margin/i.test(k))).toEqual([]);
      }
    }
  });

  it("the stored line is the one the engine books from", async () => {
    const w = world();
    await w.svc.price(AGENT, FILE_ID);
    const [save] = w.saves;
    if (!save.outcome.ok) throw new Error("expected a price");
    // `quoteLineSchema` in engine-saga.service.ts, field by field.
    expect(storedLineJson(save.outcome.priced[0].lines[0])).toMatchObject({
      index: 0,
      mappingId: MAPPING_ID,
      approvedOfferHash: "a".repeat(64),
      supplierEnvironment: "test",
      supplierAccountId: "synthetic-account",
      serviceDate: DATE,
      slotRef: "17@09:00",
      units: { adult: 2 },
      unitDefinitions: [{ unitId: "adult", supplierUnit: "adult" }],
      pickup: null,
      supplierNetAedMinor: "20000",
      supplierNetUsdMinor: "5400",
      chargedMinor: "40000",
      discountAllocMinor: "0",
      taxAllocMinor: "0",
      freeCancellationUntilUtc: null,
      nonRefundableAfterConfirm: true,
    });
  });

  it("a party above the seats is refused, the refusal is kept and the draft is not touched", async () => {
    const w = world({ supplier: yes({ seatsLeft: 1 }) });
    expect(await refusal(w.svc.price(AGENT, FILE_ID))).toBe("no_seats");
    expect(w.saves).toEqual([expect.objectContaining({ outcome: { ok: false, code: "no_seats", text: expect.any(String) } })]);
    expect(await refusal(world({ supplier: yes({ seatsLeft: 2 }) }).svc.price(AGENT, FILE_ID))).toBeNull();
  });

  it("the free cancellation deadline is never later than the supplier's", async () => {
    // 24 hours before 09:00 Dubai on the service date is 05:00 UTC the day before.
    const refundable = { doc: { freeCancellationHours: 24 }, mapping: { issuesTicketsAtConfirm: "no" as const, supplierFreeCancellationHours: 24 } };
    const ok = world({ ...refundable, supplier: yes({ issuesTicketsAtConfirm: "no", supplierFreeCancellationUntilUtc: "2026-11-04T05:00:00.000Z" }) });
    expect(await ok.svc.price(AGENT, FILE_ID)).toMatchObject({ freeCancellationUntil: "2026-11-04T05:00:00.000Z", nonRefundableAfterConfirm: false });
    const tighter = world({ ...refundable, supplier: yes({ issuesTicketsAtConfirm: "no", supplierFreeCancellationUntilUtc: "2026-11-04T04:59:00.000Z" }) });
    expect(await refusal(tighter.svc.price(AGENT, FILE_ID))).toBe("not_bookable");
  });

  it("the partial refund steps are on the check and the stored line, and change the terms hash", async () => {
    const RULES = [{ moreThanHours: 72, refundPercent: 100 }, { moreThanHours: 48, refundPercent: 75 }, { moreThanHours: 24, refundPercent: 50 }];
    // 72 hours before 09:00 Dubai on the service date.
    const until = "2026-11-02T05:00:00.000Z";
    const tiered = (partial: WorldOptions["partial"], rules = RULES, supplierUntil = until) =>
      world({
        partial,
        doc: { freeCancellationHours: 72 },
        mapping: { issuesTicketsAtConfirm: "no", supplierFreeCancellationHours: 72 },
        supplier: yes({ issuesTicketsAtConfirm: "no", supplierFreeCancellationUntilUtc: supplierUntil, supplierRefundRules: rules }),
      });
    const on = tiered(true);
    const check = await on.svc.price(AGENT, FILE_ID);
    expect(check).toMatchObject({ freeCancellationUntil: until, nonRefundableAfterConfirm: false, refundSteps: { basis: "slot_start", steps: [{ percent: 75, untilUtc: "2026-11-03T05:00:00.000Z" }, { percent: 50, untilUtc: "2026-11-04T05:00:00.000Z" }] } });
    const [save] = on.saves;
    if (!save.outcome.ok) throw new Error("expected a price");
    expect(storedLineJson(save.outcome.priced[0].lines[0])).toMatchObject({ refundSteps: check.refundSteps });
    expect(check.termsHash).not.toBe("a".repeat(64));
    // The same steps give the same hash; another percent gives another one.
    expect((await tiered(true).svc.price(AGENT, FILE_ID)).termsHash).toBe(check.termsHash);
    expect((await tiered(true, [RULES[0], { moreThanHours: 48, refundPercent: 70 }, RULES[2]]).svc.price(AGENT, FILE_ID)).termsHash).not.toBe(check.termsHash);

    const off = tiered(false);
    const plain = await off.svc.price(AGENT, FILE_ID);
    expect(plain).not.toHaveProperty("refundSteps");
    expect(plain.termsHash).toBe("a".repeat(64));
    const [s] = off.saves;
    expect(s.outcome.ok && s.outcome.priced[0].lines[0]).not.toHaveProperty("refundSteps");
  });

  it("an unread switch is \"try again\" for the agent, the manager and the client's link, and nothing is written", async () => {
    // The page names the steps: read as "off" it would be "not bookable", which closes a link.
    const rules = [{ moreThanHours: 72, refundPercent: 100 }, { moreThanHours: 48, refundPercent: 75 }];
    const page = { freeCancellationHours: 72, cancellationPolicy: tieredPolicyText(72, rules, false)! };
    const mapping = { issuesTicketsAtConfirm: "no" as const, supplierFreeCancellationHours: 72, supplierRefundRules: rules, pickupOffered: false };
    const supplier = yes({ issuesTicketsAtConfirm: "no", supplierFreeCancellationUntilUtc: "2026-11-02T05:00:00.000Z", supplierRefundRules: rules });
    for (const doc of [{}, page]) {
      const w = world({ partial: "down", doc, file: { approvalBaseline: {} }, requestOpen: true, ...(doc === page ? { mapping, supplier } : {}) });
      expect(await refusal(w.svc.price(AGENT, FILE_ID))).toBe("supplier_unavailable");
      expect(await refusal(w.svc.refreshForApproval(MANAGER, FILE_ID))).toBe("supplier_unavailable");
      expect(await refusal(w.svc.priceForLink(actor("desk.commit"), FILE_ID, "AED"))).toBe("supplier_unavailable");
      expect(w.supplierQuote).not.toHaveBeenCalled();
      expect(w.saves).toEqual([]);
    }
    expect(await refusal(world({ partial: true, doc: page, mapping, supplier }).svc.price(AGENT, FILE_ID))).toBeNull();
    expect(await refusal(world({ partial: false, doc: page, mapping, supplier }).svc.price(AGENT, FILE_ID))).toBe("not_bookable");
  });

  it("limits at their edges: the largest sale before any read, the cost limit after it", async () => {
    expect(await refusal(world({ limits: { maxOrderSellAedMinor: 40_000 } }).svc.price(AGENT, FILE_ID))).toBeNull();
    const over = world({ limits: { maxOrderSellAedMinor: 39_999 } });
    expect(await refusal(over.svc.price(AGENT, FILE_ID))).toBe("over_desk_limit");
    expect(over.supplierQuote).not.toHaveBeenCalled();
    expect(await refusal(world({ limits: { maxNetPerBookingMinor: 20_000 } }).svc.price(AGENT, FILE_ID))).toBeNull();
    const cost = world({ limits: { maxNetPerBookingMinor: 19_999 } });
    const error = await cost.svc.price(AGENT, FILE_ID).then(() => null, (e: unknown) => e);
    expect(deskRefusalCode(error)).toBe("over_cost_limit");
    expect(json([error, cost.saves[0].outcome])).not.toMatch(/19999|20000/);
  });

  it("the floor is tested on the fresh net, and missing settings refuse", async () => {
    // 15 percent of 40,000 leaves 34,000 as the highest net.
    expect(await refusal(world({ supplier: yes({ netAedMinor: 34_000n }) }).svc.price(AGENT, FILE_ID))).toBeNull();
    expect(await refusal(world({ supplier: yes({ netAedMinor: 34_100n }) }).svc.price(AGENT, FILE_ID))).toBe("below_floor");
    const noLimits = world({ limits: null });
    expect(await refusal(noLimits.svc.price(AGENT, FILE_ID))).toBe("limits_missing");
    expect(noLimits.supplierQuote).not.toHaveBeenCalled();
  });

  it("a busy or silent supplier keeps the last price: nothing is written", async () => {
    for (const [supplier, code] of [
      [{ ok: false, reason: "read_budget" }, "read_budget"],
      [{ ok: false, reason: "supplier_unavailable" }, "supplier_unavailable"],
      [{ ok: false, reason: "availability_unknown" }, "supplier_unavailable"],
      // Intake refuses a line without the supplier's USD figure, so the client is never asked to pay for one.
      [yes({ netUsdMinor: null }), "supplier_unavailable"],
      [yes({ netAedMinor: 0n }), "supplier_unavailable"],
    ] as const) {
      const w = world({ supplier });
      expect(await refusal(w.svc.price(AGENT, FILE_ID))).toBe(code);
      expect(w.saves).toEqual([]);
    }
  });

  it("an unfinished draft costs no read", async () => {
    const own = [{ ...ADULT, ageMin: 9 }, { ...CHILD, ageMax: 8 }];
    const ownAges: WorldOptions = { doc: { variants: [{ ...instantDoc().variants[0], units: own }] } };
    const cases: WorldOptions[] = [
      { lines: [] },
      { lines: [line({ serviceDate: null })] },
      { lines: [line({ slotRef: null })] },
      { lines: [line({ units: {} })] },
      { lines: [line({ units: { adult: 11 } })] },
      { lines: [line({ units: { adult: 1, senior: 1 } })] },
      { lines: [line({ pickup: { hotelRef: "42", hotelName: "Example Hotel" } })] },
      { doc: { pickupIncluded: true }, mapping: { pickupOffered: true } },
      { ...ownAges, lines: [line({ units: { adult: 1, child: 1 } })] },
      { ...ownAges, lines: [line({ units: { adult: 1, child: 1 }, ages: { child: [10] } })] },
    ];
    for (const c of cases) {
      const w = world(c);
      expect(await refusal(w.svc.price(AGENT, FILE_ID)), json(c.lines)).toBe("draft_incomplete");
      expect(w.supplierQuote).not.toHaveBeenCalled();
      expect(w.saves).toEqual([]);
    }
    expect(await refusal(world({ ...ownAges, lines: [line({ units: { adult: 1, child: 1 }, ages: { child: [8] } })] }).svc.price(AGENT, FILE_ID))).toBeNull();
  });

  it("an offer that is off, or that moved to another supplier link, is not bookable", async () => {
    expect(await refusal(world({ mapping: { capabilityReady: false } }).svc.price(AGENT, FILE_ID))).toBe("not_bookable");
    expect(await refusal(world({ lines: [line({ mappingId: "0190a000-0000-7000-8000-0000000000ab" })] }).svc.price(AGENT, FILE_ID))).toBe("not_bookable");
  });

  it("needs desk.use, the switch, and a file this person may act on", async () => {
    await expect(world().svc.price(actor(), FILE_ID)).rejects.toMatchObject({ status: 403 });
    expect(await refusal(world({ enabled: false }).svc.price(AGENT, FILE_ID))).toBe("desk_off");
    const w = world({ store: { file: async () => Promise.reject(deskRefusal("not_your_file")) } });
    expect(await refusal(w.svc.price(AGENT, FILE_ID))).toBe("not_your_file");
    expect(w.supplierQuote).not.toHaveBeenCalled();
  });

  it("a draft edited while the supplier answered: the price is not handed out", async () => {
    const w = world({ store: { save: async () => Promise.reject(deskRefusal("quote_mismatch")) } });
    expect(await refusal(w.svc.price(AGENT, FILE_ID))).toBe("quote_mismatch");
  });
});

describe("more than one currency", () => {
  const both: WorldOptions = { limits: { linkCurrencies: ["AED", "INR"] } };

  it("one quote for each, from one supplier read", async () => {
    const w = world(both);
    expect((await w.svc.price(AGENT, FILE_ID)).currency).toBe("AED");
    expect(w.supplierQuote).toHaveBeenCalledTimes(1);
    const [save] = w.saves;
    if (!save.outcome.ok) throw new Error("expected a price");
    expect(save.outcome.priced.map((p) => [p.currency, p.check.totalMinor])).toEqual([["AED", 40_000], ["INR", 1_000_000]]);
    expect(new Set(save.outcome.priced.map((p) => p.check.quoteId)).size).toBe(2);
    expect(save.outcome.priced[1].check.totalAedMinor).toBeGreaterThanOrEqual(40_000);
  });

  it("no rate, or below the floor in rupees, leaves INR out while AED passes", async () => {
    for (const c of [{ rate: null }, { margin: fakeMargin({ fxMissing: true }) }]) {
      const w = world({ ...both, ...c });
      expect((await w.svc.price(AGENT, FILE_ID)).currency).toBe("AED");
      const [save] = w.saves;
      expect(save.outcome.ok && save.outcome.priced.map((p) => p.currency)).toEqual(["AED"]);
    }
  });
});

describe("deskQuoteService.refreshForApproval", () => {
  const open: WorldOptions = { requestOpen: true, file: { approvalBaseline: { any: "baseline" }, approvalRequestedAt: NOW } };

  it("an agent cannot refresh, and nothing is read", async () => {
    const w = world(open);
    await expect(w.svc.refreshForApproval(AGENT, FILE_ID)).rejects.toMatchObject({ status: 403 });
    expect(w.supplierQuote).not.toHaveBeenCalled();
  });

  it("a manager gets a normal price check, compared with the baseline", async () => {
    const changes = [{ field: "total" as const, from: "a", to: "b" }];
    const save = vi.fn<DeskQuoteStore["save"]>(async () => changes);
    const r = await world({ ...open, store: { save } }).svc.refreshForApproval(MANAGER, FILE_ID);
    expect(r).toMatchObject({ check: { totalMinor: 40_000 }, changes });
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ compare: true, link: null }));
  });

  it("without an open request no read is spent", async () => {
    for (const c of [{ ...open, requestOpen: false }, { requestOpen: true }]) {
      const w = world(c);
      expect(await refusal(w.svc.refreshForApproval(MANAGER, FILE_ID))).toBe("approval_ended");
      expect(w.supplierQuote).not.toHaveBeenCalled();
    }
  });

  it("sold out is refused; only the refusal is written", async () => {
    const w = world({ ...open, supplier: { ok: false, reason: "sold_out" } });
    expect(await refusal(w.svc.refreshForApproval(MANAGER, FILE_ID))).toBe("no_seats");
    expect(w.saves).toEqual([expect.objectContaining({ compare: false, outcome: expect.objectContaining({ code: "no_seats" }) })]);
  });
});

describe("deskQuoteService.priceForLink", () => {
  it("prices only the link's currency, in the issuer's name", async () => {
    const w = world({ limits: { linkCurrencies: ["AED", "INR"] } });
    expect((await w.svc.priceForLink(AGENT, FILE_ID, "INR")).currency).toBe("INR");
    expect(w.saves).toHaveLength(1);
    expect(w.saves[0]).toMatchObject({ actor: { id: AGENT.id }, link: "INR" });
    expect(w.saves[0].outcome.ok && w.saves[0].outcome.priced).toHaveLength(1);
  });

  it("the link's AED value stays as it was issued while the total is the same", async () => {
    const inr: WorldOptions = { limits: { linkCurrencies: ["INR"] }, rate: null };
    const same = world({ ...inr, link: { totalMinor: 1_000_000n, totalAedMinor: 41_234n } });
    expect((await same.svc.priceForLink(AGENT, FILE_ID, "INR")).totalAedMinor).toBe(41_234);
    const moved = world({ ...inr, link: { totalMinor: 999_900n, totalAedMinor: 41_234n } });
    expect(await refusal(moved.svc.priceForLink(AGENT, FILE_ID, "INR"))).toBe("fx_missing");
  });

  it("refuses a currency that is off and an issuer who may no longer sell", async () => {
    expect(await refusal(world().svc.priceForLink(AGENT, FILE_ID, "INR"))).toBe("currency_off");
    await expect(world().svc.priceForLink(actor("desk.use"), FILE_ID, "AED")).rejects.toMatchObject({ status: 403 });
  });
});
