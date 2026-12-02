import "server-only";
import { createHash } from "node:crypto";

/**
 * SHA-256 as lowercase hex: the one implementation for the server. No env, no
 * other import, so modules that must not load `lib/crypto` (and with it the
 * env) can use it too. `lib/crypto.ts` and `auth/google-oauth.ts` re-export it.
 * A Buffer is a Uint8Array, so both are accepted as bytes.
 */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}
