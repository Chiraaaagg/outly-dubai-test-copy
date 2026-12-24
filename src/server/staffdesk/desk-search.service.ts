import "server-only";
import type { Activity, Variant } from "@/lib/types";
import { hasOwnAges, variantPaxAges, type PaxAgeType } from "@/lib/pax-ages";
import { addDays, dubaiToday } from "@/lib/utils";
import { prisma } from "../lib/db";
import { env } from "../lib/env";
import { requirePermission } from "../lib/actor";
import type { UnitDefinition } from "../quotes/contracts";
import { pickupHotelsService } from "../services/pickup-hotels.service";
import {
  activeVariants,
  mappingForVariant,
  pickupAgrees,
  policyTextAgrees,
  tieredTextAgrees,
  policyWithinSupplier,
  readinessService,
  slotTimesAgree,
  unitPriceShown,
  unitRestricted,
  type MappingReadiness,
  type ReadinessAssessment,
  type ReadinessServiceImpl,
} from "../services/readiness.service";
import { startTimesService } from "../services/start-times.service";
import { deskRefusal } from "./desk-refusal";
import type { DeskActor, DeskOffer, DeskOfferDetail, DeskSearchService } from "./contracts";

/**
 * Finding an activity on the Desk (plan 2.9). Local tables only: nothing here calls the
 * supplier per keystroke. The two supplier reads (start times, pickup hotels) go through
 * the website's own services, with their caches and their share of the read budget.
 *
 * `deskOfferVerdict` is the one answer to "can the Desk book this option". The search, the
 * offer detail and the price check all ask it, so a result never says yes where the price
 * check says no. The facts come from readiness, whose `capabilityReady` is the same
 * capability gate the website and the engine use.
 */

/** Products read per search: each one is a full readiness assessment, so the list stays short. */
export const DESK_SEARCH_PRODUCTS = 8;
export const DESK_SEARCH_OFFERS = 20;
const HOTELS_SHOWN = 20;
/** How far ahead a date can be chosen. The supplier's own answer still decides. */
const DATE_WINDOW_DAYS = 365;

export type ApprovedMapping = MappingReadiness & { approvedOfferHash: string };

export type DeskOfferVerdict =
  | { ok: true; activity: Activity; variant: Variant; units: UnitDefinition[]; mapping: ApprovedMapping }
  | { ok: false; reason: string; variant: Variant | null; mapping: MappingReadiness | null };

type Assessed = Pick<ReadinessAssessment, "activity" | "mappings" | "reasons" | "partialSteps">;

/**
 * Whether the Desk may book one option of a product, and if not, why, in words for staff.
 *
 * The website's readiness rules for this option, less the ones that are about the website
 * only: its instant-booking switch, the listing's own confirmation setting, another option's
 * problem, and the floor on stored nets (the price check tests the floor on the fresh net).
 */
export function deskOfferVerdict(assessed: Assessed, variantId: string): DeskOfferVerdict {
  const { activity } = assessed;
  const variant = activity?.variants.find((v) => v.id === variantId) ?? null;
  const active = activity ? activeVariants(activity) : [];
  const mapping = variant ? mappingForVariant(assessed.mappings, variant.id, active.length) : null;
  const no = (reason: string): DeskOfferVerdict => ({ ok: false, reason, variant, mapping });

  if (!activity || assessed.reasons.includes("not_published")) return no("Not published on the website.");
  if (!variant) return no("This option is no longer on the website.");
  if (variant.soldOut) return no("Marked sold out on the website.");
  const units = variant.units ?? [];
  if (units.length === 0) return no("No guest prices are set for this option.");

  if (!mapping || mapping.state === "unapproved" || !mapping.approvedOfferHash) return no("Not linked to a supplier offer yet.");
  if (mapping.state === "inactive") return no("The supplier link is switched off.");
  if (mapping.state === "changed_upstream") return no("The supplier changed this offer. It needs a review first.");
  if (mapping.state === "missing_upstream") return no("The supplier no longer lists this offer.");
  if (!mapping.capabilityReady) return no("This type of offer is not switched on yet.");
  if (!mapping.catalogueFresh) return no("The supplier data is more than 48 hours old.");
  if (!mapping.slotRulesKnown || slotTimesAgree(activity.timeSlots, mapping) !== "ok") return no("The start times do not match the supplier's.");

  if (activity.addOns.length > 0) return no("Has extras the Desk cannot book.");
  if (!pickupAgrees(activity.pickupIncluded, mapping.pickupOffered ?? null)) return no("The pickup details do not match the supplier's.");
  const hours = activity.freeCancellationHours;
  const termsAgree = policyTextAgrees(activity.cancellationPolicy, hours) || tieredTextAgrees(activity.cancellationPolicy, hours, mapping, assessed.partialSteps);
  if (!policyWithinSupplier(hours, mapping) || !termsAgree || (mapping.openDatedSellable === true && hours !== 0)) {
    return no("The cancellation terms need a review first.");
  }
  if (!units.every((u) => unitPriceShown(activity, variant, u))) return no("The website price needs a review first.");
  const bands = variantPaxAges(variant);
  if (!bands || units.some((u) => unitRestricted(u, bands))) return no("Has guest rules the Desk cannot check.");
  // Every supplier unit with a cost must be one we sell, or the price check would miss part of the cost.
  const sold = new Set(units.map((u) => u.supplierUnit));
  const costed = Object.entries(mapping.netAedMinorByUnit ?? {}).filter(([, net]) => net !== null && net > 0n);
  if (units.some((u) => !mapping.supplierUnits.includes(u.supplierUnit)) || costed.some(([unit]) => !sold.has(unit))) {
    return no("The guest types do not match the supplier's.");
  }
  return { ok: true, activity, variant, units, mapping: { ...mapping, approvedOfferHash: mapping.approvedOfferHash } };
}

