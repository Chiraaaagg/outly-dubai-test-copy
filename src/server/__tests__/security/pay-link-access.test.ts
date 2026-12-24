import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, assertDisposableDb, dbEnabled, params, runId, syntheticPhone } from "../helpers/fixtures";
import { db, forbidNetwork } from "./_mercury-fixtures";
import { randomToken, sha256Hex } from "@/server/lib/crypto";
import { resetEnvCache } from "@/server/lib/env";
import { uuidv7 } from "@/server/lib/ids";
import { emailAdapter } from "@/server/notifications/email.adapter";
import { auditActions, clientName, deskOrder, deskProduct, deskStaff, draftOf, retire, type DeskProduct, type DeskStaff } from "@/server/staffdesk/__tests__/_desk-file-fixtures";
import { linkQuote, switchLinks, testLimits, tokenOf } from "@/server/staffdesk/__tests__/_pay-link-fixtures";

/**
 * The payment link's public routes, through the real handlers and the disposable database
 * (doc 31 §2.18, row "Link privacy"):
 *
 *  - what the page is told holds no name, contact, hotel, cost, staff name or internal id;
 *  - reading a link writes nothing, so a preview robot changes nothing;
 *  - unknown, malformed and cancelled tokens get one identical answer;
 *  - a payment token opens no ticket route, and a ticket token opens no payment page;
 *  - the token is in no log, audit row, stored row or argument of the payment;
 *  - other sites, large bodies and bodies with more than the token are refused;
 *  - the email code goes to the typed address only.
 *
 * The price check and the payment itself are stand-ins: they call the supplier and the
 * payment company. Synthetic people and prices only.
 */

const h = vi.hoisted(() => ({ priceForLink: vi.fn(), commit: vi.fn(), limits: { value: null as unknown } }));
vi.mock("@/server/staffdesk/desk-quote.service", () => ({ deskQuoteService: { priceForLink: h.priceForLink } }));
vi.mock("@/server/staffdesk/desk-checkout.service", () => ({ deskCheckoutService: { commit: h.commit } }));
vi.mock("@/server/staffdesk/desk-commit", async (original) => ({ ...(await original<typeof import("@/server/staffdesk/desk-commit")>()), deskGates: async () => {} }));
vi.mock("@/server/staffdesk/desk-limits", async (original) => ({ ...(await original<typeof import("@/server/staffdesk/desk-limits")>()), readDeskLimits: async () => h.limits.value }));

const run = runId();
const octet = (Number.parseInt(run.slice(-2), 16) % 200) + 20;
let ipSeq = 0;
/** A fresh trusted IP per call, so the per-IP limits never interfere. */
const nextIp = () => `198.19.${octet}.${(ipSeq++ % 250) + 1}`;
const saved = { ...process.env };
const PAGE = "https://pay.example.test/session/zz";
const EMAIL = `zz-sec-${run}-typed@outlyy.test`;

let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("@/server/staffdesk/desk-file.service").deskFileService;
let links: typeof import("@/server/staffdesk/desk-pay-link.service").deskPayLinkService;
let desk: typeof import("@/server/staffdesk/desk-commit");
let agent: DeskStaff;
let product: DeskProduct;
let n = 50;
const output: string[] = [];
const mails: { to: string; code: string }[] = [];

const routes = {
  view: () => import("@/app/api/pay/view/route"),
  start: () => import("@/app/api/pay/start/route"),
  "email-code": () => import("@/app/api/pay/email-code/route"),
  "email-check": () => import("@/app/api/pay/email-check/route"),
};
type PayRoute = keyof typeof routes;
const NAMES = Object.keys(routes) as PayRoute[];

async function post(name: PayRoute, body: unknown, opts: { origin?: string | null; contentType?: string; ip?: string } = {}): Promise<Response> {
  const { POST } = await routes[name]();
  const { ip = nextIp(), ...rest } = opts;
  return POST(apiRequest(`/api/pay/${name}`, { body, headers: { "x-real-ip": ip }, ...rest }), params({}));
}

