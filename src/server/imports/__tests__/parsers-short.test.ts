import { describe, expect, it } from "vitest";
import { isPrivateAddress } from "../fetch";
import { cancellationHoursFromPolicy, normaliseBadges, normaliseTier, parseBool, parseCsv, parseFaqs } from "../parsers";

/**
 * Batch D (noUncheckedIndexedAccess): the import parsers check each row,
 * cell and regex group they read. Empty files, title rows above the header
 * and short rows read exactly as before.
 */

describe("parseCsv header row and short rows", () => {
  it("an empty or blank file has no header and no rows", () => {
    expect(parseCsv("")).toEqual({ headers: [], rows: [], notes: [] });
    expect(parseCsv("\n\n,,\n")).toEqual({ headers: [], rows: [], notes: [] });
  });

  it("a header with no rows", () => {
    expect(parseCsv("Name,Category,Price (AED)\n")).toMatchObject({ headers: ["Name", "Category", "Price (AED)"], rows: [] });
  });

  it("skips a title row and pads short rows to the header", () => {
    const t = parseCsv("OUTLYY activity import\nName,Category,Price (AED)\nX\nY,desert-safari\n");
    expect(t.headers).toEqual(["Name", "Category", "Price (AED)"]);
    expect(t.rows).toEqual([
      ["X", "", ""],
      ["Y", "desert-safari", ""],
    ]);
    expect(t.notes?.[0]).toBe("Skipped 1 row above the header row (first: “OUTLYY activity import”).");
  });
});

describe("cell readers with short input", () => {
  it("parseBool", () => {
    expect(parseBool("")).toEqual({ rest: "" });
    expect(parseBool("maybe later")).toEqual({ rest: "maybe later" });
  });

  it("parseFaqs needs a question and an answer", () => {
    expect(parseFaqs("no separator here")).toBeUndefined();
    expect(parseFaqs("Is it safe? A: Yes")).toEqual([{ q: "Is it safe?", a: "Yes" }]);
  });

  it("cancellationHoursFromPolicy", () => {
    expect(cancellationHoursFromPolicy("")).toBeUndefined();
    expect(cancellationHoursFromPolicy("Free cancellation up to 48 hours before")).toBe(48);
    expect(cancellationHoursFromPolicy("Cancel 2 days ahead")).toBe(48);
  });

  it("normaliseTier", () => {
    expect(normaliseTier("")).toBeUndefined();
    expect(normaliseTier("Tier b")).toBe("B");
  });

  it("normaliseBadges", () => {
    expect(normaliseBadges("")).toEqual({});
    expect(normaliseBadges("Editor pick")).toEqual({ editorPick: true });
  });
});

describe("isPrivateAddress reads every group it checks", () => {
  it.each([
    ["10.1.2.3", true],
    ["8.8.8.8", false],
    ["::", true],
    ["::1", true],
    ["::ffff:10.0.0.1", true],
    ["::ffff:8.8.8.8", false],
    ["2002:0a00:0001::", true],
    ["2606:4700::1111", false],
    ["1:2:3:4:5:6:7", true],
    ["not an address", true],
  ])("%s → %s", (address, expected) => {
    expect(isPrivateAddress(address)).toBe(expected);
  });
});
