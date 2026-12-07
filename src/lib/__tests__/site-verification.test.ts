import { describe, expect, it } from "vitest";
import { googleSiteVerification, siteVerificationMetadata } from "../site-verification";

/**
 * Search Console HTML-tag fallback (analytics batch O6): the root layout adds
 * `verification.google` only for a well-formed token, and omits the key
 * otherwise, so an unset or malformed env var never renders an empty or
 * hostile meta tag.
 */

const TOKEN = ["synthTok", "en_0123-abcXYZ"].join("");

describe("googleSiteVerification", () => {
  it("accepts a well-formed token, trimmed", () => {
    expect(googleSiteVerification(TOKEN)).toBe(TOKEN);
    expect(googleSiteVerification(`  ${TOKEN}\n`)).toBe(TOKEN);
  });

  it.each([[undefined], [""], ["   "], ["short_tok"], ["a".repeat(101)], ['abc"><script>x'], ["has space in token"], ["tok.en.with.dots"]])(
    "treats %j as unset",
    (v) => {
      expect(googleSiteVerification(v)).toBeUndefined();
    },
  );

  it("accepts the length bounds 10 and 100", () => {
    expect(googleSiteVerification("a".repeat(10))).toBe("a".repeat(10));
    expect(googleSiteVerification("a".repeat(100))).toBe("a".repeat(100));
  });
});

describe("siteVerificationMetadata", () => {
  it("returns the verification key for a valid token", () => {
    expect(siteVerificationMetadata(TOKEN)).toEqual({ verification: { google: TOKEN } });
  });

  it("omits the key entirely when unset or invalid", () => {
    expect(siteVerificationMetadata(undefined)).toEqual({});
    expect("verification" in siteVerificationMetadata("bad token")).toBe(false);
  });
});
