/**
 * Read a fetch `Response` body into memory with a byte ceiling that holds
 * whatever `Content-Length` says or omits (quality batch E). The one read
 * loop behind the TravelDesk client (suppliers/traveldesk/traveldesk.http.ts),
 * the Google export fetch (imports/fetch.ts) and the photo copy
 * (imports/photo-copy.ts); each keeps a local wrapper with its own signature
 * and error.
 *
 *  - A declared length over the cap is refused before reading, and the body
 *    is cancelled. How the header is read differs per caller and is kept
 *    exactly: pass one of the `declared*` parsers below, or none to skip the
 *    check.
 *  - The streamed bytes are counted; one byte over the cap cancels the stream
 *    and refuses. Exactly the cap is accepted.
 *  - A response without a body reads as empty.
 *  - With `signal`, each read also rejects (AbortError) once the signal fires,
 *    for a stream that ignores it; the reader is then cancelled and the error
 *    rethrown. Without it, a read error is rethrown as is.
 *
 * Pure: no env, no other import.
 */

export type ReadCappedResult = { ok: true; bytes: Uint8Array } | { ok: false; reason: "too_large" };

/** The declared length from a `Content-Length` value, or null to ignore the header. */
export type DeclaredLengthParser = (header: string | null) => number | null;

/** Any finite `Number(...)` of the header; a missing or empty header reads as 0 (TravelDesk). */
export const declaredAsFiniteNumber: DeclaredLengthParser = (header) => {
  const n = Number(header ?? "");
  return Number.isFinite(n) ? n : null;
};

/** `Number(...)` of a present, non-blank header, so "1e9" and "Infinity" count; NaN is never over the cap (Google export). */
export const declaredAsNumber: DeclaredLengthParser = (header) => (header !== null && header.trim() !== "" ? Number(header) : null);

/** Plain decimal digits only; "1e9" or " 10" is ignored and the streamed cap applies (photo copy). */
export const declaredAsDigits: DeclaredLengthParser = (header) => (header && /^\d+$/.test(header) ? Number(header) : null);

export interface ReadCappedOptions {
  declaredLength?: DeclaredLengthParser;
  signal?: AbortSignal;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("The operation was aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export async function readCapped(res: Response, maxBytes: number, opts: ReadCappedOptions = {}): Promise<ReadCappedResult> {
  if (opts.declaredLength) {
    const declared = opts.declaredLength(res.headers.get("content-length"));
    if (declared !== null && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, reason: "too_large" };
    }
  }
  if (!res.body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    if (opts.signal) {
      try {
        step = await abortable(reader.read(), opts.signal);
      } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
      }
    } else {
      step = await reader.read();
    }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { ok: false, reason: "too_large" };
    }
    chunks.push(step.value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, bytes: out };
}
