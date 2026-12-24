import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { imagePixels, padAndScale, type PixelResult } from "../entry/image-pixels";
import { tokenizeContent } from "../entry/pdf-walk";

/**
 * Batch D (noUncheckedIndexedAccess): the content tokenizer and the image
 * decoder read bytes through checked helpers. Truncated supplier input still
 * ends in the same answers: no operator, a refusal reason, never a throw.
 */

const enc = (s: string) => new TextEncoder().encode(s);

function ops(content: string): string[] {
  const out: string[] = [];
  tokenizeContent(enc(content), (op, args) => out.push(`${op}/${args.length}`));
  return out;
}

describe("tokenizeContent on truncated content", () => {
  it("reads complete operators as before", () => {
    expect(ops("q 1 0 0 1 0 0 cm Q")).toEqual(["q/0", "cm/6", "Q/0"]);
    expect(ops("1 2 re f [1 2] 0 d")).toEqual(["re/2", "f/0", "d/2"]);
  });

  it.each(["", "(abc", "[1 2", "/Na", "<< /A 1", "<4142"])("%j ends with no operator and no error", (content) => {
    expect(ops(content)).toEqual([]);
  });

  it.each(["BI /W 1 /H 1 ID \u0000\u0001", "BI /W 1 ID xx E", "BI /W 1 ID xx EI"])("an inline image cut short (%j) is still one BI", (content) => {
    expect(ops(content)).toEqual(["BI/0"]);
  });
});

describe("imagePixels on truncated image data", () => {
  const gray = (width: number, height: number, extra: Record<string, unknown> = {}) => ({ Type: "XObject", Subtype: "Image", Width: width, Height: height, ColorSpace: "DeviceGray", BitsPerComponent: 8, ...extra });
  const pixels = (r: PixelResult) => (r.ok ? Array.from(r.image.data) : r);

  it("refuses data shorter than the image", async () => {
    const { context } = await PDFDocument.create();
    expect(imagePixels(context, context.stream(new Uint8Array(10), gray(4, 4)))).toEqual({ ok: false, reason: "short_data" });
  });

  it("refuses predictor rows cut short", async () => {
    const { context } = await PDFDocument.create();
    const stream = context.flateStream(new Uint8Array(7), gray(4, 4, { DecodeParms: { Predictor: 12, Columns: 4 } }));
    expect(imagePixels(context, stream)).toEqual({ ok: false, reason: "predictor" });
  });

  it("decodes complete data as before", async () => {
    const { context } = await PDFDocument.create();
    expect(pixels(imagePixels(context, context.stream(new Uint8Array([0, 255, 128, 64]), gray(2, 2))))).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255, 64, 64, 64, 255]);
    const rgb = context.stream(new Uint8Array([10, 20, 30]), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8 });
    expect(pixels(imagePixels(context, rgb))).toEqual([10, 20, 30, 255]);
    // PNG predictor: row 0 "None", row 1 "Up".
    const predicted = context.flateStream(new Uint8Array([0, 5, 6, 2, 1, 1]), gray(2, 2, { DecodeParms: { Predictor: 12, Columns: 2 } }));
    expect(pixels(imagePixels(context, predicted))).toEqual([5, 5, 5, 255, 6, 6, 6, 255, 6, 6, 6, 255, 7, 7, 7, 255]);
  });
});

describe("padAndScale with short pixel data", () => {
  it("draws a missing source pixel as 0, as before", () => {
    const out = padAndScale({ width: 1, height: 1, data: new Uint8ClampedArray(0) });
    expect([out.width, out.height]).toEqual([144, 144]);
    expect([...new Set(out.data)].sort((a, b) => a - b)).toEqual([0, 255]);
  });

  it("copies a complete pixel", () => {
    const out = padAndScale({ width: 1, height: 1, data: new Uint8ClampedArray([7, 8, 9, 255]) });
    expect([...new Set(out.data)].sort((a, b) => a - b)).toEqual([7, 8, 9, 255]);
  });
});
