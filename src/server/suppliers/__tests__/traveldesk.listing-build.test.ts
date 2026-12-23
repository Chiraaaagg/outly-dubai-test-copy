import { describe, expect, it } from "vitest";
import { pageUnitPrice } from "@/lib/pricing";
import type { Activity } from "@/lib/types";
import { meetsFloor, type RuleCostLine } from "../../domain/rule-price";
import { activityInputSchema, buildActivityContent, MAX_TIME_SLOTS } from "../../schemas/activity.schema";
import { assessReadiness, policyTextAgrees, pickupAgrees, slotTimesAgree, unitRestricted } from "../../services/readiness.service";
import { parseClassKey, type CapabilityDimensions } from "../traveldesk/traveldesk.capability";
import { buildListingDraft, editorLine, lockedFieldsBetween, NON_REFUNDABLE_POLICY, PENDING_TEXT, type BuildContent, type BuildContext } from "../traveldesk/traveldesk.listing-build";
import { buildListingPlan, type PlannedListing, type PlanOffer, type PlanRules } from "../traveldesk/traveldesk.listing-plan";
import type { StoredOffer } from "../traveldesk/traveldesk.offer-terms";
import { categoryFor, cleanText, cleanTitle, daysLine, describe as describeText, optionNames } from "../traveldesk/traveldesk.text-rules";

/**
 * Doc 30 N1: the text rule file (D13) and the draft builder (§3.4, §3.6).
 * Synthetic offers with invented, deliberately odd nets (so a leak would be
 * recognisable); no supplier data.
 */

const KEY_S0 = "live.fixed_slot_single.self.internal.per_person";
const KEY_PICKUP = "live.fixed_slot_single.pickup_required.internal.per_person";
const KEY_ON_REQUEST = "inquiry_only";

function dims(classKey: string): CapabilityDimensions {
  return parseClassKey(classKey) ?? { fulfilment: "on_request", timeShape: "unknown", arrival: "self", route: "internal", pricingUnit: "per_person" };
}

/** Distinctive nets: AED 123.47 adult, AED 98.71 child. */
const NETS = { adult: 12_347n, child: 9_871n, infant: 0n, trip: 0n };

function planOffer(over: Partial<PlanOffer> & { offerId: number }): PlanOffer {
  const classKey = over.classKey ?? KEY_S0;
  return {
    tourId: 77,
    tourName: "Evening Dhow Cruise (Russian-Speaking Guide) TD-4411",
    offerName: "Dhow cruise (Russian-Speaking Guide)",
    classKey,
    dimensions: dims(classKey),
    reviewReasons: [],
    gate: { instant: true, reason: null },
    isExternal: false,
    durationHours: 2,
    daysOffered: 0,
    startMinutes: [1200],
    childrenAllowed: true,
    childAge: 12,
    infantsAllowed: true,
    infantAge: 3,
    supplierUnits: ["adult", "child", "infant"],
    netAedMinorByUnit: NETS,
    periodsInForce: 1,
    adultNetRange: { min: NETS.adult, max: NETS.adult },
    freeCancellationHours: 24,
    ageBandMismatches: [],
    slotRulesUnknown: false,
    catalogueStale: false,
    activeLinks: [],
    suggestions: [],
    ...over,
  };
}

function stored(offerId: number, over: Partial<StoredOffer> = {}): StoredOffer {
  return {
    offerId,
    tourId: 77,
    bookingKind: "live_book",
    bookingTypeRaw: 1,
    daysOffered: 0,
    minPax: 1,
    maxPax: 20,
    paxLimits: { adults: [1, 20], children: [0, 10], infants: [0, 5] },
    privateType: "sharing",
    childrenAllowed: true,
    childAge: 12,
    infantsAllowed: true,
    infantAge: 3,
    isDirectReporting: true,
    isDirectCollection: false,
    isExternal: false,
    tripUnit: null,
    durationHours: 2,
    timeSlots: [],
    pricingPeriods: [],
    ...over,
  };
}

const FEES: RuleCostLine[] = [{ name: "gateway", kind: "percent_of_charge", bps: 250 }];
const RULES: PlanRules = { targetBps: 1700, floorBps: 1500, costs: FEES, inrPerAed: "24.10" };

function plan(offers: PlanOffer[], rules: PlanRules = RULES) {
  return buildListingPlan(offers, { rules, flagsOn: new Set([KEY_S0, KEY_PICKUP]), content: new Map([[77, { hasDescription: true, photos: 2, faq: 1, itinerary: 1, warnings: 0, schemaVersion: 1 }]]) });
}

