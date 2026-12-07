import { describe, expect, it } from "vitest";
import { safeNext } from "../safe-next";

/**
 * Open-redirect guard for the storefront post-sign-in destination (audit B10).
 *
 * The guard's character-class regex once held raw control bytes (NUL, U+001F,
 * DEL) that a reformatter or an editor that strips control characters could
 * silently drop, re-opening the hole. These tests pin the behaviour so the
 * explicit `\u` escapes can never be weakened unnoticed: control characters
 * and absolute / scheme-relative URLs are rejected, valid same-origin paths
 * are kept.
 */

const FALLBACK = "/account";

describe("safeNext", () => {
  it("accepts a valid same-origin path", () => {
    expect(safeNext("/bookings")).toBe("/bookings");
    expect(safeNext("/trips/dubai-123")).toBe("/trips/dubai-123");
    expect(safeNext("/account/settings?tab=profile")).toBe("/account/settings?tab=profile");
    expect(safeNext("/search?q=desert#top")).toBe("/search?q=desert#top");
  });

  it("falls back for empty, missing or over-long input", () => {
    expect(safeNext(null)).toBe(FALLBACK);
    expect(safeNext(undefined)).toBe(FALLBACK);
    expect(safeNext("")).toBe(FALLBACK);
    expect(safeNext(`/${"a".repeat(600)}`)).toBe(FALLBACK);
  });

  it("rejects absolute and scheme-relative URLs", () => {
    expect(safeNext("https://evil.example.com")).toBe(FALLBACK);
    expect(safeNext("http://evil.example.com/path")).toBe(FALLBACK);
    expect(safeNext("//evil.example.com")).toBe(FALLBACK);
    expect(safeNext("javascript://alert(1)")).toBe(FALLBACK);
    expect(safeNext("/\\evil.example.com")).toBe(FALLBACK); // backslash → browser normalises to //
    expect(safeNext("not-a-path")).toBe(FALLBACK);
  });

  it("rejects control characters in the path (the regression the \\u escapes prevent)", () => {
    expect(safeNext("/path\u0000evil")).toBe(FALLBACK); // NUL
    expect(safeNext("/path\u0009evil")).toBe(FALLBACK); // TAB
    expect(safeNext("/path\u000aevil")).toBe(FALLBACK); // LF
    expect(safeNext("/path\u000devil")).toBe(FALLBACK); // CR
    expect(safeNext("/path\u001fevil")).toBe(FALLBACK); // US (end of the control range)
    expect(safeNext("/path\u007fevil")).toBe(FALLBACK); // DEL
    expect(safeNext("/path with space")).toBe(FALLBACK); // whitespace
  });

  it("rejects auth, admin and API landing paths", () => {
    expect(safeNext("/admin")).toBe(FALLBACK);
    expect(safeNext("/admin/dashboard")).toBe(FALLBACK);
    expect(safeNext("/api/orders")).toBe(FALLBACK);
    expect(safeNext("/login")).toBe(FALLBACK);
    expect(safeNext("/signup?next=/x")).toBe(FALLBACK);
    expect(safeNext("/_next/static")).toBe(FALLBACK);
  });

  it("honours a caller-supplied fallback", () => {
    expect(safeNext(null, "/home")).toBe("/home");
    expect(safeNext("https://evil.example.com", "/home")).toBe("/home");
  });
});
