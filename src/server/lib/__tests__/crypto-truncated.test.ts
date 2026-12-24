import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Encode, decryptFor, decryptSecret, encryptSecret, hashPassword, setKeyRingsForTests, verifyPassword, verifyTotp } from "../crypto";
import { resetEnvCache } from "../env";

/**
 * Batch D (noUncheckedIndexedAccess): stored values with missing parts are
 * refused by an explicit check instead of a TypeError from Buffer.from(undefined),
 * and the TOTP truncation reads the HMAC with readUInt32BE (same code).
 */

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://unit@127.0.0.1:1/none");
  vi.stubEnv("AUTH_JWT_SECRET", "u".repeat(32));
  vi.stubEnv("AUTH_COOKIE_SECRET", "c".repeat(32));
  vi.stubEnv("APP_ENV", "development");
  resetEnvCache();
});

afterEach(() => {
  setKeyRingsForTests(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("decryptSecret with missing parts", () => {
  it.each(["v1", "v1.", "v1.aaaa", "v1.aaaa.bbbb", "", "v2.aaaa.bbbb.cccc"])("refuses %j as an unknown format", (stored) => {
    expect(() => decryptSecret(stored)).toThrow(new Error("Unknown secret format"));
  });

  it("refuses a well-formed value cut after its tag", () => {
    const [v, iv, tag] = encryptSecret("JBSWY3DPEHPK3PXP").split(".");
    expect(() => decryptSecret(`${v}.${iv}.${tag}`)).toThrow(new Error("Unknown secret format"));
  });

  it("still opens a complete value", () => {
    expect(decryptSecret(encryptSecret("JBSWY3DPEHPK3PXP"))).toBe("JBSWY3DPEHPK3PXP");
  });
});

describe("decryptFor with missing parts", () => {
  it.each(["v2", "v2.ticket_codes", "v2.ticket_codes.dev.aaaa.bbbb", "v2.ticket_codes.dev.aaaa.bbbb.cccc.dddd"])("refuses %j", (stored) => {
    expect(() => decryptFor("ticket_codes", stored)).toThrow(new Error("Unknown ciphertext format"));
  });
});

describe("verifyPassword with a truncated hash", () => {
  it("is false for missing parts and true for the full hash", () => {
    const stored = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", stored)).toBe(true);
    const parts = stored.split("$");
    for (let keep = 0; keep < parts.length; keep++) {
      expect(verifyPassword("correct horse battery staple", parts.slice(0, keep).join("$"))).toBe(false);
    }
    expect(verifyPassword("wrong password", stored)).toBe(false);
  });
});

describe("TOTP truncation", () => {
  // RFC 6238 appendix B (SHA-1 seed "12345678901234567890"), last six digits of the eight-digit codes.
  const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));

  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("at %i s the code is %s", (seconds, code) => {
    expect(verifyTotp(secret, code, seconds * 1000)).toBe(true);
  });

  it("refuses a wrong code", () => {
    expect(verifyTotp(secret, "000000", 59_000)).toBe(false);
  });
});