const CONTENT: BuildContent = {
  name: "Evening Dhow Cruise (Russian-Speaking Guide) TD-4411",
  salesDescription: "Sail the creek at sunset on a wooden dhow. Dinner is served on board.\n\nInclusions:\n• Buffet dinner\n• Soft drinks\n\nNot included:\n• Hotel transfers",
  terms: "Bring photo ID.\nDress code: smart casual.",
  videoUrl: null,
  faq: [{ question: "Is dinner vegetarian?", answer: "Vegetarian dishes are served." }],
  itinerary: [{ position: 1, title: "Boarding", description: "Board at the marina." }],
};

const CTX: BuildContext = {
  supplier: { name: "TravelDesk", reliability: 80, verifiedSince: "2026-10" },
  categorySlug: "cruises-yachts",
  images: ["https://photos.example.test/test/aa.webp"],
  takenSlugs: new Set(),
  siblingCount: 1,
};

const offersMap = (ids: number[], over: Partial<StoredOffer> = {}) => new Map(ids.map((id) => [id, stored(id, over)]));

function asActivity(input: ReturnType<typeof activityInputSchema.parse>): Activity {
  return buildActivityContent(input, { id: "x", rating: 0, reviewCount: 0, bookedThisMonth: 0 }) as Activity;
}

describe("text rules (doc 30 §3.7, D13)", () => {
  it("moves language tags out of the title, drops internal codes and fixes listed typos", () => {
    expect(cleanTitle("Evening Dhow Cruise (Russian-Speaking Guide) TD-4411")).toEqual({ title: "Evening Dhow Cruise", languages: ["Russian"] });
    expect(cleanTitle("Hot Air Ballon Ride [Arabic] (Code: SIC-12)")).toEqual({ title: "Hot Air Balloon Ride", languages: ["Arabic"] });
    expect(cleanTitle("Desert Safari - English Speaking Guide #123").title).toBe("Desert Safari");
    // An unknown word in brackets stays for the editor.
    expect(cleanTitle("Yacht (Premium)").title).toBe("Yacht (Premium)");
    expect(cleanText("Visit Abudhabi\n\n\n\nRef TD-99 done")).toBe("Visit Abu Dhabi\n\nRef done");
  });

  it("builds option names from facts and keeps them distinct", () => {
    const f = { isPrivate: false, durationHours: 4, pickup: true, ticket: false, languages: [], startTimes: ["09:00"] };
    expect(optionNames([f])).toEqual(["Shared · 4 hours · hotel pickup"]);
    expect(optionNames([f, { ...f, startTimes: ["15:00"] }])).toEqual(["Shared · 4 hours · hotel pickup · from 09:00", "Shared · 4 hours · hotel pickup · from 15:00"]);
    expect(optionNames([f, f])).toEqual(["Shared · 4 hours · hotel pickup · from 09:00", "Shared · 4 hours · hotel pickup · from 09:00 · option 2"]);
    expect(optionNames([{ ...f, isPrivate: true, durationHours: 1, pickup: false, languages: ["Russian"] }])).toEqual(["Private · 1 hour · meet at the venue · Russian-speaking guide"]);
  });

  it("splits description and terms into subtitle, inclusions, exclusions and info", () => {
    const d = describeText(CONTENT.salesDescription, CONTENT.terms);
    expect(d.subtitle).toBe("Sail the creek at sunset on a wooden dhow.");
    expect(d.inclusions).toEqual(["Buffet dinner", "Soft drinks"]);
    expect(d.exclusions).toEqual(["Hotel transfers"]);
    expect(d.importantInfo).toEqual(["Sail the creek at sunset on a wooden dhow. Dinner is served on board.", "Bring photo ID. Dress code: smart casual."]);
  });

  it("pre-fills a category from the reviewed table and names day rules", () => {
    const known = new Set(["desert-safari", "cruises-yachts", "dubai-attractions"]);
    expect(categoryFor("Evening Dhow Cruise", [], known)).toBe("cruises-yachts");
    expect(categoryFor("Something", ["Desert Safari"], known)).toBe("desert-safari");
    expect(categoryFor("Something", [], known)).toBe("dubai-attractions");
    expect(daysLine([0])).toBeNull();
    // Monday 1 … Sunday 64.
    expect(daysLine([1 | 16])).toBe("Runs on Monday, Friday only.");
  });
});

