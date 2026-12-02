import { describe, expect, it } from "vitest";
import { isValidReference as clientValid, luhnCheckDigit as clientLuhn } from "@/lib/reference";
import { formatReference, isValidReference as serverValid, luhnCheckDigit as serverLuhn } from "../ids";

/**
 * One Luhn check digit for the server and the pages (quality batch E). The
 * two isValidReference functions stay separate: they agree on everything
 * except internal whitespace, which only the page-side check removes.
 */

describe("reference checks: server and pages", () => {
  it("share one luhnCheckDigit", () => {
    expect(serverLuhn).toBe(clientLuhn);
    expect(serverLuhn("7992739871")).toBe(3);
  });

  const good = formatReference("INQ", 104821);
  const goodOut = formatReference("OUT", 482913n);
  const wrongDigit = `${good.slice(0, -1)}${(Number(good.slice(-1)) + 1) % 10}`;

  it.each<[string, "INQ" | "OUT", boolean]>([
    [good, "INQ", true],
    [goodOut, "OUT", true],
    [good.toLowerCase(), "INQ", true],
    [`  ${good}  `, "INQ", true],
    [wrongDigit, "INQ", false],
    [good, "OUT", false],
    ["INQ-1234", "INQ", false],
    ["INQ-12345678901", "INQ", false],
    ["INQ104821", "INQ", false],
    ["", "INQ", false],
  ])("%j as %s: both say %s", (ref, prefix, valid) => {
    expect(clientValid(ref, prefix)).toBe(valid);
    expect(serverValid(ref, prefix)).toBe(valid);
  });

  it("differ only on internal whitespace: the page check removes it, the server's does not", () => {
    const spaced = good.replace("-", " - ");
    expect(clientValid(spaced, "INQ")).toBe(true);
    expect(serverValid(spaced, "INQ")).toBe(false);
  });
});
