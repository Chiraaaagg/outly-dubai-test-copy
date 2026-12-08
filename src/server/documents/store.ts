import "server-only";
import { env } from "../lib/env";
import { log } from "../lib/logger";
import type { DocumentStore } from "./contracts";
import { MemoryDocumentStore } from "./memory-store";
import { SupabaseS3DocumentStore } from "./supabase-s3-store";

/**
 * The configured document store (`SUPPLIER_DOCS_STORE`), or null when none is
 * configured: documents then stay pending and nothing is served. Server only;
 * the credentials never leave this process and no method returns a URL.
 */

let override: DocumentStore | null | undefined;

/**
 * The memory store (development and tests only) lives on `globalThis`, not in
 * this module: `next dev` bundles each route separately, so a module-level
 * instance gave every route its own empty store, and a voucher stored by one
 * job route was "object_missing" to the documents route and was quarantined.
 */
const MEMORY_KEY = Symbol.for("outly.documents.memoryStore");
type MemoryHolder = { [MEMORY_KEY]?: MemoryDocumentStore };

function memoryStore(): MemoryDocumentStore {
  const holder = globalThis as MemoryHolder;
  holder[MEMORY_KEY] ??= new MemoryDocumentStore();
  return holder[MEMORY_KEY];
}

export function setDocumentStoreForTests(store: DocumentStore | null | undefined) {
  override = store;
}

export function getDocumentStore(): DocumentStore | null {
  if (override !== undefined) return override;
  const e = env();
  if (e.SUPPLIER_DOCS_STORE === "memory") {
    if (e.isProduction) return null;
    return memoryStore();
  }
  if (e.SUPPLIER_DOCS_STORE === "supabase_s3") {
    const { SUPPLIER_DOCS_S3_ENDPOINT: endpoint, SUPPLIER_DOCS_S3_REGION: region, SUPPLIER_DOCS_BUCKET: bucket } = e;
    // L13: the private-docs bucket uses its own dedicated key pair when one is
    // provisioned, else the shared SUPPLIER_DOCS_S3_* pair (byte-identical).
    warnHalfSetPrivateDocsPairOnce(e);
    const { accessKeyId, secretAccessKey } = privateDocsCredentials(e);
    if (!endpoint || !region || !accessKeyId || !secretAccessKey || !bucket) return null;
    return new SupabaseS3DocumentStore({ endpoint, region, accessKeyId, secretAccessKey, bucket });
  }
  return null;
}

/**
 * L13 (audit): the S3 credentials for the PRIVATE supplier-documents bucket.
 *
 * Today one key pair serves both the private-docs bucket (here) and the public
 * listing-photos bucket (src/server/imports/photo-store.ts). This lets the
 * owner isolate the two: when BOTH `S3_PRIVATE_DOCS_ACCESS_KEY_ID` and
 * `S3_PRIVATE_DOCS_SECRET_ACCESS_KEY` are set, the private-docs store uses that
 * dedicated, bucket-scoped pair; otherwise it falls back to the shared
 * `SUPPLIER_DOCS_S3_*` pair so an unprovisioned deploy behaves exactly as
 * before. The pair is taken atomically (never a dedicated id with a shared
 * secret, or vice versa) so a half-configured env can never mint a mismatched
 * credential. Setting the dedicated pair alone is NOT isolation: the shared
 * SUPPLIER_DOCS_S3_* key still reaches this private-docs bucket at the provider,
 * so a leak of it still exposes private documents. To actually gain isolation
 * the owner must do BOTH, at IAM: (1) provision the new key scoped to ONLY the
 * private-docs bucket and set both vars here, AND (2) restrict the shared
 * SUPPLIER_DOCS_S3_* key so it can reach ONLY the public listing-photos bucket
 * and no longer the private-docs bucket. Step 1 without step 2 gives false
 * isolation.
 *
 * ORDER MATTERS: step 1 must be deployed AND verified (a private document
 * stored and read back through this store on the new key) BEFORE step 2. If the
 * shared key is restricted first, or while the dedicated pair is missing or
 * half-set, this store still signs with the shared key and every private-docs
 * read and write fails. Pure; exported for the unit test.
 */
