import { describe, expect, it } from "vitest";
import {
  cleanSlugs,
  isListingSlug,
  notYetSaved,
  parseSharedItems,
  resolveSharedList,
  SHARED_LIST_MAX,
  sharedListHref,
  sharedListUrl,
} from "@/lib/saved-share";

/**
 * The shareable saved list (plan 11, package B7-3; owner decision D-14): the
 * link carries listing slugs only, capped, and is read back as untrusted.
 */

describe("sharedListHref and sharedListUrl", () => {
  it("puts the slugs in one readable items parameter", () => {
    expect(sharedListHref(["desert-safari", "dubai-frame-tickets"])).toBe("/saved?items=desert-safari,dubai-frame-tickets");
  });

  it("is plain /saved for an empty list", () => {
    expect(sharedListHref([])).toBe("/saved");
  });

  it("drops duplicates and anything that is not a slug", () => {
    expect(sharedListHref(["a-b", "a-b", "Bad Slug", "../x", "c"])).toBe("/saved?items=a-b,c");
  });

  it("carries at most SHARED_LIST_MAX listings", () => {
    const many = Array.from({ length: SHARED_LIST_MAX + 10 }, (_, i) => `listing-${i}`);
    const items = sharedListHref(many).split("=")[1].split(",");
    expect(items).toHaveLength(SHARED_LIST_MAX);
    expect(items[0]).toBe("listing-0");
  });

  it("builds the absolute link on the visitor's origin, with no trailing slash doubled", () => {
    expect(sharedListUrl("https://outlyy.example/", ["a"])).toBe("https://outlyy.example/saved?items=a");
  });

  it("carries nothing but slugs: no name, price or contact detail", () => {
    expect(sharedListHref(["burj-khalifa-124-125"])).toMatch(/^\/saved\?items=[a-z0-9,-]+$/);
  });
});

describe("parseSharedItems", () => {
  it("reads a comma list, trimmed, in order", () => {
    expect(parseSharedItems(" desert-safari , dubai-frame-tickets")).toEqual(["desert-safari", "dubai-frame-tickets"]);
  });

  it("is empty for a missing or empty value", () => {
    expect(parseSharedItems(null)).toEqual([]);
    expect(parseSharedItems(undefined)).toEqual([]);
    expect(parseSharedItems("")).toEqual([]);
    expect(parseSharedItems(",,,")).toEqual([]);
  });

  it("ignores markup, paths, upper case and over-long values", () => {
    expect(parseSharedItems("<script>,a/b,UPPER,ok-slug," + "x".repeat(200))).toEqual(["ok-slug"]);
  });

  it("caps the count", () => {
    const raw = Array.from({ length: 100 }, (_, i) => `s${i}`).join(",");
    expect(parseSharedItems(raw)).toHaveLength(SHARED_LIST_MAX);
  });

  it("round-trips what sharedListHref writes", () => {
    const slugs = ["museum-of-the-future", "dubai-aquarium-underwater-zoo"];
    const raw = new URL(`https://x.test${sharedListHref(slugs)}`).searchParams.get("items");
    expect(parseSharedItems(raw)).toEqual(slugs);
  });
});

describe("isListingSlug and cleanSlugs", () => {
  it("accepts catalogue slugs only", () => {
    expect(isListingSlug("burj-khalifa-148-sky")).toBe(true);
    expect(isListingSlug("-lead")).toBe(false);
    expect(isListingSlug("double--hyphen")).toBe(false);
    expect(isListingSlug("")).toBe(false);
  });

  it("keeps first-seen order", () => {
    expect(cleanSlugs(["b", "a", "b"])).toEqual(["b", "a"]);
  });
});

describe("resolveSharedList", () => {
  const catalogue = [{ slug: "a" }, { slug: "b" }, { slug: "c" }];

  it("returns only listings the catalogue has, in the link's order", () => {
    expect(resolveSharedList(["c", "gone", "a"], catalogue)).toEqual([{ slug: "c" }, { slug: "a" }]);
  });

  it("is empty when the catalogue has none of them", () => {
    expect(resolveSharedList(["x"], catalogue)).toEqual([]);
  });
});

describe("notYetSaved", () => {
  it("lists the shared listings not saved on this device, in order", () => {
    expect(notYetSaved(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
  });

  it("is empty when every one is already saved (the sender's own link)", () => {
    expect(notYetSaved(["a", "b"], ["b", "a", "z"])).toEqual([]);
  });
});
