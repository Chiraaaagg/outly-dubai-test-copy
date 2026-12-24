import { describe, expect, it } from "vitest";
import { parseIdempotencyKey } from "../port";
import { decodePricingKey, rathinFareToMinor } from "../rathin/rathin.codec";
import { cleanSlugOf } from "../traveldesk/clean-address";
import { parseClassKey } from "../traveldesk/traveldesk.capability";
import { datePart } from "../traveldesk/traveldesk.codec";
import { slotRulesFor } from "../traveldesk/traveldesk.quote";
import { describe as describeTour, optionNames } from "../traveldesk/traveldesk.text-rules";

/**
 * Batch D (noUncheckedIndexedAccess): supplier parsing now checks every part
 * it reads. Short and empty supplier values give the same answers as before:
 * null, an empty result or the documented error, never a TypeError.
 */

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("short and empty supplier input", () => {
  it("parseIdempotencyKey", () => {
    expect(parseIdempotencyKey("order:o1:item:i1")).toEqual({ orderId: "o1", orderItemId: "i1" });
    for (const key of ["", "order:", "order:o1", "order:o1:item:", "order::item:i1"]) expect(parseIdempotencyKey(key)).toBeNull();
  });

  it("decodePricingKey needs six parts", () => {
    expect(decodePricingKey(b64("1@2@AED10@1@0"))).toBeNull();
    expect(decodePricingKey(b64(""))).toBeNull();
    expect(decodePricingKey(b64("1@2@AED10@1@0@15-10-2026"))).toMatchObject({ parkId: "1", travelDate: "15-10-2026", timeSlot: null });
  });

  it("rathinFareToMinor refuses empty fares", () => {
    expect(() => rathinFareToMinor("")).toThrow("rathinFareToMinor: unparseable fare");
    expect(() => rathinFareToMinor("-")).toThrow("rathinFareToMinor: unparseable fare");
    expect(rathinFareToMinor("12")).toBe(1200n);
  });

  it("parseClassKey needs five parts", () => {
    for (const key of ["", "live", "live.listed_start", "live.listed_start.self_arrival.internal"]) expect(parseClassKey(key)).toBeNull();
  });

  it("cleanSlugOf", () => {
    expect(cleanSlugOf("")).toBeNull();
    expect(cleanSlugOf("ab-2")).toBeNull();
    expect(cleanSlugOf("abc-2")).toBe("abc");
  });

  it("datePart", () => {
    expect(datePart("")).toBeNull();
    expect(datePart("2026-10")).toBeNull();
    expect(datePart("2026-10-15T00:00:00")).toBe("2026-10-15");
  });

  it("slotRulesFor with no stored slots", () => {
    expect(slotRulesFor([], 1, 600)).toBeNull();
  });

  it("tour text with nothing in it", () => {
    expect(describeTour("", "")).toMatchObject({ subtitle: "", inclusions: [], exclusions: [] });
    expect(optionNames([])).toEqual([]);
  });
});
