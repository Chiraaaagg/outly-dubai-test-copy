import { describe, expect, it } from "vitest";
import { sha256Hex as googleSha256Hex } from "../../auth/google-oauth";
import { sha256Hex as cryptoSha256Hex } from "../crypto";
import { sha256Hex } from "../hash";

/** One SHA-256 hex for the server (quality batch E): known vectors for text and bytes, and the re-exports are the same function. */

describe("sha256Hex", () => {
  it("matches the FIPS 180-2 vectors for text", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("hashes a Buffer and a Uint8Array of the same bytes alike, and as the bytes, not their text", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe(sha256Hex("abc"));
    expect(sha256Hex(new Uint8Array([0x61, 0x62, 0x63]))).toBe(sha256Hex("abc"));
    expect(sha256Hex(new Uint8Array([0x00, 0xff, 0x80]))).toBe("f742b965f156c10374bc23aea96e3a8aff8facd6fc079defeaa30219ad86f211");
    expect(sha256Hex(Buffer.from([0x00, 0xff, 0x80]))).toBe(sha256Hex(new Uint8Array([0x00, 0xff, 0x80])));
  });

  it("lib/crypto and the Google sign-in module re-export the same function", () => {
    expect(cryptoSha256Hex).toBe(sha256Hex);
    expect(googleSha256Hex).toBe(sha256Hex);
  });
});
