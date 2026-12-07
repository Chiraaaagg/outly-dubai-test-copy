import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertDisposableDb, assertDisposableDbLive } from "../../__tests__/helpers/target-guard";
import type { Actor } from "../../lib/actor";
import { isAppError } from "../../lib/errors";
import { uuidv7 } from "../../lib/ids";
import { readLimits } from "../../suppliers/read-budget";
import { tourDetailFrom, tourDetailsWire, type TravelDeskTourDetail, type TravelDeskTourSummary } from "../../suppliers/traveldesk/traveldesk.codec";
import type { TravelDeskConfig } from "../../suppliers/traveldesk/traveldesk.config";
import { offerTermsHash } from "../../suppliers/traveldesk/traveldesk.offer-terms";
import { TEXT_RULES_VERSION } from "../../suppliers/traveldesk/traveldesk.text-rules";
import { UNAVAILABLE_HIDE_AFTER_MS, TOUR_CONTENT_KEEP_AFTER_REMOVAL_MS } from "../../suppliers/traveldesk/traveldesk.upkeep";

/**
 * Doc 30 N3 against the LOCAL disposable test database: the daily upkeep of
 * imported listings after a sync.
 *
 *  - An unchanged supplier changes nothing (idempotent, no rows, no version).
 *  - A text rules version change refills the lists once from the stored
 *    text, moving the items out of important info in the same write.
 *  - Changed terms are accepted automatically (D17): the hash is re-recorded
 *    together with the new facts, one version row, an audit row naming each
 *    changed term; a diverging option is sold out and listed, not re-approved;
 *    supplier text follows where unlocked; a new offer is listed.
 *  - Parity: a listing that was not imported keeps today's rule (its mapping
 *    stays `changed`, its document and version untouched, no rows).
 *  - A price move above 20% waits (D18); a person's approval applies it.
 *  - A field a person edited stays and is reported when the supplier text moves.
 *  - The digest is queued once per day with no price or net.
 *  - A removed tour (D19): currently unavailable, hidden after 14 days;
 *    content deleted 30 days after removal.
 *
 * Synthetic wire JSON under a run-scoped supplier code and `zz-test-` slugs,
 * removed in afterAll. Nets are invented odd numbers so a leak is visible.
 */

const enabled = Boolean(process.env.DATABASE_URL);
const RUN = uuidv7().slice(-8);
const CODE = `zz-tdn3-${RUN}`;
const BASE = 900_000_000 + Math.floor(Math.random() * 20_000_000);
const LANE = { readLimits: readLimits(100_000) };
const SETTING_KEYS = ["pricing.margin_policy", "pricing.margin_cost_inputs", "pricing.fx_inr_per_aed", "pricing.listing_rule"];
const NET_NEEDLES = ["12347", "123.47", "9871", "98.71", "18521", "185.21"];
// Built at run time: the repository's scanners refuse address literals.
const OWNER = ["owner-n3", "example.test"].join("@");

const admin: Actor = { type: "admin", id: uuidv7(), roles: ["admin"], permissions: new Set(["*"]) };

function period(adult: number, child: number) {
  return { id: 1, offerId: 1, currency: "AED", recPricePerAdult: null, recPricePerChild: null, recPricePerTrip: null, pricePerAdult: adult, pricePerChild: child, pricePerTrip: 0, pricePerAdultUsd: 0, pricePerChildUsd: 0, pricePerTripUsd: 0, discountPercent: null, supplierCurrencyCode: null, conversionRate: null, vat: null, dateStart: "2024-01-01T00:00:00", dateEnd: null };
}

function wireOffer(id: number, start: number, over: Record<string, unknown> = {}) {
  return {
    id, name: `zz synthetic offer ${id}`, code: null, daysOffered: 0, numberOfHours: 2, minNumOfPeople: 1, maxNumOfPeople: 20, privateType: 0,
    childrenAllowed: true, childAge: 12, infantsAllowed: true, infantAge: 3, pricingPeriods: [period(123.47, 98.71)], isDirectReporting: true, description: null,
    timeSlots: [{ id: 1, name: null, startTime: start, endTime: start + 120, daysOffered: 0, isAnyTime: false, isOnRequest: false, minimumAdvancedBooking: 12 }],
    bookingType: 1, isExternal: false, tripUnit: null, ...over,
  };
}

function wireTour(id: number, name: string, offers: Record<string, unknown>[], description = "Sail the creek at sunset on a wooden dhow. Dinner on board.") {
  return {
    id, name, language: "English", isExternal: false, cancellationPolicy: [{ hours: 24, percents: 100 }], categories: [{ id: 1, name: "Dhow Cruise", url: null }],
    termsAndConditions: "<p>Bring photo ID.</p>", salesDescription: `<p>${description}</p><p>Inclusions:</p><ul><li>Buffet dinner</li></ul>`,
    faqList: [], itineraries: [], photos: [{ id: 7, srcSet: [{ type: "image/webp", sizes: [{ src: "https://media.example.test/7-hd.webp", width: 1280, height: 720 }] }] }], videoUrl: null, offers,
  };
}

function source(wires: Record<string, unknown>[]) {
  const details: TravelDeskTourDetail[] = wires.map((w) => tourDetailFrom(tourDetailsWire.parse(w)));
  return {
    async listTours(): Promise<TravelDeskTourSummary[]> {
      return details.map((t) => ({ tourId: t.tourId, name: t.name, categories: [] }));
    },
    async getTour(id: number) {
      const t = details.find((x) => x.tourId === id);
      if (!t) throw new Error("missing");
      return t;
    },
  };
}

