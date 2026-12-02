/**
 * Canonical JSON for the stored supplier hashes: the offer-terms hash
 * (`approved_offer_hash`, traveldesk.offer-terms.ts) and the catalogue
 * payload hash and JSON copies (supplier-catalog.service.ts).
 *
 * Object keys are sorted with `localeCompare`; bigints are written as decimal
 * strings. Changing either rule changes every stored hash, so the golden
 * digests in suppliers/__tests__/canonical-hash.golden.test.ts pin it.
 *
 * Not for tour content: traveldesk.content.ts sorts keys by code unit and has
 * its own function, and its stored `contentHash` depends on that order.
 *
 * Pure: no env, db or logger.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (typeof v === "bigint") return v.toString();
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
    }
    return v;
  });
}
