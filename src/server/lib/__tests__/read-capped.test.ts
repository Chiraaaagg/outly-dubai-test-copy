import { describe, expect, it } from "vitest";
import { declaredAsDigits, declaredAsFiniteNumber, declaredAsNumber, readCapped } from "../read-capped";

/** The shared capped body read (quality batch E). Every response is built in memory; nothing touches the network. */

function stream(chunks: Uint8Array[], opts: { hang?: boolean; error?: boolean; onCancel?: () => void } = {}): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(chunks[i++]);
      else if (opts.error) controller.error(new TypeError("terminated"));
      else if (!opts.hang) controller.close();
    },
    cancel() {
      opts.onCancel?.();
    },
  });
}

const bytes = (n: number) => new Uint8Array(n).fill(0x61);

describe("readCapped", () => {
  it("joins the chunks of a body under the cap", async () => {
    const res = new Response(stream([bytes(3), bytes(4)]));
    const read = await readCapped(res, 10);
    expect(read).toEqual({ ok: true, bytes: bytes(7) });
  });

  it("accepts exactly the cap and refuses one byte over, cancelling the stream", async () => {
    expect(await readCapped(new Response(stream([bytes(6), bytes(4)])), 10)).toMatchObject({ ok: true });
    let cancelled = false;
    const over = await readCapped(new Response(stream([bytes(6), bytes(5)], { onCancel: () => (cancelled = true) })), 10);
    expect(over).toEqual({ ok: false, reason: "too_large" });
    expect(cancelled).toBe(true);
  });

  it("refuses a declared length over the cap before reading, and cancels the body", async () => {
    let cancelled = false;
    const res = new Response(stream([], { hang: true, onCancel: () => (cancelled = true) }), { headers: { "content-length": "11" } });
    expect(await readCapped(res, 10, { declaredLength: declaredAsNumber })).toEqual({ ok: false, reason: "too_large" });
    expect(cancelled).toBe(true);
  });

  it("ignores the declared length without a parser, and when it understates the body", async () => {
    expect(await readCapped(new Response(stream([bytes(3)]), { headers: { "content-length": "999" } }), 10)).toMatchObject({ ok: true });
    const lying = new Response(stream([bytes(8), bytes(8)]), { headers: { "content-length": "4" } });
    expect(await readCapped(lying, 10, { declaredLength: declaredAsNumber })).toEqual({ ok: false, reason: "too_large" });
  });

  it("reads a response without a body as empty", async () => {
    expect(await readCapped(new Response(null), 10)).toEqual({ ok: true, bytes: new Uint8Array(0) });
  });

  it("rethrows a read error as is without a signal", async () => {
    await expect(readCapped(new Response(stream([bytes(2)], { error: true })), 10)).rejects.toThrow("terminated");
  });

  it("with a signal, a stalled read rejects with AbortError when it fires and the reader is cancelled", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const res = new Response(stream([bytes(2)], { hang: true, onCancel: () => (cancelled = true) }));
    const pending = readCapped(res, 10, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    const error = await pending.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error instanceof DOMException && error.name === "AbortError").toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelled).toBe(true);
  });
});

describe("declared length parsers (one per caller, kept exactly)", () => {
  it.each<[string | null, number | null, number | null, number | null]>([
    // header, finite number (TravelDesk), number (Google export), digits (photo copy)
    [null, 0, null, null],
    ["", 0, null, null],
    ["  ", 0, null, null],
    ["10", 10, 10, 10],
    [" 10 ", 10, 10, null],
    ["1e3", 1000, 1000, null],
    ["Infinity", null, Infinity, null],
    ["lots", null, NaN, null],
  ])("%j", (header, finite, number, digits) => {
    expect(declaredAsFiniteNumber(header)).toBe(finite);
    expect(declaredAsNumber(header)).toBe(number);
    expect(declaredAsDigits(header)).toBe(digits);
  });
});
