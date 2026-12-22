import { describe, expect, it } from "vitest";
import { halfSetPrivateDocsVar, privateDocsCredentials } from "../store";

/**
 * Audit L13 — the private supplier-docs bucket can take a dedicated S3 key pair
 * so it is isolated from the public listing-photos bucket. When the dedicated
 * pair is unset the store must fall back to the shared SUPPLIER_DOCS_S3_* pair
 * byte-identically (inert until provisioned), and a half-set pair must never
 * produce a mismatched credential.
 */

const SHARED = { SUPPLIER_DOCS_S3_ACCESS_KEY_ID: "shared-id", SUPPLIER_DOCS_S3_SECRET_ACCESS_KEY: "shared-secret" };

describe("privateDocsCredentials (L13)", () => {
  it("falls back to the shared pair when the dedicated pair is unset (inert default)", () => {
    expect(privateDocsCredentials(SHARED)).toEqual({ accessKeyId: "shared-id", secretAccessKey: "shared-secret", dedicated: false });
  });

  it("uses the dedicated pair when both dedicated vars are set", () => {
    const r = privateDocsCredentials({ ...SHARED, S3_PRIVATE_DOCS_ACCESS_KEY_ID: "priv-id", S3_PRIVATE_DOCS_SECRET_ACCESS_KEY: "priv-secret" });
    expect(r).toEqual({ accessKeyId: "priv-id", secretAccessKey: "priv-secret", dedicated: true });
  });

  it("ignores a half-configured dedicated pair and keeps the shared pair (no mismatch)", () => {
    expect(privateDocsCredentials({ ...SHARED, S3_PRIVATE_DOCS_ACCESS_KEY_ID: "priv-id" })).toEqual({ accessKeyId: "shared-id", secretAccessKey: "shared-secret", dedicated: false });
    expect(privateDocsCredentials({ ...SHARED, S3_PRIVATE_DOCS_SECRET_ACCESS_KEY: "priv-secret" })).toEqual({ accessKeyId: "shared-id", secretAccessKey: "shared-secret", dedicated: false });
  });

  it("yields undefined credentials when nothing is configured", () => {
    expect(privateDocsCredentials({})).toEqual({ accessKeyId: undefined, secretAccessKey: undefined, dedicated: false });
  });
});

describe("halfSetPrivateDocsVar (L13 one-time warning)", () => {
  it("names the one variable set without its partner, and only names", () => {
    expect(halfSetPrivateDocsVar({ S3_PRIVATE_DOCS_ACCESS_KEY_ID: "priv-id" })).toEqual({ set: "S3_PRIVATE_DOCS_ACCESS_KEY_ID", missing: "S3_PRIVATE_DOCS_SECRET_ACCESS_KEY" });
    const r = halfSetPrivateDocsVar({ S3_PRIVATE_DOCS_SECRET_ACCESS_KEY: "priv-secret" });
    expect(r).toEqual({ set: "S3_PRIVATE_DOCS_SECRET_ACCESS_KEY", missing: "S3_PRIVATE_DOCS_ACCESS_KEY_ID" });
    expect(JSON.stringify(r)).not.toContain("priv-secret");
  });

  it("is null when both or neither are set", () => {
    expect(halfSetPrivateDocsVar({})).toBeNull();
    expect(halfSetPrivateDocsVar({ S3_PRIVATE_DOCS_ACCESS_KEY_ID: "priv-id", S3_PRIVATE_DOCS_SECRET_ACCESS_KEY: "priv-secret" })).toBeNull();
  });
});