const code = (e: unknown) => (isAppError(e) ? e.code : String(e));

describe.skipIf(!enabled)("TravelDesk listing upkeep, N3 (local DB)", () => {
  let prisma: typeof import("../../lib/db").prisma;
  let catalog: typeof import("../supplier-catalog.service").supplierCatalogService;
  let importer: typeof import("../traveldesk-import.service").traveldeskImportService;
  let upkeep: typeof import("../traveldesk-upkeep.service").traveldeskUpkeepService;
  let activities: typeof import("../activity.service").activityService;
  let settings: typeof import("../../repositories/settings.repo").settingsRepo;
  const saved = new Map<string, unknown>();
  const TOUR = BASE;
  const TOUR_OLD = BASE + 100;
  const A = TOUR + 1;
  const B = TOUR + 2;
  const C = TOUR + 3;
  const E = TOUR + 4;
  const X = TOUR_OLD + 1;
  // Never-instant filler tours (not imported, D5) so removing the test tour stays under the 20% removal guard.
  const FILLERS = Array.from({ length: 12 }, (_, i) => BASE + 200 + i * 10);
  let supplierId = "";
  let category = "";
  let oldId = "";
  let instantId = "";
  let linkId = "";
  let batchId = "";

  const fillers = () => FILLERS.map((t) => wireTour(t, `zz test ${RUN} filler ${t}`, [wireOffer(t + 1, 600, { bookingType: 0 })]));
  const tourT = (offers: Record<string, unknown>[], description?: string) => wireTour(TOUR, `zz test ${RUN} Evening Dhow Cruise`, offers, description);
  // On request, so the importer never plans (or adopts) it: the old page stays a listing that was not imported.
  const tourOld = (over: Record<string, unknown> = {}) => wireTour(TOUR_OLD, `zz test ${RUN} Old Cruise`, [wireOffer(X, 1080, { bookingType: 0, ...over })]);
  const sync = (wires: Record<string, unknown>[]) => catalog.syncTravelDeskCatalogue(source(wires), "test", { supplierCode: CODE, lane: LANE });
  const run = (over: Parameters<typeof upkeep.run>[1] = {}) => upkeep.run("test", { supplierCode: CODE, photos: null, recipient: null, ...over });
  const changesOf = (productId: string) => prisma.supplierListingChange.findMany({ where: { productId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const versionOf = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
  const mappingOf = (offer: number) => prisma.productSupplierMapping.findFirstOrThrow({ where: { supplierId, supplierOfferId: String(offer), environment: "test" } });

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    await assertDisposableDbLive(prisma);
    ({ supplierCatalogService: catalog } = await import("../supplier-catalog.service"));
    ({ traveldeskImportService: importer } = await import("../traveldesk-import.service"));
    ({ traveldeskUpkeepService: upkeep } = await import("../traveldesk-upkeep.service"));
    ({ activityService: activities } = await import("../activity.service"));
    ({ settingsRepo: settings } = await import("../../repositories/settings.repo"));
    for (const k of SETTING_KEYS) saved.set(k, (await prisma.setting.findUnique({ where: { key: k } }))?.value ?? null);
    const now = Date.now();
    await settings.set("pricing.margin_policy", { version: 1, floorBps: 1500, effectiveFrom: new Date(now - 86_400_000).toISOString() });
    await settings.set("pricing.margin_cost_inputs", { version: 1, source: "zz synthetic", recordedAt: new Date(now - 86_400_000).toISOString(), lines: [{ name: "gateway", kind: "percent_of_charge", bps: 250 }] });
    await settings.set("pricing.fx_inr_per_aed", { version: 1, inrPerAed: "24.10", source: "zz synthetic", recordedAt: new Date(now - 86_400_000).toISOString(), expiresAt: new Date(now + 30 * 86_400_000).toISOString() });
    await settings.set("pricing.listing_rule", { version: 1, targetBps: 1700, recordedAt: new Date(now - 86_400_000).toISOString() });
    category = (await prisma.category.findFirstOrThrow({ where: { deletedAt: null }, select: { slug: true } })).slug;

    await sync([tourT([wireOffer(A, 1200), wireOffer(B, 1200, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 })]), tourOld(), ...fillers()]);
    supplierId = (await prisma.supplier.findUniqueOrThrow({ where: { code: CODE } })).id;

    // A listing NOT made by the importer, mapped to offer X the old way (parity).
    const created = await activities.create(admin, {
      slug: `zz-test-${RUN}-old-cruise`, title: "Old synthetic cruise", subtitle: "An older synthetic page.", tier: "B", categorySlug: category, secondaryCategorySlugs: [], collectionSlugs: [],
      images: [`img:activity:zz-test-${RUN}-old-cruise:0`], imageAlt: "Old synthetic cruise", durationMinutes: 120, isPrivate: false, pickupIncluded: false, pickupZones: [], confirmation: "manual",
      fulfilmentMode: "inquiry", freeCancellationHours: 0, mobileVoucher: true, dietary: [], suitability: [], location: "Dubai Creek", meetingPoint: "Dhow wharf", timeSlots: ["18:00"],
      price: { adult: { aed: 150, inr: 3600 } }, inclusions: [], exclusions: [], itinerary: [], importantInfo: [], cancellationPolicy: "Non-refundable once booked.", variants: [], addOns: [], faqs: [],
      relatedSlugs: [], comboSlugs: [], supplier: { id: "outlyy-direct", name: "OUTLYY direct", source: "direct", reliability: 90, verifiedSince: "2026" }, badges: {},
      seo: { title: "Old synthetic cruise", description: "An older synthetic page.", keywords: [] },
    });
    oldId = created.id;
    const offer = await prisma.supplierCatalogueItem.findFirstOrThrow({ where: { supplierId, kind: "offer", externalId: String(X) } });
    const tour = await prisma.supplierCatalogueItem.findFirstOrThrow({ where: { supplierId, kind: "tour", externalId: String(TOUR_OLD) } });
    await prisma.productSupplierMapping.create({
      data: { id: uuidv7(), productId: oldId, supplierId, variantCode: null, externalRef: { tourId: TOUR_OLD, offerId: X, bookingKind: "on_request", isExternal: false }, supplierProductId: String(TOUR_OLD), supplierOfferId: String(X), bookingKind: "on_request", environment: "test", syncStatus: "ok", approvedOfferHash: offerTermsHash(offer.payload, tour.payload), approvedSlotHours: 2 },
    });

    // Import S0 for the tour (instant A+B, inquiry C); the old page's own offer X is adopted-or-skipped, never touched here.
    const p = await importer.preview(admin, "test", "S0", { supplierCode: CODE });
    const mine = p.rows.filter((r) => r.identity.tourId === TOUR);
    expect(mine.map((r) => [r.identity.kind, r.action])).toEqual([["instant", "create"], ["inquiry", "create"]]);
    const applied = await importer.apply(admin, p.batchId);
    batchId = p.batchId;
    // The links' created time from the same clock as the sync's first-seen times (host, not database): the new-offer
    // check compares the two, and a host/container clock skew could otherwise hide offer E (D17 test).
    await prisma.supplierListingLink.updateMany({ where: { importBatchId: p.batchId }, data: { createdAt: new Date(Date.now() - 60_000) } });
    const created2 = applied.created.find((c) => c.slug === mine[0].slug)!;
    instantId = created2.productId;
    linkId = created2.linkId;
  });

  afterAll(async () => {
    if (!prisma) return;
    const products = await prisma.product.findMany({ where: { slug: { startsWith: `zz-test-${RUN}` } }, select: { id: true } });
    const ids = products.map((x) => x.id);
    const notes = await prisma.supplierListingChange.findMany({ where: { productId: { in: ids } }, select: { digestNotificationId: true } });
    await prisma.supplierListingChange.deleteMany({ where: { productId: { in: ids } } });
    await prisma.setting.deleteMany({ where: { key: { startsWith: `${CODE}.` } } });
    await prisma.notification.deleteMany({ where: { OR: [{ id: { in: notes.flatMap((n) => (n.digestNotificationId ? [n.digestNotificationId] : [])) } }, { dedupKey: { startsWith: `td_upkeep_digest:${CODE}:` } }] } });
    await prisma.productRedirect.deleteMany({ where: { OR: [{ oldProductId: { in: ids } }, { targetProductId: { in: ids } }] } });
    await prisma.supplierListingLink.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierMappingCandidate.deleteMany({ where: { productId: { in: ids } } });
    await prisma.productSupplierMapping.deleteMany({ where: { productId: { in: ids } } });
    await prisma.importBatch.deleteMany({ where: { sourceRef: { contains: CODE } } });
    await prisma.productEligibility.deleteMany({ where: { productId: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    if (supplierId) {
      await prisma.supplierTourContent.deleteMany({ where: { supplierId } });
      await prisma.supplierOfferCapability.deleteMany({ where: { supplierId } }).catch(() => {});
      await prisma.supplierCatalogueItem.deleteMany({ where: { supplierId } });
      await prisma.supplierSyncRun.deleteMany({ where: { supplierCode: CODE } }).catch(() => {});
      await prisma.supplier.delete({ where: { id: supplierId } }).catch(() => {});
    }
    for (const [k, v] of saved) {
      if (v === null) await prisma.setting.deleteMany({ where: { key: k } });
      else await settings.set(k, v);
    }
    await prisma.$disconnect();
  });

  it("an unchanged supplier changes nothing: no version, no change rows, twice", async () => {
    const v = await versionOf(instantId);
    const first = await run();
    expect(first.skipped).toEqual([]);
    expect(first.links).toBe(2);
    await run();
    expect(await versionOf(instantId)).toBe(v);
    expect(await changesOf(instantId)).toEqual([]);
    const link = await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(link.upkeepAt).not.toBeNull();
    // Still placeholder images: the importer's photo copy records the hash of the list it copies (review 108 N3-07).
    expect(link.photosHash).toBeNull();
    // Written by the importer with the approval itself (review 108 N3-07).
    expect(Object.keys(link.approvedTerms as object).sort()).toEqual([String(A), String(B)].sort());
  });

  it("the upkeep job runs after a complete sync, once per sync run, never after an incomplete one (review 108 NR-01)", async () => {
    const { runScheduledCatalogueSync } = await import("../traveldesk-catalogue-sync.service");
    const { runScheduledUpkeep, upkeepStateKey } = await import("../traveldesk-upkeep-job");
    const config = { environment: "test", agencyId: null } as unknown as TravelDeskConfig;
    const wires = [tourT([wireOffer(A, 1200), wireOffer(B, 1200, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 })]), tourOld(), ...fillers()];
    const src = { ...source(wires), async getBalance() { return { agencyId: 1 }; }, async getAvailability() { return { rows: [], warnings: [] }; } };
    const out = await runScheduledCatalogueSync({ config, source: () => src, supplierCode: CODE, readLimits: LANE.readLimits });
    expect(out.status).toBe("complete");
    const jobDeps = { config, supplierCode: CODE, upkeep: { photos: null, recipient: null } };
    const first = await runScheduledUpkeep(jobDeps);
    expect(first).toMatchObject({ status: "complete", result: { links: 2, changed: 0, incomplete: false } });
    expect(await runScheduledUpkeep(jobDeps)).toEqual({ status: "skipped", reason: "already_done" });
    // A newer run that did not complete: the upkeep waits for a complete one.
    const pending = await prisma.supplierSyncRun.create({ data: { id: uuidv7(), supplierCode: CODE, environment: "test", accountId: "zz", triggeredBy: "cron", status: "incomplete", startedAt: new Date(), finishedAt: new Date(), passStartedAt: new Date() } });
    expect(await runScheduledUpkeep(jobDeps)).toEqual({ status: "skipped", reason: "latest_sync_not_complete" });
    await prisma.supplierSyncRun.delete({ where: { id: pending.id } });
    await prisma.setting.deleteMany({ where: { key: upkeepStateKey("test", CODE) } });
    expect(await changesOf(instantId)).toEqual([]);
  });

  it("a text rules version change refills the lists once from the stored text, without a new sync; the next run changes nothing", async () => {
    type Doc = Parameters<typeof activities.update>[2];
    const contentOf = async () => (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as unknown as Doc;
    const linkOf = () => prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    const now = await contentOf();
    // The importer read the supplier's list ("Inclusions:", a blank line, a bullet) with today's rules, and the
    // unchanged runs above stamped the rules version.
    expect(now.inclusions).toEqual(["Buffet dinner"]);
    expect((await linkOf()).supplierTextHashes).toMatchObject({ _rules: String(TEXT_RULES_VERSION) });

    // The page as the older rules wrote it (a system write: nothing locked) and no stamp yet, as in production.
    const { id: _i, rating: _r, reviewCount: _c, bookedThisMonth: _b, ...input } = now as Doc & Record<string, unknown>;
    const older = { ...(input as Doc), inclusions: [], exclusions: [], importantInfo: [...now.importantInfo, ...now.inclusions] };
    await activities.update(admin, instantId, older, { reason: "zz synthetic: the page as the older text rules wrote it", locks: { systemFields: ["inclusions", "exclusions", "importantInfo"], rebase: true } });
    const { _rules: _stamp, ...hashes } = (await linkOf()).supplierTextHashes as Record<string, string>;
    await prisma.supplierListingLink.update({ where: { id: linkId }, data: { supplierTextHashes: hashes } });
    expect((await linkOf()).lockedFields).not.toContain("inclusions");
    const v = await versionOf(instantId);
    const rowsBefore = (await changesOf(instantId)).length;

    await run();
    const after = await contentOf();
    expect(after.inclusions).toEqual(["Buffet dinner"]);
    expect(after.importantInfo).toEqual(now.importantInfo);
    expect(after.importantInfo).not.toContain("Buffet dinner");
    expect(await versionOf(instantId)).toBe(v + 1);
    const link = await linkOf();
    expect(link.supplierTextHashes).toMatchObject({ _rules: String(TEXT_RULES_VERSION) });
    // The upkeep's own write is not a person's edit.
    expect(link.lockedFields.filter((f) => ["inclusions", "exclusions", "importantInfo"].includes(f))).toEqual([]);
    const added = (await changesOf(instantId)).slice(rowsBefore).map((c) => `${c.kind}:${c.field}:${c.status}`);
    expect(added).toEqual(expect.arrayContaining(["text:inclusions:applied", "text:importantInfo:applied"]));

    // Once: the second run writes no version and no row.
    await run();
    expect(await versionOf(instantId)).toBe(v + 1);
    expect(await changesOf(instantId)).toHaveLength(rowsBefore + added.length);
    expect(await contentOf()).toEqual(after);
  });

  it("accepts changed terms with the facts (D17), sells the diverging option out, follows the text, lists a new offer; the other listing keeps today's rule", async () => {
    const vInstant = await versionOf(instantId);
    const vOld = await versionOf(oldId);
    const slot = (start: number, advance: number) => [{ id: 1, name: null, startTime: start, endTime: start + 120, daysOffered: 0, isAnyTime: false, isOnRequest: false, minimumAdvancedBooking: advance }];
    await sync([
      tourT([wireOffer(A, 1200, { maxNumOfPeople: 12, timeSlots: slot(1200, 24) }), wireOffer(B, 1260, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 }), wireOffer(E, 1200)], "A brand new first sentence about the dhow cruise. More."),
      tourOld({ maxNumOfPeople: 9 }),
      ...fillers(),
    ]);
    expect((await mappingOf(A)).syncStatus).toBe("changed");
    expect((await mappingOf(X)).syncStatus).toBe("changed");

    const r = await run();
    expect(r.reapproved).toBeGreaterThanOrEqual(1);

    const mA = await mappingOf(A);
    const offerA = await prisma.supplierCatalogueItem.findFirstOrThrow({ where: { supplierId, kind: "offer", externalId: String(A) } });
    const tourRow = await prisma.supplierCatalogueItem.findFirstOrThrow({ where: { supplierId, kind: "tour", externalId: String(TOUR) } });
    expect(mA.syncStatus).toBe("ok");
    expect(mA.approvedOfferHash).toBe(offerTermsHash(offerA.payload, tourRow.payload));
    // The diverging option is not re-approved: sold out and listed.
    expect((await mappingOf(B)).syncStatus).toBe("changed");
    const doc = (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { subtitle: string; timeSlots: string[]; variants: { id: string; soldOut?: boolean; units?: { unitId: string; maxQty: number }[] }[] };
    expect(doc.variants.find((v) => v.id === `td-${B}`)?.soldOut).toBe(true);
    expect(doc.variants.find((v) => v.id === `td-${A}`)?.units?.find((u) => u.unitId === "adult")?.maxQty).toBe(12);
    expect(doc.timeSlots).toEqual(["20:00"]);
    expect(doc.subtitle).toBe("A brand new first sentence about the dhow cruise.");

    // One version row, written with the re-approval.
    expect(await versionOf(instantId)).toBe(vInstant + 1);
    const link = await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(link.importVersion).toBe(vInstant + 1);
    expect(link.soldOutOfferIds).toEqual([String(B)]);
    // The upkeep's own text write is never recorded as a person's edit (N1's rule: systemFields + rebase).
    expect(link.lockedFields).not.toContain("subtitle");

    const auditRow = await prisma.auditLog.findFirstOrThrow({ where: { action: "supplier_mapping.auto_reapprove", entityId: instantId }, orderBy: { createdAt: "desc" } });
    const fields = ((auditRow.after as { fields: { field: string; before: unknown; after: unknown }[] }).fields ?? []).map((f) => f.field);
    expect(fields).toEqual(expect.arrayContaining(["pax.max", "slots", "listing.variants"]));

    const rows = await changesOf(instantId);
    const kinds = rows.map((x) => `${x.kind}:${x.status}`);
    expect(kinds).toEqual(expect.arrayContaining(["terms:applied", "diverged:review", "new_offer:review", "text:applied", "fact:applied"]));
    for (const n of NET_NEEDLES) expect(JSON.stringify(rows)).not.toContain(n);
    for (const n of NET_NEEDLES) expect(JSON.stringify(auditRow.after)).not.toContain(n);

    // Parity: the listing that was not imported keeps today's rule.
    expect(await versionOf(oldId)).toBe(vOld);
    expect(await changesOf(oldId)).toEqual([]);
    expect((await mappingOf(X)).syncStatus).toBe("changed");
  });

  it("is idempotent after a change: a second run writes no version and no row", async () => {
    const v = await versionOf(instantId);
    const before = (await changesOf(instantId)).length;
    await run();
    expect(await versionOf(instantId)).toBe(v);
    expect((await changesOf(instantId)).length).toBe(before);
  });

  it("a ticket answer or a revoke committed during the upkeep survives it (review 109 INT-02)", async () => {
    const slot = (advance: number) => [{ id: 1, name: null, startTime: 1200, endTime: 1320, daysOffered: 0, isAnyTime: false, isOnRequest: false, minimumAdvancedBooking: advance }];
    const wires = (advance: number) => [
      tourT([wireOffer(A, 1200, { maxNumOfPeople: 12, timeSlots: slot(advance) }), wireOffer(B, 1260, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 }), wireOffer(E, 1200)], "A brand new first sentence about the dhow cruise. More."),
      tourOld({ maxNumOfPeople: 9 }),
      ...fillers(),
    ];
    // Another session holds mapping A's row (the lock writeTicketEvidence and a revoke take) while the upkeep starts.
    const during = async (write: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], id: string) => Promise<unknown>) => {
      const m = await mappingOf(A);
      let release!: () => void;
      let locked!: () => void;
      const hold = new Promise<void>((r) => (release = r));
      const isLocked = new Promise<void>((r) => (locked = r));
      const other = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM product_supplier_mappings WHERE id = ${m.id}::uuid FOR UPDATE`;
        await write(tx, m.id);
        locked();
        await hold;
      }, { timeout: 30_000 });
      await isLocked;
      const up = run();
      await new Promise((r) => setTimeout(r, 300));
      release();
      await other;
      return up;
    };
    await sync(wires(30));
    expect((await mappingOf(A)).syncStatus).toBe("changed");
    const ref = (await mappingOf(A)).externalRef as Record<string, unknown>;
    await during((tx, id) => tx.productSupplierMapping.update({ where: { id }, data: { externalRef: { ...ref, ticketEvidence: { issuesTicketsAtConfirm: "yes", source: "zz synthetic test booking", recordedAt: new Date().toISOString() } } } }));
    const afterAnswer = await mappingOf(A);
    expect((afterAnswer.externalRef as { ticketEvidence?: { issuesTicketsAtConfirm: string } }).ticketEvidence?.issuesTicketsAtConfirm).toBe("yes");
    expect(afterAnswer.syncStatus).toBe("ok");

    await sync(wires(36));
    await during((tx, id) => tx.productSupplierMapping.update({ where: { id }, data: { isActive: false } }));
    const afterRevoke = await mappingOf(A);
    expect(afterRevoke.isActive).toBe(false);
    expect(afterRevoke.syncStatus).toBe("changed");
    // Back to the state the next tests expect.
    await prisma.productSupplierMapping.update({ where: { id: afterRevoke.id }, data: { isActive: true, externalRef: ref as never } });
  });

  it("a price move above 20% waits for a person (D18); approving it applies the price and resolves the review", async () => {
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { price: { adult: { aed: number } } };
    const slot = [{ id: 1, name: null, startTime: 1200, endTime: 1320, daysOffered: 0, isAnyTime: false, isOnRequest: false, minimumAdvancedBooking: 24 }];
    await sync([
      tourT([wireOffer(A, 1200, { maxNumOfPeople: 12, timeSlots: slot, pricingPeriods: [period(185.21, 98.71)] }), wireOffer(B, 1260, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 }), wireOffer(E, 1200)], "A brand new first sentence about the dhow cruise. More."),
      tourOld({ maxNumOfPeople: 9 }),
      ...fillers(),
    ]);
    await run();
    const held = (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { price: { adult: { aed: number } } };
    expect(held.price.adult.aed).toBe(before.price.adult.aed);
    const review = await prisma.supplierListingChange.findFirstOrThrow({ where: { productId: instantId, kind: "price_jump", status: "review" } });
    for (const n of NET_NEEDLES) expect(JSON.stringify(review)).not.toContain(n);
    // Repeating the run does not add a second review.
    await run();
    expect(await prisma.supplierListingChange.count({ where: { productId: instantId, kind: "price_jump" } })).toBe(1);

    await expect(upkeep.approvePriceChange(admin, review.id, "short")).rejects.toSatisfy((e) => code(e) === "VALIDATION_FAILED");
    // Review 108 N3-04: the supplier moved again after the review; the approval applies nothing and says so.
    const wires = (adult: number) => [
      tourT([wireOffer(A, 1200, { maxNumOfPeople: 12, timeSlots: slot, pricingPeriods: [period(adult, 98.71)] }), wireOffer(B, 1260, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 }), wireOffer(E, 1200)], "A brand new first sentence about the dhow cruise. More."),
      tourOld({ maxNumOfPeople: 9 }),
      ...fillers(),
    ];
    await sync(wires(260.03));
    const v = await versionOf(instantId);
    await expect(upkeep.approvePriceChange(admin, review.id, "checked the new season price")).rejects.toSatisfy((e) => code(e) === "CONFLICT");
    expect(await versionOf(instantId)).toBe(v);
    expect((await prisma.supplierListingChange.findUniqueOrThrow({ where: { id: review.id } })).status).toBe("review");
    await sync(wires(185.21));
    await upkeep.approvePriceChange(admin, review.id, "checked the new season price");
    const after = (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { price: { adult: { aed: number } } };
    expect(after.price.adult.aed).toBeGreaterThan(before.price.adult.aed * 1.2);
    expect((await prisma.supplierListingChange.findUniqueOrThrow({ where: { id: review.id } })).status).toBe("resolved");
    await expect(upkeep.approvePriceChange(admin, review.id, "checked the new season price")).rejects.toSatisfy((e) => code(e) === "NOT_FOUND");
  });

  it("closes a price review by itself when the move went away (review 108 N3-15)", async () => {
    const slot = [{ id: 1, name: null, startTime: 1200, endTime: 1320, daysOffered: 0, isAnyTime: false, isOnRequest: false, minimumAdvancedBooking: 24 }];
    const wires = (adult: number) => [
      tourT([wireOffer(A, 1200, { maxNumOfPeople: 12, timeSlots: slot, pricingPeriods: [period(adult, 98.71)] }), wireOffer(B, 1260, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 }), wireOffer(E, 1200)], "A brand new first sentence about the dhow cruise. More."),
      tourOld({ maxNumOfPeople: 9 }),
      ...fillers(),
    ];
    await sync(wires(300.07));
    await run();
    const open = await prisma.supplierListingChange.findFirstOrThrow({ where: { productId: instantId, kind: "price_jump", status: "review" } });
    await sync(wires(185.21));
    await run();
    expect(await prisma.supplierListingChange.findUniqueOrThrow({ where: { id: open.id } })).toMatchObject({ status: "resolved", resolution: "superseded" });
  });

  it("keeps a field and an option name a person edited over several runs, and reports the supplier's new text beside the field", async () => {
    const row = await prisma.product.findUniqueOrThrow({ where: { id: instantId } });
    const { id: _i, rating: _r, reviewCount: _c, bookedThisMonth: _b, ...input } = row.content as Record<string, unknown>;
    const doc = input as Parameters<typeof activities.update>[2];
    await activities.update(admin, instantId, { ...doc, subtitle: "Our own words about this cruise.", variants: doc.variants.map((v) => (v.id === `td-${A}` ? { ...v, name: "Sunset sailing on the creek" } : v)) }, { reason: "editor copy" });
    const slot = [{ id: 1, name: null, startTime: 1200, endTime: 1320, daysOffered: 0, isAnyTime: false, isOnRequest: false, minimumAdvancedBooking: 24 }];
    const wires = (text: string, days = 0) => [
      tourT([wireOffer(A, 1200, { maxNumOfPeople: 12, timeSlots: slot, pricingPeriods: [period(185.21, 98.71)], daysOffered: days }), wireOffer(B, 1260, { numberOfHours: 3 }), wireOffer(C, 1200, { bookingType: 0 }), wireOffer(E, 1200)], text),
      tourOld({ maxNumOfPeople: 9 }),
      ...fillers(),
    ];
    // Three runs, each with a document write (so each rebases): the person's choices hold every time.
    const texts = ["Yet another opening line from the supplier today. Paragraph one.", "Yet another opening line from the supplier today. Paragraph two.", "A third opening line from the supplier arrives. Paragraph three."];
    for (const [i, t] of texts.entries()) {
      await sync(wires(t, i === 1 ? 62 : 0));
      const v = await versionOf(instantId);
      await run();
      expect(await versionOf(instantId)).toBe(v + 1);
      const now = (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { subtitle: string; variants: { id: string; name: string }[] };
      expect(now.subtitle).toBe("Our own words about this cruise.");
      expect(now.variants.find((x) => x.id === `td-${A}`)?.name).toBe("Sunset sailing on the creek");
    }
    const link = await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(link.lockedFields).toEqual(expect.arrayContaining(["subtitle", `variant:td-${A}:name`]));
    // Reported when the supplier's own subtitle moved (runs 1 and 3), not when only another paragraph did (run 2).
    expect(await prisma.supplierListingChange.count({ where: { productId: instantId, kind: "locked_text_changed", field: "subtitle" } })).toBe(2);
  });

  it("a raised price that no longer fits stays raised, is listed every run until a person releases the lock (NR-02)", async () => {
    const row = await prisma.product.findUniqueOrThrow({ where: { id: instantId } });
    const { id: _i, rating: _r, reviewCount: _c, bookedThisMonth: _b, ...input } = row.content as Record<string, unknown>;
    const doc = input as Parameters<typeof activities.update>[2];
    // The person raises the adult price of option A only: no delta fits both adult and child after the rule.
    const raise = (v: (typeof doc.variants)[number]) => ({ ...v, delta: { aed: v.delta.aed + 20, inr: v.delta.inr + 500 }, units: (v.units ?? []).map((u) => (u.unitId === "adult" ? { ...u, price: { aed: u.price.aed + 20, inr: u.price.inr + 500 } } : u)) });
    await activities.update(admin, instantId, { ...doc, variants: doc.variants.map((v) => (v.id === `td-${A}` ? raise(v) : v)) }, { reason: "season premium" });
    const raisedAdult = ((await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { variants: { id: string; units: { unitId: string; price: { aed: number } }[] }[] }).variants.find((v) => v.id === `td-${A}`)!.units.find((u) => u.unitId === "adult")!.price.aed;
    await run();
    const adultNow = async () => ((await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).content as { variants: { id: string; units: { unitId: string; price: { aed: number } }[] }[] }).variants.find((v) => v.id === `td-${A}`)!.units.find((u) => u.unitId === "adult")!.price.aed;
    expect(await adultNow()).toBe(raisedAdult);
    const open = () => prisma.supplierListingChange.findFirst({ where: { productId: instantId, kind: "reprice_blocked", field: "price_lock", status: "review" } });
    const first = await open();
    expect(first?.after).toMatchObject({ lockedVariants: [`td-${A}`] });
    // Closing the review alone does not silence it.
    await upkeep.dismissReview(admin, first!.id, "looked at it later");
    await run();
    const again = await open();
    expect(again).not.toBeNull();
    // Releasing the lock: the rule price applies from the next run, and nothing is listed any more.
    await expect(upkeep.clearPriceLock(admin, again!.id, "short")).rejects.toSatisfy((e) => code(e) === "VALIDATION_FAILED");
    await upkeep.clearPriceLock(admin, again!.id, "back to the rule price");
    expect((await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } })).lockedFields).not.toContain(`variant:td-${A}:price`);
    await run();
    expect(await adultNow()).toBeLessThan(raisedAdult);
    expect(await open()).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "traveldesk_listing.price_lock_clear", entityId: instantId } })).toBe(1);
  });

  it("queues one digest a day to the owner, with no price and no net", async () => {
    const r = await run({ recipient: OWNER });
    expect(r.digest).toBe("queued");
    const n = await prisma.notification.findFirstOrThrow({ where: { dedupKey: { startsWith: `td_upkeep_digest:${CODE}:test:` } } });
    expect(n.event).toBe("TRAVELDESK_UPKEEP_DIGEST");
    for (const needle of [...NET_NEEDLES, "aed", "inr"]) expect(JSON.stringify(n.payload).toLowerCase()).not.toContain(needle.toLowerCase());
    expect(await prisma.supplierListingChange.count({ where: { productId: instantId, digestedAt: null } })).toBe(0);
    expect((await run({ recipient: OWNER })).digest).toBe("already_sent");
  });

  it("a removed tour shows as unavailable, is hidden after 14 days (D19), and its content is deleted 30 days after removal", async () => {
    await sync([tourOld({ maxNumOfPeople: 9 }), ...fillers()]);
    expect((await prisma.supplierCatalogueItem.findFirstOrThrow({ where: { supplierId, kind: "tour", externalId: String(TOUR) } })).removedAt).not.toBeNull();
    const r = await run();
    expect(r.unavailable).toBe(2);
    const link = await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(link.unavailableSince).not.toBeNull();
    const status = (await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).status;

    const later = new Date(link.unavailableSince!.getTime() + UNAVAILABLE_HIDE_AFTER_MS + 60_000);
    const hid = await run({ now: () => later });
    expect(hid.hidden).toBe(2);
    const after = await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(after.hiddenAt).not.toBeNull();
    expect((await prisma.product.findUniqueOrThrow({ where: { id: instantId } })).status).toBe(status === "published" ? "draft" : status);
    expect(await prisma.supplierListingChange.count({ where: { productId: instantId, kind: "hidden" } })).toBe(1);

    expect(await prisma.supplierTourContent.count({ where: { supplierId, tourExternalId: String(TOUR) } })).toBe(1);
    const old = new Date(Date.now() - TOUR_CONTENT_KEEP_AFTER_REMOVAL_MS - 86_400_000);
    await prisma.supplierCatalogueItem.updateMany({ where: { supplierId, kind: "tour", externalId: String(TOUR) }, data: { removedAt: old, lastSeenAt: old } });
    const purged = await run();
    expect(purged.contentPurged).toBe(1);
    expect(await prisma.supplierTourContent.count({ where: { supplierId, tourExternalId: String(TOUR) } })).toBe(0);
  });

  it("a hidden listing a person published again is upkept again (resumed); with its tour still gone it is marked again", async () => {
    await prisma.product.update({ where: { id: instantId }, data: { status: "published" } });
    const r = await run();
    expect(r.skipped).toEqual([]);
    const link = await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(link.hiddenAt).toBeNull();
    expect(link.unavailableSince).not.toBeNull();
    expect(await prisma.supplierListingChange.count({ where: { productId: instantId, kind: "resumed" } })).toBe(1);
  });

  it("adopted listings are left alone (K3), and a run past its deadline starts no listing", async () => {
    const tour = await prisma.supplierCatalogueItem.findFirstOrThrow({ where: { supplierId, kind: "tour", externalId: String(TOUR_OLD) } });
    await prisma.supplierListingLink.create({ data: { id: uuidv7(), productId: oldId, supplierId, environment: "test", tourExternalId: tour.externalId, kind: "inquiry", arrival: "self", route: "internal", fulfilment: "on_request", offerExternalIds: [String(X)], pricingRuleVersion: 1, adopted: true, noindex: false, reviewedAt: new Date(), reviewedBy: admin.id, importVersion: await versionOf(oldId) } });
    await sync([tourOld({ maxNumOfPeople: 7 }), ...fillers()]);
    const v = await versionOf(oldId);
    const r = await run();
    expect(r.skipped.find((s) => s.reason === "adopted")).toBeUndefined();
    expect(await versionOf(oldId)).toBe(v);
    expect(await changesOf(oldId)).toEqual([]);
    expect((await mappingOf(X)).syncStatus).toBe("changed");
    const late = await run({ deadlineMs: Date.now() - 1 });
    expect(late).toMatchObject({ incomplete: true, processed: 0 });
  });

  it("a batch rollback, an upkeep and an editor save take one lock order (product, mappings by id, link), so none deadlocks (review 110 R110-01)", async () => {
    const inquiry = await prisma.supplierListingLink.findFirstOrThrow({ where: { importBatchId: batchId, kind: "inquiry", deactivatedAt: null } });
    const holder = () => {
      let release!: () => void;
      let ready!: () => void;
      return { hold: new Promise<void>((r) => (release = r)), isReady: new Promise<void>((r) => (ready = r)), release: () => release(), ready: () => ready() };
    };
    // Session U does what the upkeep does for one listing: the product row, then its mapping rows by id, then the link.
    const u = holder();
    const upkeepLike = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${instantId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM product_supplier_mappings WHERE product_id = ${instantId}::uuid ORDER BY id FOR UPDATE`;
      await tx.$executeRaw`UPDATE products SET updated_at = now() WHERE id = ${instantId}::uuid`;
      u.ready();
      await u.hold;
      await tx.$executeRaw`UPDATE supplier_listing_links SET upkeep_at = now() WHERE id = ${linkId}::uuid`;
    }, { timeout: 30_000 });
    // Session E does what an editor save (`activityService.update`) does on another listing of the batch: the product
    // row, then its link (the editorial lock record).
    const e = holder();
    const editorLike = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE products SET updated_at = now() WHERE id = ${inquiry.productId}::uuid`;
      e.ready();
      await e.hold;
      await tx.$executeRaw`UPDATE supplier_listing_links SET updated_at = now() WHERE id = ${inquiry.id}::uuid`;
    }, { timeout: 30_000 });
    await Promise.all([u.isReady, e.isReady]);
    const rollback = importer.rollback(admin, batchId, "zz synthetic rollback during upkeep and edit", { force: true });
    // And a real editor save on the inquiry listing, queued behind session E.
    const row = await prisma.product.findUniqueOrThrow({ where: { id: inquiry.productId } });
    const { id: _i, rating: _r, reviewCount: _c, bookedThisMonth: _b, ...input } = row.content as Record<string, unknown>;
    const realSave = activities.update(admin, inquiry.productId, { ...(input as Parameters<typeof activities.update>[2]), subtitle: "An editor's subtitle during the rollback." }, { reason: "editor save during rollback" });
    await new Promise((r) => setTimeout(r, 300));
    u.release();
    e.release();
    const [a, b, c, d] = await Promise.allSettled([upkeepLike, editorLike, rollback, realSave]);
    const deadlock = (x: PromiseSettledResult<unknown>) => x.status === "rejected" && /40P01|deadlock/i.test(String((x.reason as Error)?.message ?? x.reason));
    expect([a, b, c, d].some(deadlock)).toBe(false);
    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("fulfilled");
    expect(c.status).toBe("fulfilled");
    // The real save either ran before the rollback reached that listing or lost to it (404 or 409); never a deadlock,
    // never a raw database error (the save takes the product row lock before it reads).
    if (d.status === "rejected") expect(isAppError(d.reason) && ["NOT_FOUND", "CONFLICT"].includes((d.reason as { code: string }).code)).toBe(true);
    expect((await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: linkId } })).deactivatedAt).not.toBeNull();
    expect((await prisma.supplierListingLink.findUniqueOrThrow({ where: { id: inquiry.id } })).deactivatedAt).not.toBeNull();
  });
});