describe("text rules, version 2: inclusion and exclusion lists (doc 30 §3.7)", () => {
  // Synthetic supplier-shaped text: heading, blank line, bullets separated by blank lines.
  const INTRO = "Ride the dunes at sunset in a synthetic test tour. Dinner follows at camp.";
  const list = (head: string, items: string[]) => [head, "", ...items.flatMap((i) => [`• ${i}`, ""])].join("\n").trim();

  it("keeps a list whose bullets are separated by blank lines; nothing of it lands in important info", () => {
    const d = describeText(INTRO, list("What's included:", ["Hotel pickup and drop-off", "Buffet dinner", "Soft drinks"]));
    expect(d.inclusions).toEqual(["Hotel pickup and drop-off", "Buffet dinner", "Soft drinks"]);
    expect(d.exclusions).toEqual([]);
    expect(d.importantInfo).toEqual([INTRO]);
  });

  it.each([
    "What's included:",
    "What’s included:",
    "What's Included",
    "Whats included:",
    "What is included:",
    "The price includes:",
    "Price includes:",
    "Price Includes:",
    "Price include:",
    "Included in the price:",
    "Includes",
    "Include:",
    "Included:",
    "Inclusions:",
    "Inclusion",
    "Tour inclusions:",
  ])("reads %s as an inclusions heading", (head) => {
    const d = describeText(INTRO, list(head, ["Camel ride", "Water"]));
    expect(d.inclusions).toEqual(["Camel ride", "Water"]);
    expect(d.exclusions).toEqual([]);
    expect(d.importantInfo).toEqual([INTRO]);
  });

  it.each([
    "Exclusions:",
    "Exclusion",
    "Tour exclusions:",
    "What's not included:",
    "What’s not included",
    "What is not included:",
    "Not included",
    "Excludes:",
    "Exclude",
    "Price does not include:",
    "The price does not include:",
    "Price doesn't include:",
    "Price doesn’t include:",
    "Not included in the price:",
  ])("reads %s as an exclusions heading", (head) => {
    const d = describeText(INTRO, list(head, ["Tips", "Alcoholic drinks"]));
    expect(d.exclusions).toEqual(["Tips", "Alcoholic drinks"]);
    expect(d.inclusions).toEqual([]);
    expect(d.importantInfo).toEqual([INTRO]);
  });

  it("ends a list at another heading; the heading and what follows are important info", () => {
    const colon = describeText(INTRO, `${list("What's included:", ["Dinner", "Water"])}\n\nOptional extras:\n\n• Quad bike ride\n\n• Henna painting`);
    expect(colon.inclusions).toEqual(["Dinner", "Water"]);
    expect(colon.importantInfo).toEqual([INTRO, "Optional extras:", "Quad bike ride", "Henna painting"]);
    // Directly under the last item, without a blank line.
    const tight = describeText(INTRO, "Inclusions:\n• Dinner\nAdditional services:\n• Photo package");
    expect(tight.inclusions).toEqual(["Dinner"]);
    expect(tight.importantInfo).toEqual([INTRO, "Additional services:", "Photo package"]);
  });

  it.each([
    "Optional Extras",
    "Optional extras (at additional cost)",
    "Additional services",
    "Additional Services",
    "For an additional fee, you can:",
    "At an extra cost",
    "Extras",
    "Please note",
    "Important information",
    "Note",
  ])("ends a list at %s directly under the last item, so later paid extras are never inclusions (review 135 M1)", (stop) => {
    const d = describeText(INTRO, `What's included:\n\n• Buffet dinner\n${stop}\n\n• Quad bike ride\n\n• Camel ride`);
    expect(d.inclusions).toEqual(["Buffet dinner"]);
    expect(d.exclusions).toEqual([]);
    expect(d.importantInfo).toEqual([INTRO, stop, "Quad bike ride", "Camel ride"]);
  });

  it("ends a list at a footnote: a bullet sign without a space is not a bullet, blank line or not", () => {
    const tight = describeText(INTRO, "What's included:\n\n• Entrance ticket\n*Tickets are non-refundable once issued.");
    expect(tight.inclusions).toEqual(["Entrance ticket"]);
    expect(tight.importantInfo).toEqual([INTRO, "*Tickets are non-refundable once issued."]);
    const after = describeText(INTRO, "What's included:\n\n• Entrance ticket\n\n*Tickets are non-refundable once issued.");
    expect(after.inclusions).toEqual(["Entrance ticket"]);
    expect(after.importantInfo).toEqual([INTRO, "*Tickets are non-refundable once issued."]);
  });

  it("ends a list at a plain line after a blank one: a heading without a colon, an additional-fee line, prose", () => {
    const noColon = describeText(INTRO, `${list("What's included:", ["Dinner"])}\n\nOptional Extras (at additional cost)\n\n• Sandboarding`);
    expect(noColon.inclusions).toEqual(["Dinner"]);
    expect(noColon.importantInfo).toEqual([INTRO, "Optional Extras (at additional cost)", "Sandboarding"]);
    const fee = describeText(INTRO, `${list("What's included:", ["Dinner"])}\n\nFor an additional fee at the camp, you can:\n\n• Ride a quad bike`);
    expect(fee.inclusions).toEqual(["Dinner"]);
    expect(fee.importantInfo).toEqual([INTRO, "For an additional fee at the camp, you can:", "Ride a quad bike"]);
    const prose = describeText(INTRO, `${list("What's included:", ["Dinner", "Water"])}\n\nThe camp is closed during the holy month. Bring a light jacket.`);
    expect(prose.inclusions).toEqual(["Dinner", "Water"]);
    expect(prose.importantInfo).toEqual([INTRO, "The camp is closed during the holy month. Bring a light jacket."]);
  });

  it("ends a list at the end of the text, and a list in the description never runs into the terms", () => {
    const end = describeText(INTRO, list("Includes", ["Dinner", "Water"]));
    expect(end.inclusions).toEqual(["Dinner", "Water"]);
    const split = describeText(`${INTRO}\n\nWhat's included:\n\n• Dinner`, "Bring photo ID.\nDress code: smart casual.");
    expect(split.inclusions).toEqual(["Dinner"]);
    expect(split.importantInfo).toEqual([INTRO, "Bring photo ID. Dress code: smart casual."]);
  });

  it("starts the exclusions at their heading directly after an inclusion list", () => {
    const d = describeText(INTRO, "What's included:\n\n• Dinner\n\n• Water\nNot included:\n\n• Tips\n\n• Hotel transfers");
    expect(d.inclusions).toEqual(["Dinner", "Water"]);
    expect(d.exclusions).toEqual(["Tips", "Hotel transfers"]);
    expect(d.importantInfo).toEqual([INTRO]);
  });

  it("moves an inclusion bullet that is wholly an exclusion to the exclusions, without the words", () => {
    const d = describeText(INTRO, list("What's included:", ["Dinner", "Pick up and drop off not included", "Drinks are not included.", "Hotel transfers is not included", "Not included: souvenirs"]));
    expect(d.inclusions).toEqual(["Dinner"]);
    expect(d.exclusions).toEqual(["Pick up and drop off", "Drinks", "Hotel transfers", "Not included: souvenirs"]);
  });

  it("keeps an inclusion that only mentions an exclusion in a clause, as written (review 135 H1)", () => {
    const items = [
      "Entrance ticket to the synthetic theme park (karting not included).",
      "Lunch (drinks not included)",
      "Tickets, drinks not included",
      "Lunch; dessert not included",
      "Desert drive [quad bike not included]",
    ];
    const d = describeText(INTRO, list("The price includes:", items));
    expect(d.inclusions).toEqual(items);
    expect(d.exclusions).toEqual([]);
  });

  it("drops empty bullets and duplicates (any case); keeps the item and list caps", () => {
    const d = describeText(INTRO, "Inclusions:\n\n•\n\n• Water\n\n• water\n\n• Dinner\n\n• Water");
    expect(d.inclusions).toEqual(["Water", "Dinner"]);
    const many = describeText(INTRO, list("Inclusions:", Array.from({ length: 31 }, (_, i) => `Synthetic item ${i + 1}`)));
    expect(many.inclusions).toHaveLength(30);
    expect(many.inclusions[29]).toBe("Synthetic item 30");
    const long = describeText(INTRO, list("Inclusions:", ["x".repeat(400)]));
    expect(long.inclusions).toEqual([`${"x".repeat(299)}…`]);
  });

  it("a long overnight-tour text: 13 inclusions, optional extras and the closing prose all kept", () => {
    const description = Array.from({ length: 14 }, (_, i) => `Synthetic paragraph ${i + 1} about the overnight desert stay. It describes part ${i + 1} of the evening.`).join("\n\n");
    const included = Array.from({ length: 13 }, (_, i) => `Synthetic inclusion ${i + 1}`);
    const terms = `${list("What's included:", included)}\n\nOptional extras:\n\n• Synthetic extra one\n\n• Synthetic extra two\n\n• Synthetic extra three\n\nCheck-out is at 09:00. The closing synthetic paragraph is kept.`;
    const d = describeText(description, terms);
    expect(d.inclusions).toEqual(included);
    expect(d.exclusions).toEqual([]);
    expect(d.importantInfo.length).toBeLessThan(26);
    expect(d.importantInfo).not.toContain("Synthetic inclusion 1");
    expect(d.importantInfo.at(-1)).toBe("Check-out is at 09:00. The closing synthetic paragraph is kept.");
    expect(d.importantInfo).toEqual(expect.arrayContaining(["Optional extras:", "Synthetic extra one", "Synthetic extra three"]));
  });
});

