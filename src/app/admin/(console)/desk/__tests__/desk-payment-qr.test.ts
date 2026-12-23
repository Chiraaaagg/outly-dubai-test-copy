import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkPayment, NOW, qrPayment, viewOf } from "@/app/admin/_components/desk/booking/__tests__/_view";
import { assertDecoderReady } from "@/server/documents/generated/entry/code-decoder";
import type { DeskPayment } from "@/server/staffdesk/contracts";

/**
 * The payment QR code on the booking page (doc 31 §2.18 "QR codes"): the page is rendered, its
 * drawing is painted to pixels the way a browser paints it, and a barcode reader must read
 * exactly the address of the payment page. One wrong character sends the client's phone to a
 * page that is not theirs, or to none. Synthetic address and client.
 */

const viewed = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/desk" }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, prefetch: _p, ...rest }: { href: string; children?: unknown; prefetch?: unknown } & Record<string, unknown>) => createElement("a", { href, ...rest }, children as never),
  };
});
vi.mock("@/app/admin/_lib/guard", () => ({ requirePage: async () => ({ actor: { type: "agent", id: "me", roles: [], permissions: new Set(["desk.use"]) } }) }));
vi.mock("@/server/lib/env", () => ({ env: () => ({ STAFF_DESK_ENABLED: true }) }));
vi.mock("@/server/staffdesk/desk-actor", () => ({ deskActorFrom: () => ({ id: "me" }) }));
vi.mock("@/server/staffdesk/desk-status.service", () => ({ deskStatusService: { view: viewed } }));
vi.mock("@/app/admin/_actions/desk", () => {
  const names = [
    "approve", "cancelLink", "cancelPayment", "changeTicketEmail", "checkEmailCode", "checkPrice", "colleagues", "createBooking", "deskStatus", "getOffer", "giveTicketMyself", "handOver", "linkCopied", "moveToManual",
    "pickupHotels", "refreshForApproval", "replaceLink", "requestApproval", "resendTicket", "reviewChange", "searchOffers", "sendEmailCode", "sendPaymentLink", "startTimes", "takePayment", "ticketChatOpened",
    "updateClient", "updateDraft", "useEmail", "withdrawApproval",
  ];
  return Object.fromEntries(names.map((name) => [name, vi.fn()]));
});

const { default: DeskBookingPage } = await import("../[inquiryId]/page");

/** The length and the characters of a real payment page address: a session id, then a long encoded fragment. */
const ADDRESS = `https://checkout.example.test/c/pay/cs_test_${"zZ09aB".repeat(10)}#${"fidkdWxOYHwnPyd1blpxYHZxWjA0%2F3D%3Fx%2Bz".repeat(8)}`;

async function page(payment: DeskPayment): Promise<string> {
  viewed.mockResolvedValue(viewOf("awaiting", { payment }));
  return renderToStaticMarkup(await DeskBookingPage({ params: Promise.resolve({ inquiryId: "11111111-1111-4111-8111-111111111111" }) }));
}

const drawingsIn = (html: string) => html.match(/<svg[^>]*data-slot="qr-code"[\s\S]*?<\/svg>/g) ?? [];

/** Paints the drawing: the background colour, then every module of the path in its own colour. */
function pixelsOf(svg: string, scale = 4) {
  const [, width, height] = svg.match(/viewBox="0 0 (\d+) (\d+)"/)!.map(Number);
  const colour = (tag: string) => {
    const hex = svg.match(new RegExp(`<${tag}[^>]*fill="#([0-9a-f]{6})"`))![1];
    return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  };
  const data = new Uint8ClampedArray(width * height * scale * scale * 4);
  const fill = (x: number, y: number, w: number, h: number, rgb: number[]) => {
    for (let row = y * scale; row < (y + h) * scale; row++) for (let col = x * scale; col < (x + w) * scale; col++) data.set([...rgb, 255], (row * width * scale + col) * 4);
  };
  fill(0, 0, width, height, colour("rect"));
  const path = svg.match(/<path[^>]* d="([^"]*)"/)![1];
  const modules = [...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)];
  // Any other command in the path would be skipped here, and the test would judge a drawing nobody sees.
  expect(modules.map((m) => m[0]).join("")).toBe(path);
  for (const [, x, y] of modules) fill(Number(x), Number(y), 1, 1, colour("path"));
  return { width: width * scale, height: height * scale, data, colorSpace: "srgb" } as unknown as ImageData;
}

async function read(svg: string): Promise<string[]> {
  // Loads the reader's WebAssembly from the installed package, never from a network address.
  await assertDecoderReady();
  const { readBarcodes } = await import("zxing-wasm/reader");
  // Dark on light only: not every phone reads an inverted code.
  return (await readBarcodes(pixelsOf(svg), { formats: ["QRCode"], tryInvert: false })).filter((r) => r.isValid).map((r) => r.text);
}

beforeEach(() => {
  viewed.mockReset();
  // The page reads the clock: inside the 30 minutes of the synthetic payment.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the payment QR code on the booking page", () => {
  it.each([
    ["short", "https://pay.example.test/session"],
    ["as long as a real one", ADDRESS],
  ])("reads as exactly the payment page's address: %s", async (_label, url) => {
    const drawings = drawingsIn(await page(qrPayment({ url })));
    expect(drawings).toHaveLength(1);
    expect(await read(drawings[0]!)).toEqual([url]);
  }, 60_000);

  it("is drawn for an open QR payment only: not for a link, and not once the address is gone", async () => {
    expect(drawingsIn(await page(linkPayment()))).toEqual([]);
    expect(drawingsIn(await page(qrPayment({ url: null })))).toEqual([]);
  });
});
