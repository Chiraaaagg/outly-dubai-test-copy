import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashOf } from "../../services/supplier-catalog.service";
import { canonicalJson } from "../canonical-json";
import { tourContentFrom } from "../traveldesk/traveldesk.content";
import { offerTermsHash, offerTermsOf } from "../traveldesk/traveldesk.offer-terms";
import { storedOffer, storedTour } from "./fixtures/traveldesk-terms";

/**
 * Golden hashes for the three stored sha256 values built on canonical JSON
 * (quality batch E; pinned before the two identical helpers were merged into
 * suppliers/canonical-json.ts).
 * Each digest is a literal: a refactor that changes key order, bigint
 * handling or the sort rule changes a stored hash and fails here.
 *
 * - offer terms and supplier catalogue payloads: keys sorted with
 *   `localeCompare`, bigints as decimal strings;
 * - tour content: keys sorted by UTF-16 code unit, no bigints.
 *
 * The keys below mix case, digits and underscores, where the two sort rules
 * disagree ("Zeta" sorts first by code unit and last by `localeCompare`).
 */

describe("golden canonical-JSON hashes", () => {
  it("offer terms hash of the synthetic offer is unchanged", () => {
    expect(offerTermsHash(storedOffer(), storedTour())).toBe("e49e314fc25192cb20b127321af79053a4b55f65480922698c2d08482d7e5e9b");
  });

  it("supplier catalogue payload hash sorts mixed keys with localeCompare and writes bigints as strings", () => {
    const payload = { b: 1, B: 2n, a_1: [3n, { Z: true, y: null }], a10: "x", a2: {}, _u: "u", "1": 0 };
    // Canonical form: {"1":0,"_u":"u","a_1":["3",{"y":null,"Z":true}],"a10":"x","a2":{},"b":1,"B":"2"}
    expect(hashOf(payload)).toBe("ccf5ac798bc4b2765eae2ca57b8286800a208b2b743492d73be950dc03237d7c");
    expect(hashOf({ "1": 0, B: "2", b: 1, a2: {}, a10: "x", a_1: ["3", { y: null, Z: true }], _u: "u" })).toBe(hashOf(payload));
  });

  it("the shared canonicalJson is what both stored hashes are built on", () => {
    const payload = { b: 1, B: 2n, a_1: [3n, { Z: true, y: null }], a10: "x", a2: {}, _u: "u", "1": 0 };
    expect(canonicalJson(payload)).toBe('{"1":0,"_u":"u","a_1":["3",{"y":null,"Z":true}],"a10":"x","a2":{},"b":1,"B":"2"}');
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    expect(sha(canonicalJson(payload))).toBe(hashOf(payload));
    expect(sha(canonicalJson(offerTermsOf(storedOffer(), storedTour())))).toBe(offerTermsHash(storedOffer(), storedTour()));
  });

  it("tour content hash sorts keys by code unit", () => {
    const content = tourContentFrom({
      name: "Synthetic cruise",
      salesDescription: "Two hours on the creek.",
      termsAndConditions: "",
      videoUrl: null,
      faqList: [{ question: "Is food included?", answer: "Yes", Zeta: 1, alpha_1: "x", a10: true, a2: null }],
      itineraries: [],
      photos: [],
    });
    expect(content.warnings).toEqual([]);
    expect(content.contentHash).toBe("f5f3b2c75502c323ad770e7b9c0d4b53bcf107b059b76c88e962d4ab489f9eea");
    // The same body under the localeCompare order would hash to 4e54f49a…, so the two rules must stay apart.
    expect(content.contentHash).not.toBe("4e54f49a36659670057142b7d4ff69fe6d92ad27ee4890c2036bab0ae6fe55f1");
  });
});