describe("listing identity (RR-01; review 106 N1-02)", () => {
  const CHOICE = "live.fixed_slot_choice.self.internal.per_person";
  const LISTED = "live.listed_start_single.self.internal.per_person";
  const identity = (l: PlannedListing) => `${l.tourId}|${l.kind}|${l.arrival}|${l.route}|${l.fulfilment}|${l.splitNumber}`;

  it("numbers splits across every class key of a tour's arrival, route and fulfilment, so identities never collide", () => {
    const p = buildListingPlan(
      [
        planOffer({ offerId: 1, classKey: KEY_S0, startMinutes: [1200] }),
        planOffer({ offerId: 2, classKey: KEY_S0, startMinutes: [540] }),
        planOffer({ offerId: 3, classKey: CHOICE, startMinutes: [600, 900] }),
        planOffer({ offerId: 4, classKey: LISTED, startMinutes: [480] }),
        planOffer({ offerId: 5, classKey: KEY_PICKUP, startMinutes: [480] }),
      ],
      { rules: RULES, flagsOn: new Set([KEY_S0, CHOICE, LISTED, KEY_PICKUP]), content: new Map() },
    );
    const inst = p.listings.filter((l) => l.kind === "instant");
    expect(inst.map((l) => [l.step, l.classKey, l.splitNumber, l.startTimes[0]])).toEqual([
      ["S0", CHOICE, 1, "10:00"],
      ["S1", KEY_PICKUP, 1, "08:00"],
      ["S0", KEY_S0, 2, "09:00"],
      ["S0", KEY_S0, 3, "20:00"],
      ["S3", LISTED, 4, "08:00"],
    ]);
    expect(new Set(p.listings.map(identity)).size).toBe(p.listings.length);
    expect(new Set(p.listings.map((l) => l.key)).size).toBe(p.listings.length);
  });
});

