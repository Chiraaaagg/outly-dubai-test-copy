import { describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/types";
import type { Permission } from "../../lib/permissions";
import { tieredPolicyText } from "../../quotes/supplier-line-rules";
import type { ReadinessReason } from "../../quotes/contracts";
import { assessReadiness, READINESS_RULES_VERSION, type MappingReadiness, type ReadinessProduct } from "../../services/readiness.service";
import { ADULT, CHILD, fakeMargin, instantDoc, mapping, MAPPING_ID, product, PRODUCT_ID } from "../../services/__tests__/_b2-fakes";
import { deskRefusalCode } from "../desk-refusal";
import { createDeskSearchService, deskOfferVerdict, unitAgeBand, unitNeedsAges, type DeskSearchDeps } from "../desk-search.service";
import type { DeskActor } from "../contracts";

/** Finding an activity on the Desk (plan 2.9). The real readiness rules, no supplier, synthetic prices. */

const NOW = new Date("2026-11-01T08:00:00Z");
const actor = (...permissions: Permission[]): DeskActor => ({ type: "agent", id: "0190a000-0000-7000-8000-0000000000b1", email: "agent@example.test", displayName: "Agent", roles: [], permissions: new Set(permissions), sessionId: "0190a000-0000-7000-8000-0000000000b2" });
const AGENT = actor("desk.use");
const REF = { productId: PRODUCT_ID, variantId: "shared" };

function world(opts: { doc?: Partial<Activity>; mapping?: Partial<MappingReadiness>; mappings?: MappingReadiness[]; product?: Partial<ReadinessProduct>; releaseEnabled?: boolean; partialSteps?: boolean | null; deps?: Partial<DeskSearchDeps> } = {}) {
  const assess = vi.fn(async (productId: string) => {
    const a = await assessReadiness({
      product: product(opts.product, instantDoc(opts.doc)),
      mappings: opts.mappings ?? [mapping(opts.mapping)],
      releaseEnabled: opts.releaseEnabled ?? true,
      margin: fakeMargin(),
      partialSteps: opts.partialSteps,
    });
    return { ...a, result: { productId, requested: a.requested, effective: a.effective, reasons: a.reasons, readinessVersion: READINESS_RULES_VERSION, evaluatedAt: NOW.toISOString() } };
  });
  const startTimes = vi.fn<DeskSearchDeps["startTimes"]["startTimes"]>(async () => ({ source: "stored", reason: "not_listed" }));
  const list = vi.fn<DeskSearchDeps["pickupHotels"]["list"]>(async () => ({ ok: false, reason: "not_offered" }));
  const deps: DeskSearchDeps = {
    enabled: () => true,
    findProducts: vi.fn(async () => [{ id: PRODUCT_ID }]),
    readiness: { assess },
    supplierCodes: async (ids) => new Map(ids.map((id) => [id, "synthetic"])),
    startTimes: { startTimes },
    pickupHotels: { list },
    now: () => NOW,
    ...opts.deps,
  };
  return { svc: createDeskSearchService(deps), deps, assess, startTimes, list };
}

const refusal = async (p: Promise<unknown>) => deskRefusalCode(await p.then(() => null, (e: unknown) => e));

describe("deskOfferVerdict", () => {
  const verdict = async (opts: Parameters<typeof world>[0]) => deskOfferVerdict(await world(opts).assess(PRODUCT_ID), "shared");

  it("an approved, switched-on, fresh offer of a published product can be booked", async () => {
    expect(await verdict({})).toMatchObject({ ok: true, mapping: { mappingId: MAPPING_ID } });
  });

  it("the website's own switch and setting do not stop the Desk", async () => {
    expect((await verdict({ releaseEnabled: false })).ok).toBe(true);
    expect((await verdict({ product: { fulfilmentMode: "inquiry" } })).ok).toBe(true);
  });

  it("everything else that keeps an offer off instant sale is refused with a plain reason", async () => {
    const cases: Parameters<typeof world>[0][] = [
      { product: { status: "draft" } },
      { mappings: [] },
      { mapping: { state: "inactive" } },
      { mapping: { state: "changed_upstream" } },
      { mapping: { state: "missing_upstream" } },
      { mapping: { approvedOfferHash: null } },
      { mapping: { capabilityReady: false } },
      { mapping: { catalogueFresh: false } },
      { mapping: { slotRulesKnown: false } },
      { mapping: { slotStartMinutes: [600] } },
      { mapping: { pickupOffered: true } },
      { mapping: { supplierUnits: ["adult"] } },
      { mapping: { netAedMinorByUnit: { adult: 10_000n, child: 8_000n, trip: 5_000n } } },
      { doc: { freeCancellationHours: 24 } },
      { doc: { variants: [{ ...instantDoc().variants[0], soldOut: true }] } },
      { doc: { variants: [{ ...instantDoc().variants[0], units: [{ ...ADULT, residency: "uae_resident" }] }] } },
      { doc: { variants: [{ ...instantDoc().variants[0], units: [{ ...ADULT, price: { inr: 1, aed: 1 } }, CHILD] }] } },
    ];
    for (const c of cases) {
      const v = await verdict(c);
      expect(v.ok, JSON.stringify(c, (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x))).toBe(false);
      // Words for staff: a sentence, never a code.
      if (!v.ok) expect(v.reason).toMatch(/^[A-Z][^_]+\.$/);
    }
  });

  it("a page text with partial steps can be booked only while the switch is on (doc 32)", async () => {
    const rules = [{ moreThanHours: 72, refundPercent: 100 }, { moreThanHours: 48, refundPercent: 75 }];
    const page = { doc: { freeCancellationHours: 72, cancellationPolicy: tieredPolicyText(72, rules, false)! }, mapping: { issuesTicketsAtConfirm: "no" as const, supplierFreeCancellationHours: 72, supplierRefundRules: rules, pickupOffered: false } };
    expect((await verdict({ ...page, partialSteps: true })).ok).toBe(true);
    for (const partialSteps of [false, null, undefined]) {
      expect(await verdict({ ...page, partialSteps })).toMatchObject({ ok: false, reason: "The cancellation terms need a review first." });
    }
  });

  it("an unpublished product is refused by its reason even when its content parses", () => {
    const reasons: ReadinessReason[] = ["not_published"];
    expect(deskOfferVerdict({ activity: instantDoc(), mappings: [mapping()], reasons, partialSteps: false }, "shared").ok).toBe(false);
  });
});

describe("child ages", () => {
  it("are asked only where the option's limits differ from the usual ones", () => {
    expect(unitNeedsAges({ units: [ADULT, CHILD] }, "child")).toBe(false);
    const own = { units: [{ ...ADULT, ageMin: 9 }, { ...CHILD, ageMax: 8 }] };
    expect(unitNeedsAges(own, "child")).toBe(true);
    expect(unitNeedsAges(own, "adult")).toBe(false);
    expect(unitAgeBand(own, "child")).toEqual({ min: 3, max: 8 });
  });
});

describe("deskSearchService", () => {
  it("needs desk.use and the switch, and searches nothing for one letter", async () => {
    await expect(world().svc.offers(actor(), "dhow")).rejects.toMatchObject({ status: 403 });
    expect(await refusal(world({ deps: { enabled: () => false } }).svc.offers(AGENT, "dhow"))).toBe("desk_off");
    const w = world();
    expect(await w.svc.offers(AGENT, " d ")).toEqual([]);
    expect(w.deps.findProducts).not.toHaveBeenCalled();
  });

  it("lists offers from local data with no supplier call and no cost", async () => {
    const w = world();
    const found = await w.svc.offers(AGENT, "Dhow  cruise dhow");
    expect(w.deps.findProducts).toHaveBeenCalledWith(["dhow", "cruise"], expect.any(Number));
    expect(found).toEqual([
      { productId: PRODUCT_ID, variantId: "shared", mappingId: MAPPING_ID, supplierCode: "synthetic", title: instantDoc().title, option: "Shared", kind: "live", bookable: true, reason: null, fromMinor: 20_000 },
    ]);
    expect(w.startTimes).not.toHaveBeenCalled();
    expect(w.list).not.toHaveBeenCalled();
  });

  it("keeps an offer it cannot book in the list, with the reason, after the ones it can", async () => {
    const shared = instantDoc().variants[0];
    const w = world({ doc: { variants: [{ ...shared, id: "private", name: "Private" }, shared] } });
    const found = await w.svc.offers(AGENT, "dhow");
    expect(found.map((o) => [o.variantId, o.bookable])).toEqual([["shared", true], ["private", false]]);
    expect(found[1].reason).toBe("Not linked to a supplier offer yet.");
  });

  it("the detail says what the next step needs", async () => {
    expect(await world().svc.offer(AGENT, REF)).toMatchObject({
      units: [{ unitId: "adult", label: ADULT.label, min: 0, max: 10, agesNeeded: false }, { unitId: "child", agesNeeded: false }],
      openDated: false,
      pickupRequired: false,
      firstDate: "2026-11-01",
      lastDate: "2027-11-01",
    });
    const ticket = world({ doc: { timeSlots: [] }, mapping: { openDatedSellable: true, slotStartMinutes: [] } });
    expect(await ticket.svc.offer(AGENT, REF)).toMatchObject({ kind: "ticket", openDated: true, bookable: true });
    expect(await refusal(world({ product: { status: "draft" } }).svc.offer(AGENT, REF))).toBe("not_bookable");
  });

  it("start times: the supplier's when it lists them, else the website's own", async () => {
    const w = world();
    const at = { ...REF, serviceDate: "2026-11-05" };
    expect(await w.svc.startTimes(AGENT, at)).toEqual([{ slotRef: "09:00", label: "09:00", seatsLeft: null }]);

    const base = { checkedAt: NOW.toISOString(), stale: false };
    w.startTimes.mockResolvedValueOnce({ source: "supplier", ...base, times: [{ time: "09:00", status: "sold_out" }, { time: "10:00", status: "limited" }, { time: "11:00", status: "unavailable" }] });
    expect(await w.svc.startTimes(AGENT, at)).toEqual([{ slotRef: "09:00", label: "09:00", seatsLeft: 0 }, { slotRef: "10:00", label: "10:00", seatsLeft: null }]);
    w.startTimes.mockResolvedValueOnce({ source: "supplier", ...base, times: [{ time: "09:00", status: "sold_out" }] });
    expect(await refusal(w.svc.startTimes(AGENT, at))).toBe("no_seats");
    w.startTimes.mockResolvedValueOnce({ source: "date_only", ...base, startsAt: null, status: "available" });
    expect(await w.svc.startTimes(AGENT, at)).toEqual([]);
    expect(await refusal(w.svc.startTimes(AGENT, { ...REF, serviceDate: "2026-10-31" }))).toBe("no_seats");
  });

  it("a date-only offer whose read failed is an error, never an empty list", async () => {
    const w = world({ doc: { timeSlots: [] }, mapping: { dateOnlySellable: true, slotStartMinutes: [] } });
    w.startTimes.mockResolvedValueOnce({ source: "stored", reason: "busy" });
    expect(await refusal(w.svc.startTimes(AGENT, { ...REF, serviceDate: "2026-11-05" }))).toBe("read_budget");
  });

  it("an open-dated ticket has no times and spends no read", async () => {
    const w = world({ doc: { timeSlots: [] }, mapping: { openDatedSellable: true, slotStartMinutes: [] } });
    expect(await w.svc.startTimes(AGENT, { ...REF, serviceDate: "2026-11-05" })).toEqual([]);
    expect(w.startTimes).not.toHaveBeenCalled();
  });

  it("hotels are matched on name and area", async () => {
    const w = world({ doc: { pickupIncluded: true }, mapping: { pickupOffered: true } });
    w.list.mockResolvedValue({ ok: true, asOf: NOW.toISOString(), hotels: [{ id: "42", name: "Example Marina Hotel", area: "Dubai Marina" }, { id: "43", name: "Example Creek Hotel", area: null }] });
    expect(await w.svc.pickupHotels(AGENT, REF, "marina example")).toEqual([{ hotelRef: "42", name: "Example Marina Hotel" }]);
    expect(await w.svc.pickupHotels(AGENT, REF, "")).toHaveLength(2);
    w.list.mockResolvedValue({ ok: false, reason: "unavailable" });
    expect(await refusal(w.svc.pickupHotels(AGENT, REF, "creek"))).toBe("supplier_unavailable");
  });
});