export function privateDocsCredentials(e: {
  SUPPLIER_DOCS_S3_ACCESS_KEY_ID?: string;
  SUPPLIER_DOCS_S3_SECRET_ACCESS_KEY?: string;
  S3_PRIVATE_DOCS_ACCESS_KEY_ID?: string;
  S3_PRIVATE_DOCS_SECRET_ACCESS_KEY?: string;
}): { accessKeyId: string | undefined; secretAccessKey: string | undefined; dedicated: boolean } {
  const dedicated = Boolean(e.S3_PRIVATE_DOCS_ACCESS_KEY_ID && e.S3_PRIVATE_DOCS_SECRET_ACCESS_KEY);
  return dedicated
    ? { accessKeyId: e.S3_PRIVATE_DOCS_ACCESS_KEY_ID, secretAccessKey: e.S3_PRIVATE_DOCS_SECRET_ACCESS_KEY, dedicated }
    : { accessKeyId: e.SUPPLIER_DOCS_S3_ACCESS_KEY_ID, secretAccessKey: e.SUPPLIER_DOCS_S3_SECRET_ACCESS_KEY, dedicated };
}

/**
 * L13: the name of the one dedicated private-docs variable that is set while
 * its partner is not, or null when both or neither are set. A half-set pair is
 * ignored (privateDocsCredentials falls back to the shared key), which is safe
 * but almost certainly not what the owner meant, so it is worth a warning.
 * Returns variable NAMES only, never values. Pure; exported for the unit test.
 */
export function halfSetPrivateDocsVar(e: { S3_PRIVATE_DOCS_ACCESS_KEY_ID?: string; S3_PRIVATE_DOCS_SECRET_ACCESS_KEY?: string }): {
  set: "S3_PRIVATE_DOCS_ACCESS_KEY_ID" | "S3_PRIVATE_DOCS_SECRET_ACCESS_KEY";
  missing: "S3_PRIVATE_DOCS_ACCESS_KEY_ID" | "S3_PRIVATE_DOCS_SECRET_ACCESS_KEY";
} | null {
  const hasId = Boolean(e.S3_PRIVATE_DOCS_ACCESS_KEY_ID);
  const hasSecret = Boolean(e.S3_PRIVATE_DOCS_SECRET_ACCESS_KEY);
  if (hasId === hasSecret) return null;
  return hasId
    ? { set: "S3_PRIVATE_DOCS_ACCESS_KEY_ID", missing: "S3_PRIVATE_DOCS_SECRET_ACCESS_KEY" }
    : { set: "S3_PRIVATE_DOCS_SECRET_ACCESS_KEY", missing: "S3_PRIVATE_DOCS_ACCESS_KEY_ID" };
}

let halfSetWarned = false;

/** Warn once per process about a half-set dedicated pair. Logs variable names only, never a value. */
function warnHalfSetPrivateDocsPairOnce(e: { S3_PRIVATE_DOCS_ACCESS_KEY_ID?: string; S3_PRIVATE_DOCS_SECRET_ACCESS_KEY?: string }): void {
  if (halfSetWarned) return;
  const half = halfSetPrivateDocsVar(e);
  if (!half) return;
  halfSetWarned = true;
  log.warn("documents.private_docs_key_half_set", {
    set: half.set,
    missing: half.missing,
    effect: "dedicated pair ignored; the private-docs store keeps using the shared SUPPLIER_DOCS_S3_* key",
  });
}

/** `<environment>/<32 hex>` (OBJECT_KEY in contracts.ts). */
export function storageEnvironment(): "test" | "production" | "development" {
  const e = env();
  return e.isProduction ? "production" : e.NODE_ENV === "test" ? "test" : "development";
}