describe("draft builder (doc 30 §3.4, §3.6)", () => {
  const one = () => plan([planOffer({ offerId: 501 })]).listings[0];

  it("writes FAQ and itinerary entries as single editor lines (paragraphs and '::' in supplier text)", () => {
    const content: BuildContent = {
      ...CONTENT,
      faq: [
        { question: "What is included?\nAnything else?", answer: "Dinner is served.\n\nSoft drinks are included.\nAlcohol :: extra charge." },
        { question: "Is it suitable for children?", answer: "Yes." },
      ],
      itinerary: [{ position: 1, title: "Boarding\nat the pier", description: "Board at the marina.\n\nThe dhow leaves at 21:00 :: sharp." }],
    };
    const r = buildListingDraft(one(), offersMap([501]), content, CTX);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.faqs).toEqual([
      { q: "What is included? Anything else?", a: "Dinner is served. Soft drinks are included. Alcohol : extra charge." },
      { q: "Is it suitable for children?", a: "Yes." },
    ]);
    expect(r.input.itinerary[0]).toMatchObject({ title: "Boarding at the pier", detail: "Board at the marina. The dhow leaves at 21:00 : sharp." });
    // The editor's "question :: answer" text, one per line, reads back the same entries.
    const text = r.input.faqs.map((f) => `${f.q} :: ${f.a}`).join("\n");
    const back = text.split("\n").map((l) => { const [q, ...a] = l.split("::"); return { q: q.trim(), a: a.join("::").trim() }; });
    expect(back).toEqual(r.input.faqs);
  });

  it("editorLine keeps words and drops line breaks, repeated spaces and '::'", () => {
    expect(editorLine("  One\n\n  two \t three::four \n")).toBe("One two three:four");
    expect(editorLine(null)).toBe("");
  });

  it("writes a valid draft: inquiry mode, instant confirmation, non-refundable, pending fields, fact-built names", () => {
    const r = buildListingDraft(one(), offersMap([501]), CONTENT, CTX);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(activityInputSchema.safeParse(r.input).success).toBe(true);
    expect(r.input).toMatchObject({
      slug: "evening-dhow-cruise",
      title: "Evening Dhow Cruise",
      fulfilmentMode: "inquiry",
      confirmation: "instant",
      freeCancellationHours: 0,
      cancellationPolicy: NON_REFUNDABLE_POLICY,
      location: PENDING_TEXT,
      meetingPoint: PENDING_TEXT,
      timeSlots: ["20:00"],
      addOns: [],
      pickupIncluded: false,
    });
    expect(policyTextAgrees(r.input.cancellationPolicy, 0)).toBe(true);
    expect(pickupAgrees(r.input.pickupIncluded, false)).toBe(true);
    expect(r.input.variants.map((v) => [v.id, v.name])).toEqual([["td-501", "Shared · 2 hours · meet at the venue · Russian-speaking guide"]]);
    expect(r.input.importantInfo[0]).toBe("Guided in Russian.");
    expect(r.pendingFields).toEqual(["location", "meetingPoint", "tier", "categorySlug"]);
    expect(r.options).toEqual([{ variantId: "td-501", offerId: 501 }]);
    for (const u of r.input.variants[0].units!) expect(unitRestricted(u)).toBe(false);
  });

  it("prices every unit at the page's price, in whole AED at 17% and above the floor in INR, at the peak net", () => {
    const offers = [planOffer({ offerId: 601 }), planOffer({ offerId: 602, netAedMinorByUnit: { adult: 15_013n, child: 9_001n, infant: 0n, trip: 0n }, periodsInForce: 2, adultNetRange: { min: 11_000n, max: 15_013n } })];
    const l = plan(offers).listings[0];
    const r = buildListingDraft(l, offersMap([601, 602]), CONTENT, CTX);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const a = asActivity(r.input);
    const nets = new Map<number, { adult: bigint; child: bigint }>([[601, NETS], [602, { adult: 15_013n, child: 9_001n }]]);
    for (const v of a.variants) {
      const net = nets.get(Number(v.id.slice(3)))!;
      for (const u of v.units!) {
        expect(pageUnitPrice(a, v, u.unitId as "adult")).toEqual(u.price);
        expect(Number.isInteger(u.price.aed) && Number.isInteger(u.price.inr)).toBe(true);
        if (u.unitId === "infant") {
          expect(u.price).toEqual({ aed: 0, inr: 0 });
          continue;
        }
        const n = u.unitId === "adult" ? net.adult : net.child;
        expect(meetsFloor({ priceMajor: BigInt(u.price.inr), currency: "INR", netAedMinor: n, costs: FEES, floorBps: 1500, inrPerAed: "24.10" })).toBe(true);
        expect(meetsFloor({ priceMajor: BigInt(u.price.aed), currency: "AED", netAedMinor: n, costs: FEES, floorBps: 1500, inrPerAed: null })).toBe(true);
        if (u.unitId === "adult") {
          expect(meetsFloor({ priceMajor: BigInt(u.price.aed), currency: "AED", netAedMinor: n, costs: FEES, floorBps: 1700, inrPerAed: null })).toBe(true);
          expect(meetsFloor({ priceMajor: BigInt(u.price.aed - 1), currency: "AED", netAedMinor: n, costs: FEES, floorBps: 1700, inrPerAed: null })).toBe(false);
        }
      }
    }
    // One child gap per listing (D10): adult − child is the same on every option.
    const gaps = new Set(a.variants.map((v) => v.units!.find((u) => u.unitId === "adult")!.price.aed - v.units!.find((u) => u.unitId === "child")!.price.aed));
    expect(gaps.size).toBe(1);
  });

  it("never writes the net into the document", () => {
    const r = buildListingDraft(one(), offersMap([501]), CONTENT, CTX);
    const json = JSON.stringify(r);
    for (const needle of ["12347", "123.47", "9871", "98.71"]) expect(json).not.toContain(needle);
  });

  it("refuses an instant listing without a price, and skips already-linked offers", () => {
    const noFx = plan([planOffer({ offerId: 701 })], { ...RULES, inrPerAed: null }).listings[0];
    expect(buildListingDraft(noFx, offersMap([701]), CONTENT, CTX)).toMatchObject({ ok: false });
    const linked = plan([planOffer({ offerId: 702, activeLinks: [{ productId: "p", slug: "old" }] })]).listings[0];
    expect(buildListingDraft(linked, offersMap([702]), CONTENT, CTX)).toEqual({ ok: false, reasons: ["no_options_left"] });
  });

  it("builds an inquiry listing (D4) that can never be armed: manual confirmation, no units, indicative price", () => {
    const p = plan([planOffer({ offerId: 801 }), planOffer({ offerId: 802, classKey: KEY_ON_REQUEST, startMinutes: [600] })]);
    const inq = p.listings.find((l) => l.kind === "inquiry") as PlannedListing;
    const r = buildListingDraft(inq, offersMap([801, 802]), CONTENT, { ...CTX, siblingCount: 2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.confirmation).toBe("manual");
    expect(r.input.title).toBe("Evening Dhow Cruise (private and group options)");
    expect(r.input.variants.every((v) => !v.units)).toBe(true);
    expect(r.input.timeSlots).toEqual([]);
    // instant + manual confirmation is refused by the schema itself.
    expect(activityInputSchema.safeParse({ ...r.input, fulfilmentMode: "instant" }).success).toBe(false);
  });

  it("shows no indicative price on an inquiry listing with a per-vehicle option (review 106 N1-15)", () => {
    const PER_UNIT = "live.fixed_slot_single.self.internal.per_unit";
    const p = plan([
      planOffer({ offerId: 811 }),
      planOffer({ offerId: 812, classKey: KEY_ON_REQUEST }),
      planOffer({ offerId: 813, classKey: PER_UNIT, supplierUnits: ["adult", "trip"], netAedMinorByUnit: { adult: 0n, child: 0n, infant: 0n, trip: 40_000n } }),
    ]);
    const inq = p.listings.find((l) => l.kind === "inquiry") as PlannedListing;
    const r = buildListingDraft(inq, offersMap([811, 812, 813]), CONTENT, { ...CTX, siblingCount: 2 });
    expect(r.ok && r.input.quoteOnly).toBe(true);
    expect(r.ok && r.input.variants.every((v) => v.delta.aed === 0 && v.delta.inr === 0)).toBe(true);
  });

  it("readiness keeps an imported inquiry listing out of instant even when armed and edited to look instant (N1-06)", async () => {
    const r = buildListingDraft(one(), offersMap([501]), CONTENT, CTX);
    if (!r.ok) throw new Error("build failed");
    const content = { ...asActivity(r.input), fulfilmentMode: "instant" };
    const a = await assessReadiness({ product: { id: "p", status: "published", deletedAt: null, fulfilmentMode: "instant", content, listingKind: "inquiry" }, mappings: [], releaseEnabled: true, margin: null });
    expect(a.effective).toBe("inquiry");
    expect(a.reasons).toContain("inquiry_listing");
  });

  it("names a pickup sibling, picks a free slug and marks missing photos pending", () => {
    const l = plan([planOffer({ offerId: 901, classKey: KEY_PICKUP })]).listings[0];
    const r = buildListingDraft(l, offersMap([901], { isDirectReporting: false }), CONTENT, { ...CTX, images: [], siblingCount: 2, takenSlugs: new Set(["evening-dhow-cruise-with-hotel-pickup"]) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.slug).toBe("evening-dhow-cruise-with-hotel-pickup-2");
    expect(r.input.pickupIncluded).toBe(true);
    expect(r.input.images).toEqual(["img:activity:evening-dhow-cruise-with-hotel-pickup-2:0"]);
    expect(r.pendingFields).toContain("images");
  });

  it("locks the editorial fields a person changed, never facts", () => {
    expect(lockedFieldsBetween({ title: "A", subtitle: "B", timeSlots: ["09:00"] }, { title: "A2", subtitle: "B", timeSlots: ["10:00"] })).toEqual(["title"]);
  });

describe("own ages (doc 30 N4, review 109 INT-01)", () => {
  it("writes the offer's child and infant bands on the units; a default offer keeps the page's bands", async () => {
    const { variantPaxAges, PAGE_PAX_AGES } = await import("@/lib/pax-ages");
    const { ageBandMismatches } = await import("../traveldesk/traveldesk.quote");
    const own = stored(1, { childAge: 8, infantsAllowed: false });
    const l = plan([planOffer({ offerId: 1, childAge: 8, infantsAllowed: false, supplierUnits: ["adult", "child"] }), planOffer({ offerId: 2 })]).listings[0];
    const b = buildListingDraft(l, new Map([[1, own], [2, stored(2)]]), CONTENT, CTX);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    const [v1, v2] = b.input.variants;
    expect(v1.units?.map((u) => [u.unitId, u.ageMin, u.ageMax, u.label])).toEqual([
      ["adult", 8, null, "Adult (8+)"],
      ["child", 3, 7, "Child (3–7)"],
    ]);
    expect(ageBandMismatches(own, variantPaxAges(v1)!)).toEqual([]);
    expect(variantPaxAges(v2)).toEqual(PAGE_PAX_AGES);
    expect(v2.units?.map((u) => u.label)).toEqual(["Adult (12+)", "Child (3–11)", "Infant (under 3)"]);
  });
});

describe("adult age without a child unit (review 110 R110-03)", () => {
  it("says what the page and picker read back: the page's adult band", async () => {
    const { variantPaxAges } = await import("@/lib/pax-ages");
    const own = stored(1, { childAge: 8 });
    const l = plan([planOffer({ offerId: 1, childAge: 8, supplierUnits: ["adult", "infant"], netAedMinorByUnit: { adult: 12_347n, child: 0n, infant: 0n, trip: 0n } })]).listings[0];
    const b = buildListingDraft(l, new Map([[1, own]]), CONTENT, CTX);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    const v = b.input.variants[0];
    expect(v.units?.some((u) => u.unitId === "child")).toBe(false);
    const adult = v.units!.find((u) => u.unitId === "adult")!;
    expect([adult.ageMin, adult.label]).toEqual([variantPaxAges(v)!.adult.min, "Adult (12+)"]);
  });
});
});

describe("many listed start times (tour 138 shape: invalid:timeSlots:Too big)", () => {
  const KEY_LISTED = "live.listed_starts_customer_selected.self.external.per_person";
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  /** `n` starts `step` minutes apart from `from` (minutes after midnight). */
  const starts = (n: number, step = 15, from = 480) => Array.from({ length: n }, (_, i) => from + i * step);
  const listedPlan = (offers: PlanOffer[]) =>
    buildListingPlan(offers, { rules: RULES, flagsOn: new Set([KEY_LISTED]), content: new Map([[77, { hasDescription: true, photos: 2, faq: 1, itinerary: 1, warnings: 0, schemaVersion: 1 }]]) });
  const listedOffer = (offerId: number, startMinutes: number[]) => planOffer({ offerId, classKey: KEY_LISTED, isExternal: true, startMinutes });
  const stores = (ids: number[]) => offersMap(ids, { isExternal: true });
  const sellable = (slotStartMinutes: number[]) => ({ slotStartMinutes, anyTimeSlots: true, listedStartsSellable: true });

  it("builds and validates a draft with 40 distinct start times, every one kept and in order", () => {
    const mins = starts(40);
    const l = listedPlan([listedOffer(1509, mins)]).listings[0];
    expect(l.kind).toBe("instant");
    const r = buildListingDraft(l, stores([1509]), CONTENT, CTX);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.timeSlots).toEqual(mins.map(hhmm));
    expect(r.input.timeSlots).toHaveLength(40);
    expect(activityInputSchema.safeParse(r.input).success).toBe(true);
    // Readiness: the page times are exactly the offer's stored starts, so the listing stays armable.
    expect(slotTimesAgree(r.input.timeSlots, sellable(mins))).toBe("ok");
  });

  it("lists each start once: options sharing 40 starts make one listing, and a repeated start is not repeated on the page", () => {
    const mins = starts(40);
    const p = listedPlan([listedOffer(1509, mins), listedOffer(1353, mins)]);
    expect(p.listings).toHaveLength(1);
    const r = buildListingDraft(p.listings[0], stores([1509, 1353]), CONTENT, CTX);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.timeSlots).toEqual(mins.map(hhmm));
    expect(slotTimesAgree(r.input.timeSlots, sellable([...mins].reverse()))).toBe("ok");

    // A start repeated in the stored list (two slot ids at one time) is listed once.
    const repeated = buildListingDraft(listedPlan([listedOffer(1509, [...mins, ...mins.slice(0, 5)])]).listings[0], stores([1509]), CONTENT, CTX);
    expect(repeated.ok).toBe(true);
    if (repeated.ok) expect(repeated.input.timeSlots).toEqual(mins.map(hhmm));
  });

  it("options with different start sets stay separate listings, each with its own times", () => {
    const a = starts(45);
    const b = starts(30, 15, 600);
    const p = listedPlan([listedOffer(1509, a), listedOffer(1353, b)]);
    expect(p.listings.map((l) => l.startTimes.length).sort((x, y) => x - y)).toEqual([30, 45]);
    for (const l of p.listings) {
      const ids = l.options.map((o) => o.offerId);
      const r = buildListingDraft(l, stores(ids), CONTENT, { ...CTX, siblingCount: 2 });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.input.timeSlots).toEqual(l.startTimes);
    }
  });

  it("readiness still refuses a page whose 40 times are not exactly the offer's (never trimmed, never loose)", () => {
    const mins = starts(40);
    const page = mins.map(hhmm);
    expect(slotTimesAgree(page.slice(0, 24), sellable(mins))).toBe("slot_times_mismatch");
    expect(slotTimesAgree([...page.slice(1), "7:45"], sellable(mins))).toBe("slot_times_mismatch");
    expect(slotTimesAgree([...page.slice(1), "08:00 pickup"], sellable(mins))).toBe("slot_times_mismatch");
    expect(slotTimesAgree([...page, "23:59"], sellable(mins))).toBe("slot_times_mismatch");
  });

  it("caps page times at a full day every 15 minutes (96): 96 builds, 97 is a row error, never a shortened list", () => {
    expect(MAX_TIME_SLOTS).toBe(96);
    const day = starts(96, 15, 0);
    const full = buildListingDraft(listedPlan([listedOffer(1509, day)]).listings[0], stores([1509]), CONTENT, CTX);
    expect(full.ok).toBe(true);
    if (full.ok) expect(full.input.timeSlots).toHaveLength(96);

    const over = buildListingDraft(listedPlan([listedOffer(1509, starts(97, 10, 0))]).listings[0], stores([1509]), CONTENT, CTX);
    // One row error on the time slots field, whatever the validator's wording.
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.reasons).toHaveLength(1);
      expect(over.reasons[0].startsWith("invalid:timeSlots:")).toBe(true);
    }
  });

  it("the schema keeps the per-time rules: over the cap, blank and over-long entries are still refused", () => {
    const base = buildListingDraft(listedPlan([listedOffer(1509, starts(40))]).listings[0], stores([1509]), CONTENT, CTX);
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    expect(activityInputSchema.safeParse({ ...base.input, timeSlots: Array.from({ length: 97 }, (_, i) => `slot ${i}`) }).success).toBe(false);
    expect(activityInputSchema.safeParse({ ...base.input, timeSlots: [...base.input.timeSlots, " "] }).success).toBe(false);
    expect(activityInputSchema.safeParse({ ...base.input, timeSlots: [...base.input.timeSlots, "x".repeat(81)] }).success).toBe(false);
  });
});
