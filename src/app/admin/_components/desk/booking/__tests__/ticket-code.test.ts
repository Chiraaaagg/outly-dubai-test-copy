import { PDFDocument } from "@cantoo/pdf-lib";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDecoderReady } from "@/server/documents/generated/entry/code-decoder";
import { imagePixels, padAndScale } from "@/server/documents/generated/entry/image-pixels";
import { imageDraws } from "@/server/documents/generated/entry/pdf-walk";
import { syntheticSupplierPdf } from "@/server/documents/generated/specimen/synthetic-supplier";

/**
 * The entry code on a ticket the Desk hands over (doc 31 §2.18 "QR codes"): "Download PDF" asks
 * the document route, "Print ticket" fetches the same route and opens the file from memory. The
 * gate reads what comes out at the end, so both files are read back with a barcode reader and
 * compared with the codes the supplier's file was made with. Synthetic file and codes.
 */

const ORDER = "0190a000-0000-7000-8000-000000000001";
const DOCUMENT = "0190a000-0000-7000-8000-000000000002";
const HREF = `/api/tickets/documents/${DOCUMENT}`;
const CODES = ["ZZ-SPECIMEN-1", "ZZ-SPECIMEN-2"];

const h = vi.hoisted(() => ({ readServable: vi.fn() }));
vi.mock("@/server/lib/guards", () => ({ publicRateLimit: async () => {}, RATE: { publicSearch: { limit: 1, windowSeconds: 1 } } }));
vi.mock("@/server/lib/rate-limit", () => ({ enforceRateLimit: async () => {} }));
vi.mock("@/server/lib/audit", () => ({ audit: async () => {} }));
vi.mock("@/server/services/capability.service", () => ({
  ticketAccess: {
    documentOwner: async () => ({ order: { id: ORDER, reference: "OUT-TEST-1" }, customerVisible: true }),
    authorize: async () => ({ kind: "staff", ownFile: true, actor: { type: "agent", id: "me" } }),
  },
}));
vi.mock("@/server/services/document.service", () => ({ documentService: { readServable: h.readServable } }));

const { GET } = await import("@/app/api/tickets/documents/[id]/route");
const { openForPrint } = await import("../open-ticket");

/** What the browser gets from the address behind both buttons. */
const answer = (href: string) => GET(new NextRequest(new URL(href, "http://localhost:3000")), { params: Promise.resolve({ id: href.split("/").at(-1)! }) });

/** Every code printed on the file, in page order. */
async function codesOn(bytes: Uint8Array): Promise<string[]> {
  await assertDecoderReady();
  const { readBarcodes } = await import("zxing-wasm/reader");
  const doc = await PDFDocument.load(bytes);
  const found: string[] = [];
  for (const draw of imageDraws(doc)) {
    const pixels = imagePixels(doc.context, draw.stream!);
    if (!pixels.ok) throw new Error(`unreadable image on the test file: ${pixels.reason}`);
    const image = padAndScale(pixels.image);
    found.push(...(await readBarcodes({ ...image, colorSpace: "srgb" } as unknown as ImageData, { formats: ["QRCode"] })).filter((r) => r.isValid).map((r) => r.text));
  }
  return found;
}

let ticket: Uint8Array;

beforeEach(async () => {
  ticket = await syntheticSupplierPdf({ layout: [1, 1], prefix: "ZZ-SPECIMEN" });
  h.readServable.mockReset().mockResolvedValue({ kind: "ok", bytes: ticket, contentType: "application/pdf", document: { id: DOCUMENT, orderId: ORDER, orderItemId: ORDER, kind: "tickets_pdf", version: 1 } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the entry code on the ticket", () => {
  it("is the supplier's own on the downloaded file", async () => {
    const res = await answer(HREF);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(await codesOn(bytes)).toEqual(CODES);
    expect(Buffer.compare(bytes, ticket)).toBe(0);
  }, 60_000);

  it("is the supplier's own on the file opened for print", async () => {
    const tab = { location: { href: "" }, close: vi.fn() };
    const shown: Blob[] = [];
    vi.stubGlobal("window", { open: () => tab, setTimeout: () => 0 });
    vi.stubGlobal("fetch", async (href: string) => answer(href));
    vi.spyOn(URL, "createObjectURL").mockImplementation((file) => {
      shown.push(file as Blob);
      return "blob:zz-ticket";
    });

    expect(await openForPrint(HREF)).toEqual({ ok: true, data: undefined });
    // The tab the client's ticket is printed from shows this file and no other.
    expect(tab.location.href).toBe("blob:zz-ticket");
    expect(shown.map((file) => file.type)).toEqual(["application/pdf"]);
    expect(await codesOn(new Uint8Array(await shown[0].arrayBuffer()))).toEqual(CODES);
  }, 60_000);
});