/** Children and infants need their ages typed only where the option's age limits differ from the usual ones. */
export function unitNeedsAges(variant: Pick<Variant, "units">, unitId: string): boolean {
  const bands = variantPaxAges(variant);
  return bands !== null && hasOwnAges(bands) && (unitId === "child" || unitId === "infant");
}

/** The lowest and highest age that may be booked as this unit. */
export function unitAgeBand(variant: Pick<Variant, "units">, unitId: string): { min: number; max: number } | null {
  const bands = variantPaxAges(variant);
  if (!bands || !Object.hasOwn(bands, unitId)) return null;
  const band = bands[unitId as PaxAgeType];
  return { min: band.min ?? 0, max: band.max ?? 120 };
}

/** The website price of one adult, else of the cheapest guest type that takes a seat. */
function fromMinorOf(units: readonly UnitDefinition[]): number | null {
  const adult = units.find((u) => u.unitId === "adult");
  const prices = adult ? [adult.price.aed] : units.filter((u) => u.seatConsuming).map((u) => u.price.aed);
  const priced = prices.filter((p) => p > 0);
  return priced.length ? Math.min(...priced) * 100 : null;
}

export interface DeskSearchDeps {
  enabled(): boolean;
  /** Published products whose title, address or area contains every word, best title match first. */
  findProducts(words: string[], limit: number): Promise<{ id: string }[]>;
  readiness: Pick<ReadinessServiceImpl, "assess">;
  /** Supplier code of each mapping. */
  supplierCodes(mappingIds: string[]): Promise<Map<string, string>>;
  startTimes: Pick<typeof startTimesService, "startTimes">;
  pickupHotels: Pick<typeof pickupHotelsService, "list">;
  now(): Date;
}