async function quoteFor(fileId: string, adultAed?: number) {
  const { quoteId, totalMinor } = await linkQuote(agent.id, fileId, product, { draftHash: desk.draftHashOf(draftOf(product)), adultAed });
  return { quoteId, totalMinor: Number(totalMinor) };
}

async function sentLink(): Promise<{ fileId: string; linkId: string; token: string; phone: string }> {
  const phone = syntheticPhone(run, n++);
  const { fileId } = await files.create(agent.actor, { name: clientName(run), phoneE164: phone, email: EMAIL, idempotencyKey: `zz-${uuidv7()}` });
  await files.updateDraft(agent.actor, fileId, draftOf(product));
  const { linkId, url } = await links.issue(agent.actor, { fileId, quoteId: (await quoteFor(fileId)).quoteId, idempotencyKey: `zz-${uuidv7()}` });
  return { fileId, linkId, token: tokenOf(url), phone };
}

const text = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? String(v) : v));

describe.skipIf(!dbEnabled)("payment link routes: privacy and separation from tickets", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    process.env.TRUST_PROXY_IP_HEADERS = "true";
    switchLinks(true);
    h.limits.value = testLimits();
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void output.push(args.map((a) => (typeof a === "string" ? a : text(a))).join(" ")));
    }
    vi.spyOn(emailAdapter, "provider").mockReturnValue("log");
    vi.spyOn(emailAdapter, "send").mockImplementation((async (msg: { to: string; text: string }) => {
      mails.push({ to: msg.to, code: /\b(\d{6})\b/.exec(msg.text)?.[1] ?? "" });
      return { kind: "sent", providerId: "zz" };
    }) as never);
    prisma = await db();
    files = (await import("@/server/staffdesk/desk-file.service")).deskFileService;
    links = (await import("@/server/staffdesk/desk-pay-link.service")).deskPayLinkService;
    desk = await import("@/server/staffdesk/desk-commit");
    agent = await deskStaff(run, "pay-agent", ["desk_agent"]);
    product = await deskProduct(run);
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    mails.length = 0;
    h.priceForLink.mockImplementation((_issuer: unknown, fileId: string) => quoteFor(fileId));
    h.commit.mockResolvedValue({ url: PAGE });
    // The code counters are per address, and every file here has the same one. Disposable database.
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "desk_code" } } });
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.guestCapabilityGrant.deleteMany({ where: { order: { leadName: clientName(run) } } });
      await prisma.otpChallenge.deleteMany({ where: { phoneE164: { startsWith: "dsk:v1:" } } });
      await retire(run);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  it("tells the page what the client buys, and nothing about people, cost or ids", async () => {
    const link = await sentLink();
    const res = await post("view", { token: link.token });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.getSetCookie()).toEqual([]);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["email", "reference", "state", "summary"]);
    expect(Object.keys(body.summary).sort()).toEqual(["activity", "cancellation", "currency", "guests", "lastDay", "lines", "option", "payBefore", "seller", "strict", "totalMinor", "when"]);
    expect(body).toMatchObject({ state: "open", reference: null, email: { checked: false }, summary: { totalMinor: 20_000, currency: "AED" } });

    const staff = await prisma.adminUser.findUniqueOrThrow({ where: { id: agent.id } });
    const raw = text(body);
    const secrets = { name: clientName(run), phone: link.phone, email: EMAIL, hotel: "Hidden Palms", hotelRef: "zz-hotel-77", cost: "12345", staffName: staff.fullName, staffEmail: staff.email, staffId: agent.id, linkId: link.linkId, fileId: link.fileId, token: link.token };
    for (const [what, value] of Object.entries(secrets)) expect(raw.includes(value), what).toBe(false);
  });

  it("reading a link changes nothing, however often", async () => {
    const link = await sentLink();
    const state = async () => ({
      link: await prisma.deskPayLink.findUniqueOrThrow({ where: { id: link.linkId } }),
      file: await prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: link.fileId } }),
      lead: await prisma.inquiry.findUniqueOrThrow({ where: { id: link.fileId } }),
      audit: await auditActions(link.fileId),
      quotes: await prisma.quote.count({ where: { staffUserId: agent.id } }),
    });
    const before = await state();
    for (let i = 0; i < 3; i++) expect((await post("view", { token: link.token })).status).toBe(200);
    expect(await state()).toEqual(before);
    expect(h.priceForLink).not.toHaveBeenCalled();
    expect(h.commit).not.toHaveBeenCalled();
  });

  it("unknown, malformed and cancelled tokens get the same answer on every route", async () => {
    const link = await sentLink();
    await links.cancel(agent.actor, link.fileId);
    const tokens = [link.token, randomToken(32), "", "short", `${link.token}x`, link.token.slice(0, -1), "../../etc", "é".repeat(43)];
    for (const name of NAMES) {
      const answers = new Set<string>();
      for (const token of tokens) {
        const res = await post(name, name === "email-check" ? { token, code: "123456" } : { token });
        answers.add(`${res.status} ${await res.text()}`);
      }
      expect([...answers], name).toHaveLength(1);
    }
    expect(mails).toEqual([]);
    expect(h.priceForLink).not.toHaveBeenCalled();
  });

  it("a payment token opens no ticket route, and a ticket token opens no payment page", async () => {
    const link = await sentLink();
    const { POST: exchange } = await import("@/app/api/tickets/exchange/route");
    const { GET: list } = await import("@/app/api/tickets/orders/[reference]/route");
    const asTicket = (token: string) => exchange(apiRequest("/api/tickets/exchange", { body: { token }, headers: { "x-real-ip": nextIp() } }), params({}));

    const refused = await asTicket(link.token);
    expect(refused.status).toBe(404);
    expect(refused.headers.getSetCookie()).toEqual([]);

    const orderId = await deskOrder(run, link.fileId, "paid");
    const { reference } = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { reference: true } });
    const asCookie = await list(apiRequest(`/api/tickets/orders/${reference}`, { cookie: `outlyy_ticket_access=${link.token}`, headers: { "x-real-ip": nextIp() } }), params({ reference }));
    expect(asCookie.status).toBe(404);

    const { capabilityService } = await import("@/server/services/capability.service");
    const grant = await capabilityService.mint(prisma, { orderId, purpose: "download_tickets", issuedFor: "ticket_notification" });
    expect((await (await post("view", { token: grant.token })).json()).state).toBe("unavailable");
    expect(await (await post("start", { token: grant.token })).json()).toMatchObject({ ok: false, reason: "state", view: { state: "unavailable" } });
    // The same characters give different hashes in the two tables.
    const row = await prisma.deskPayLink.findUniqueOrThrow({ where: { id: link.linkId } });
    expect(row.tokenHash).not.toBe(sha256Hex(link.token));
  });

  it("the token is in no log, audit row, stored row or argument of the payment", async () => {
    output.length = 0;
    const link = await sentLink();
    await post("view", { token: link.token });
    expect(await (await post("start", { token: link.token })).json()).toEqual({ ok: true, redirectUrl: PAGE });
    // One press that fails inside, and one that finds another price.
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "pay.link" } } });
    h.commit.mockRejectedValueOnce(new Error("zz unexpected"));
    expect((await post("start", { token: link.token })).status).toBe(500);
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "pay.link" } } });
    h.priceForLink.mockImplementationOnce((_issuer: unknown, fileId: string) => quoteFor(fileId, 130));
    expect(await (await post("start", { token: link.token })).json()).toMatchObject({ ok: false, reason: "state", view: { state: "changed" } });

    const rows = await prisma.deskPayLink.findMany({ where: { inquiryId: link.fileId } });
    const audits = await prisma.auditLog.findMany({ where: { entityId: link.fileId } });
    const buckets = await prisma.rateLimitBucket.findMany({ where: { key: { contains: "pay" } } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["desk.link_pressed", "desk.link_changed"]));
    for (const [where, value] of Object.entries({ log: output, rows, audits, buckets, commit: h.commit.mock.calls.map(([input]) => ({ ...input, actor: input.actor.id })), price: h.priceForLink.mock.calls.map(([, ...rest]) => rest) })) {
      expect(text(value).includes(link.token), where).toBe(false);
    }
    // Nothing here names the client either.
    expect(text(audits)).not.toContain(link.phone);
    expect(text(rows)).not.toContain(clientName(run));
  });

  it("refuses other sites, other content types, large bodies and anything beside the token", async () => {
    const link = await sentLink();
    for (const name of NAMES) {
      const body = name === "email-check" ? { token: link.token, code: "123456" } : { token: link.token };
      expect((await post(name, body, { origin: "https://evil.example" })).status, `${name} origin`).toBe(403);
      expect((await post(name, body, { contentType: "text/plain" })).status, `${name} type`).toBe(415);
      expect((await post(name, { ...body, pad: "x".repeat(4_096) })).status, `${name} size`).toBe(413);
      expect((await post(name, { ...body, amountMinor: 1 })).status, `${name} extra`).toBe(422);
      expect(Object.keys(await routes[name]())).not.toContain("GET");
    }
    expect(h.commit).not.toHaveBeenCalled();
    expect(mails).toEqual([]);
  });

  // One retry: the limit windows are aligned to the clock, so a run may cross an edge.
  it("two quick presses start one supplier check; a caller over the per-IP limit gets 429", { retry: 1 }, async () => {
    const link = await sentLink();
    await post("start", { token: link.token });
    expect(await (await post("start", { token: link.token })).json()).toMatchObject({ ok: false, reason: "try_again" });
    expect(h.priceForLink).toHaveBeenCalledTimes(1);

    const ip = nextIp();
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await post("view", { token: "none" }, { ip })).status);
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });

  // One retry, for the same reason.
  it("one link is read 120 times a minute from any number of addresses, known or not, and is counted by its hash", { retry: 1 }, async () => {
    const { memoryRateLimit } = await import("@/server/lib/rate-limit");
    for (const token of [(await sentLink()).token, randomToken(32)]) {
      const statuses: number[] = [];
      for (let i = 0; i < 121; i++) statuses.push((await post("view", { token })).status);
      expect(statuses.slice(0, 120).every((s) => s === 200)).toBe(true);
      expect(statuses[120]).toBe(429);
      // The full counter is the one under the hash.
      expect(memoryRateLimit({ key: `pay.view.token:${sha256Hex(`pay_view:${token}`)}`, limit: 120, windowSeconds: 60 }).allowed).toBe(false);
    }
    // Another link is not held back by them.
    expect((await post("view", { token: (await sentLink()).token })).status).toBe(200);
  });

  it("the email code goes to the typed address only, and a wrong code says so", async () => {
    const link = await sentLink();
    expect((await post("email-code", { token: link.token, email: "zz-else@outlyy.test" })).status).toBe(422);
    expect(mails).toEqual([]);
    const sent = await post("email-code", { token: link.token });
    expect(await sent.json()).toEqual({ ok: true });
    expect(mails.map((m) => m.to)).toEqual([EMAIL]);

    const wrong = String((Number(mails[0].code) + 1) % 1_000_000).padStart(6, "0");
    expect(await (await post("email-check", { token: link.token, code: wrong })).json()).toEqual({ ok: false, reason: "wrong" });
    expect(await (await post("email-check", { token: link.token, code: mails[0].code })).json()).toEqual({ ok: true });
    const { email } = await (await post("view", { token: link.token })).json();
    expect(email).toMatchObject({ checked: true });
    expect(email.masked).not.toBe(EMAIL);
  });
});