export function createDeskSearchService(deps: DeskSearchDeps): DeskSearchService {
  /** Search and detail show no client and no cost: `desk.use` is enough. */
  function open(actor: DeskActor): void {
    requirePermission(actor, "desk.use");
    if (!deps.enabled()) throw deskRefusal("desk_off");
  }

  function offerOf(productId: string, activity: Activity, variant: Variant, verdict: DeskOfferVerdict, codes: Map<string, string>): DeskOffer {
    const mapping = verdict.mapping;
    return {
      productId,
      variantId: variant.id,
      mappingId: mapping?.mappingId ?? "",
      supplierCode: (mapping && codes.get(mapping.mappingId)) ?? "",
      title: activity.title,
      option: variant.name,
      kind: mapping?.openDatedSellable === true ? "ticket" : "live",
      bookable: verdict.ok,
      reason: verdict.ok ? null : verdict.reason,
      fromMinor: fromMinorOf(variant.units ?? []),
    };
  }

  async function bookable(ref: { productId: string; variantId: string }) {
    const verdict = deskOfferVerdict(await deps.readiness.assess(ref.productId), ref.variantId);
    if (!verdict.ok) throw deskRefusal("not_bookable", { reason: verdict.reason });
    return verdict;
  }

  return {
    async offers(actor, query) {
      open(actor);
      const words = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 6);
      if (words.join("").length < 2) return [];
      const products = await deps.findProducts(words, DESK_SEARCH_PRODUCTS);
      const assessed = await Promise.all(products.map(async (p) => ({ id: p.id, assessed: await deps.readiness.assess(p.id) })));

      const found = assessed.flatMap(({ id, assessed: a }) =>
        a.activity && !a.reasons.includes("not_published") ? a.activity.variants.map((variant) => ({ id, activity: a.activity!, variant, verdict: deskOfferVerdict(a, variant.id) })) : [],
      );
      const codes = await deps.supplierCodes([...new Set(found.flatMap((f) => (f.verdict.mapping ? [f.verdict.mapping.mappingId] : [])))]);
      // What can be sold comes first; the rest stays visible with its reason. The sort keeps the search order otherwise.
      return found
        .map((f) => offerOf(f.id, f.activity, f.variant, f.verdict, codes))
        .sort((a, b) => Number(b.bookable) - Number(a.bookable))
        .slice(0, DESK_SEARCH_OFFERS);
    },

    async offer(actor, ref): Promise<DeskOfferDetail> {
      open(actor);
      const assessed = await deps.readiness.assess(ref.productId);
      const verdict = deskOfferVerdict(assessed, ref.variantId);
      const { activity } = assessed;
      const { variant } = verdict;
      // Nothing about an unpublished product is shown, not even its title.
      if (!activity || !variant || assessed.reasons.includes("not_published")) throw deskRefusal("not_bookable", { reason: verdict.ok ? null : verdict.reason });
      const codes = await deps.supplierCodes(verdict.mapping ? [verdict.mapping.mappingId] : []);
      const firstDate = dubaiToday(deps.now());
      return {
        ...offerOf(ref.productId, activity, variant, verdict, codes),
        units: (variant.units ?? []).map((u) => ({ unitId: u.unitId, label: u.label, min: u.minQty, max: u.maxQty, agesNeeded: unitNeedsAges(variant, u.unitId) })),
        openDated: verdict.mapping?.openDatedSellable === true,
        pickupRequired: activity.pickupIncluded || verdict.mapping?.pickupOffered === true,
        firstDate,
        lastDate: addDays(firstDate, DATE_WINDOW_DAYS),
      };
    },

    /** An empty list means there is no time to choose. No time left on a date that has times is `no_seats`. */
    async startTimes(actor, ref) {
      open(actor);
      const { activity, mapping } = await bookable(ref);
      if (mapping.openDatedSellable === true) return [];
      if (ref.serviceDate < dubaiToday(deps.now())) throw deskRefusal("no_seats");
      const r = await deps.startTimes.startTimes(ref);
      if (r.source === "supplier") {
        const open = r.times.filter((t) => t.status !== "unavailable");
        if (!open.some((t) => t.status !== "sold_out")) throw deskRefusal("no_seats");
        // The supplier's marks carry no seat count; the price check reads the real one.
        return open.map((t) => ({ slotRef: t.time, label: t.time, seatsLeft: t.status === "sold_out" ? 0 : null }));
      }
      if (r.source === "date_only") {
        if (r.status === "sold_out" || r.status === "unavailable") throw deskRefusal("no_seats");
        return r.startsAt ? [{ slotRef: r.startsAt, label: r.startsAt, seatsLeft: null }] : [];
      }
      // A date-only offer has no stored times, so an answer without them is not "no time to choose" when the read failed.
      if (activity.timeSlots.length === 0 && r.reason !== "not_listed") throw deskRefusal(r.reason === "busy" ? "read_budget" : "supplier_unavailable");
      return activity.timeSlots.map((time) => ({ slotRef: time, label: time, seatsLeft: null }));
    },

    async pickupHotels(actor, ref, query) {
      open(actor);
      await bookable(ref);
      const r = await deps.pickupHotels.list(ref.productId, ref.variantId);
      if (!r.ok) {
        if (r.reason === "not_offered") return [];
        throw deskRefusal("supplier_unavailable");
      }
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      return r.hotels
        .filter((h) => {
          const text = `${h.name} ${h.area ?? ""}`.toLowerCase();
          return words.every((w) => text.includes(w));
        })
        .slice(0, HOTELS_SHOWN)
        .map((h) => ({ hotelRef: h.id, name: h.name }));
    },
  };
}

export const deskSearchService: DeskSearchService = createDeskSearchService({
  enabled: () => env().STAFF_DESK_ENABLED,
  async findProducts(words, limit) {
    const rows = await prisma.product.findMany({
      where: {
        deletedAt: null,
        status: "published",
        AND: words.map((w) => ({
          OR: [{ title: { contains: w, mode: "insensitive" as const } }, { slug: { contains: w } }, { location: { contains: w, mode: "insensitive" as const } }],
        })),
      },
      select: { id: true, title: true },
      orderBy: { title: "asc" },
      // Room to put title matches first before the list is cut.
      take: limit * 4,
    });
    const inTitle = (title: string) => words.filter((w) => title.toLowerCase().includes(w)).length;
    return rows.sort((a, b) => inTitle(b.title) - inTitle(a.title)).slice(0, limit);
  },
  readiness: readinessService,
  async supplierCodes(mappingIds) {
    if (mappingIds.length === 0) return new Map();
    const rows = await prisma.productSupplierMapping.findMany({ where: { id: { in: mappingIds } }, select: { id: true, supplier: { select: { code: true } } } });
    return new Map(rows.map((r) => [r.id, r.supplier.code]));
  },
  startTimes: startTimesService,
  pickupHotels: pickupHotelsService,
  now: () => new Date(),
});
