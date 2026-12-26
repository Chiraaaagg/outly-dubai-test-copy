import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RefundSteps } from "@/lib/refund-steps";
import { freeCancellationCopy } from "@/lib/utils";
import { assertDisposableDb, dbEnabled, runId, syntheticPhone } from "../../__tests__/helpers/fixtures";
import { db, forbidNetwork } from "../../__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "../../lib/env";
import { uuidv7 } from "../../lib/ids";
import { PAY_LINK_CUTOFF_MARGIN_MS, type DeskCheck } from "../contracts";
import { deskRefusal } from "../desk-refusal";
import { auditActions, clientName, deskLink, deskOrder, deskProduct, deskStaff, draftOf, retire, SERVICE_DATE, type DeskProduct, type DeskStaff } from "./_desk-file-fixtures";
import { linkOrder, linkQuote, switchLinks, testLimits, tokenOf, type QuoteSpec } from "./_pay-link-fixtures";

/**
 * The payment link on the disposable database (doc 31 §2.18, rows "Payment link life",
 * "Paying a link" and "Link and approval"). Privacy has its own suite in the security
 * directory.
 *
 * The rows, locks, triggers, quote facts, the comparison and the daily limit are real. The
 * gates, the price check and the commit ask the supplier or the payment company and have
 * their own tests; here they are stand-ins.
 */

const h = vi.hoisted(() => ({
  gates: vi.fn(async (_input: { purpose: string; chargedStaffId: string }) => {}),
  cancelOrder: vi.fn(async (_actor: unknown, _fileId: string): Promise<{ result: "cancelled" | "closing" }> => ({ result: "closing" })),
  price: vi.fn(),
  priceForLink: vi.fn(),
  commit: vi.fn(),
  rate: vi.fn(async (_input: { key: string }) => ({ allowed: true })),
  limits: { value: null as unknown },
}));
vi.mock("../desk-commit", async (original) => ({ ...(await original<typeof import("../desk-commit")>()), deskGates: h.gates, cancelOpenDeskOrder: h.cancelOrder }));
vi.mock("../desk-limits", async (original) => ({ ...(await original<typeof import("../desk-limits")>()), readDeskLimits: async () => h.limits.value }));
vi.mock("../desk-quote.service", () => ({ deskQuoteService: { price: h.price, priceForLink: h.priceForLink } }));
vi.mock("../desk-checkout.service", () => ({ deskCheckoutService: { commit: h.commit } }));
vi.mock("../../lib/rate-limit", async (original) => ({ ...(await original<typeof import("../../lib/rate-limit")>()), rateLimit: h.rate }));

const run = runId();
const saved = { ...process.env };
const PAGE = "https://pay.example.test/session/zz";
let prisma: Awaited<ReturnType<typeof db>>;
let files: typeof import("../desk-file.service").deskFileService;
let links: typeof import("../desk-pay-link.service").deskPayLinkService;
let paidStateOf: typeof import("../desk-pay-link.service").paidStateOf;
let desk: typeof import("../desk-commit");
let agent: DeskStaff;
let colleague: DeskStaff;
let manager: DeskStaff;
let product: DeskProduct;
let n = 10;
const key = () => `zz-${uuidv7()}`;
const refused = (code: string) => expect.objectContaining({ code });

async function newFile(by: DeskStaff = agent): Promise<string> {
  const { fileId } = await files.create(by.actor, { name: clientName(run), phoneE164: syntheticPhone(run, n++), idempotencyKey: key() });
  await files.updateDraft(by.actor, fileId, draftOf(product));
  return fileId;
}

/** A price check of the file's draft, as `price` and `priceForLink` answer it. */
async function priced(fileId: string, spec: Partial<QuoteSpec> = {}, cutoffUtc: string | null = null): Promise<DeskCheck> {
  const draftHash = desk.draftHashOf(draftOf(product));
  const { quoteId, totalMinor } = await linkQuote(agent.id, fileId, product, { draftHash, ...spec });
  await prisma.deskFile.update({ where: { inquiryId: fileId }, data: { lastCheck: { AED: { quoteId, currency: "AED", totalMinor: 0, totalAedMinor: 0, checkedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), cutoffUtc } } } });
  return { quoteId, draftHash, currency: "AED", totalMinor: Number(totalMinor), totalAedMinor: Number(totalMinor) } as DeskCheck;
}

async function sent(fileId: string, by: DeskStaff = agent, spec: Partial<QuoteSpec> = {}, approveOwn = false) {
  const { quoteId } = await priced(fileId, spec);
  const made = await links.issue(by.actor, { fileId, quoteId, approveOwn, idempotencyKey: key() });
  return { ...made, quoteId, token: tokenOf(made.url) };
}
const row = (id: string) => prisma.deskPayLink.findUniqueOrThrow({ where: { id } });
const linkCount = (fileId: string) => prisma.deskPayLink.count({ where: { inquiryId: fileId } });
const press = (token: string) => links.openPayment(token, { ipHash: "zz-ip", userAgent: "vitest" });

describe.skipIf(!dbEnabled)("payment link", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    switchLinks(true);
    prisma = await db();
    files = (await import("../desk-file.service")).deskFileService;
    ({ deskPayLinkService: links, paidStateOf } = await import("../desk-pay-link.service"));
    desk = await import("../desk-commit");
    agent = await deskStaff(run, "link-agent", ["agent", "desk_agent"]);
    colleague = await deskStaff(run, "link-colleague", ["desk_agent"]);
    manager = await deskStaff(run, "link-manager", ["desk_approver"]);
    product = await deskProduct(run);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    switchLinks(true);
    h.limits.value = testLimits();
    h.price.mockImplementation((_actor: unknown, fileId: string) => priced(fileId));
    h.priceForLink.mockImplementation((_issuer: unknown, fileId: string) => priced(fileId));
    h.commit.mockResolvedValue({ orderId: uuidv7(), reference: "zz", url: PAGE, expiresAt: new Date().toISOString() });
  });
  afterAll(async () => {
    if (prisma) await retire(run);
    vi.unstubAllGlobals();
    process.env = saved;
    resetEnvCache();
  });

  describe("life", () => {
    it("keeps the hash and an encrypted copy, never the token, and gives the same address again", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      expect(link.token).toMatch(/^[A-Za-z0-9_-]{42}[A-Za-z0-9]$/);
      expect(link.url).toContain("/pay#");
      const stored = await row(link.linkId);
      expect(JSON.stringify(stored, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toContain(link.token);
      expect(stored).toMatchObject({ totalMinor: 20_000n, reservedNetAedMinor: 12_345n, rail: "aed_card", issuedBy: agent.id, approvalId: null, closedAt: null });
      expect(await links.urlFor(agent.actor, fileId)).toBe(link.url);
      expect(h.gates).toHaveBeenCalledWith(expect.objectContaining({ purpose: "issue", chargedStaffId: agent.id }));
      expect(await auditActions(fileId)).toContain("desk.link_created");
    });

    it("the snapshot holds the pickup as a hotel id, no name and no cost", async () => {
      const link = await sent(await newFile());
      const snapshot = (await row(link.linkId)).snapshot as { lines: unknown; summary: unknown };
      expect(snapshot.lines).toMatchObject([{ pickupHotelRef: "zz-hotel-77", start: "15:00", party: { adult: 2 } }]);
      expect(JSON.stringify(snapshot)).not.toMatch(/Hidden Palms|12345/);
      expect(JSON.stringify(snapshot.summary)).not.toContain("zz-hotel-77");
    });

    it("an open link counts against the seller's day, and stops counting once closed", async () => {
      const seller = await deskStaff(run, `link-day-${n}`, ["desk_agent"]);
      h.limits.value = testLimits({ maxNetPerStaffPerDayMinor: 20_000 });
      const [one, two] = [await newFile(seller), await newFile(seller)];
      await sent(one, seller);
      await expect(sent(two, seller)).rejects.toEqual(refused("over_daily_limit"));
      await links.cancel(seller.actor, one);
      await sent(two, seller);
      expect(await linkCount(two)).toBe(1);
    });

    it("two presses at once make one link", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId);
      const input = { fileId, quoteId, idempotencyKey: key() };
      const [a, b] = await Promise.all([links.issue(agent.actor, input), links.issue(agent.actor, input)]);
      expect(b).toEqual(a);
      expect(await linkCount(fileId)).toBe(1);
      // Another key while it is open is another link, and is refused.
      await expect(links.issue(agent.actor, { ...input, idempotencyKey: key() })).rejects.toEqual(refused("link_open"));
    });

    it("ends after 24 hours, or 15 minutes before the supplier's cut-off, and is not offered for less than 30 minutes", async () => {
      const day = await sent(await newFile());
      const issued = (await row(day.linkId)).issuedAt.getTime();
      expect(Date.parse(day.expiresAt) - issued).toBe(24 * 3_600_000);

      const cutoff = new Date(Date.now() + 3 * 3_600_000);
      const soon = await newFile();
      const check = await priced(soon, {}, cutoff.toISOString());
      const link = await links.issue(agent.actor, { fileId: soon, quoteId: check.quoteId, idempotencyKey: key() });
      expect(Date.parse(link.expiresAt)).toBe(cutoff.getTime() - PAY_LINK_CUTOFF_MARGIN_MS);

      const late = await newFile();
      const tight = await priced(late, {}, new Date(Date.now() + 40 * 60_000).toISOString());
      await expect(links.issue(agent.actor, { fileId: late, quoteId: tight.quoteId, idempotencyKey: key() })).rejects.toEqual(refused("link_too_late"));
      expect(await linkCount(late)).toBe(0);
    });

    it("is refused with the switch off, without limits, for a foreign or old quote and for a colleague", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId);
      const issue = (by = agent, q = quoteId) => links.issue(by.actor, { fileId, quoteId: q, idempotencyKey: key() });
      await expect(issue(colleague)).rejects.toEqual(refused("not_your_file"));
      const other = await priced(await newFile());
      await expect(issue(agent, other.quoteId)).rejects.toEqual(refused("quote_mismatch"));
      await prisma.quote.update({ where: { id: quoteId }, data: { expiresAt: new Date(Date.now() - 1) } });
      await expect(issue()).rejects.toEqual(refused("quote_expired"));
      h.limits.value = null;
      await expect(issue()).rejects.toEqual(refused("limits_missing"));
      switchLinks(false);
      await expect(issue()).rejects.toEqual(refused("links_off"));
      expect(await linkCount(fileId)).toBe(0);
    });

    it("is refused on a paid file: in progress first, then sold", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId);
      const issue = () => links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() });
      const order = await deskOrder(run, fileId, "paid");
      await expect(issue()).rejects.toEqual(refused("cancel_too_late"));
      await prisma.order.update({ where: { id: order }, data: { status: "confirmed" } });
      await expect(issue()).rejects.toEqual(refused("already_sold"));
      await expect(links.replace(agent.actor, { fileId, idempotencyKey: key() })).rejects.toEqual(refused("already_sold"));
      expect(await linkCount(fileId)).toBe(0);
    });

    it("cancel closes the link for good and clears the token; the client then sees what a stranger sees", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      // Works with the switch off: a running link must always be stoppable.
      switchLinks(false);
      expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "cancelled" });
      expect(await row(link.linkId)).toMatchObject({ closeReason: "cancelled", closedBy: agent.id, tokenCiphertext: null });
      expect(h.cancelOrder).not.toHaveBeenCalled();
      expect(await links.view(link.token)).toEqual(await links.view("not-a-token"));
      expect(await links.urlFor(agent.actor, fileId)).toBeNull();
      expect(await links.linkIdFor(link.token)).toBeNull();
      expect(await auditActions(fileId)).toContain("desk.link_cancelled");
    });

    it("cancel with a payment open closes the link first and then asks for the payment", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId: link.quoteId });
      h.cancelOrder.mockImplementationOnce(async () => {
        expect((await row(link.linkId)).closeReason).toBe("cancelled");
        return { result: "closing" as const };
      });
      expect(await links.cancel(agent.actor, fileId)).toEqual({ result: "closing" });
      expect(h.cancelOrder).toHaveBeenCalledTimes(1);
    });

    it("an erasure's close, with nobody named, reads like a cancelled link", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      await prisma.deskPayLink.update({ where: { id: link.linkId }, data: { closedAt: new Date(), closeReason: "cancelled", tokenCiphertext: null } });
      expect((await links.view(link.token)).state).toBe("unavailable");
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "state", view: { state: "unavailable" } });
    });

    it("the closing step ends expired and paid links once, and leaves the others", async () => {
      const [expired, paid, open] = [await newFile(), await newFile(), await newFile()];
      const past = { issuedAt: new Date(Date.now() - 3 * 3_600_000), expiresAt: new Date(Date.now() - 60_000) };
      const expiredId = await deskLink(agent, expired, { ...past, tokenCiphertext: "zz" });
      const paidLink = await sent(paid);
      await linkOrder(run, { staff: agent, product, fileId: paid, linkId: paidLink.linkId, quoteId: paidLink.quoteId, paid: true });
      const openLink = await sent(open);

      expect(await links.closeEnded(200)).toBeGreaterThanOrEqual(2);
      expect(await row(expiredId)).toMatchObject({ closeReason: "expired", closedBy: null, tokenCiphertext: null });
      expect(await row(paidLink.linkId)).toMatchObject({ closeReason: "spent", closedBy: null, tokenCiphertext: null });
      expect((await row(openLink.linkId)).closedAt).toBeNull();
      expect(await auditActions(expired)).toContain("desk.link_ended");
      const before = await auditActions(paid);
      await links.closeEnded(200);
      expect(await auditActions(paid)).toEqual(before);
    });

    it("copied is written down for an open link only", async () => {
      const fileId = await newFile();
      await expect(links.copied(agent.actor, fileId)).rejects.toMatchObject({ status: 409 });
      await sent(fileId);
      await links.copied(agent.actor, fileId);
      expect(await auditActions(fileId)).toContain("desk.link_copied");
    });
  });

  describe("replace", () => {
    it("same price: closes the old link, then makes a new one that names it", async () => {
      const fileId = await newFile();
      const old = await sent(fileId);
      h.price.mockImplementationOnce(async (_actor: unknown, id: string) => {
        expect((await row(old.linkId)).closeReason).toBe("replaced");
        return priced(id);
      });
      const input = { fileId, idempotencyKey: key() };
      const { linkId } = await links.replace(agent.actor, input);
      expect(linkId).not.toBeNull();
      expect(await row(linkId!)).toMatchObject({ replacesId: old.linkId, closedAt: null });
      expect((await links.view(old.token)).state).toBe("replaced");
      // The same press again gives the same link.
      expect(await links.replace(agent.actor, input)).toEqual({ linkId });
    });

    it("another price: no link, and the fresh check stays on the file", async () => {
      const fileId = await newFile();
      const old = await sent(fileId);
      let fresh = "";
      h.price.mockImplementationOnce(async (_actor: unknown, id: string) => {
        const check = await priced(id, { adultAed: 120 });
        fresh = check.quoteId;
        return check;
      });
      expect(await links.replace(agent.actor, { fileId, idempotencyKey: key() })).toEqual({ linkId: null });
      expect((await row(old.linkId)).closeReason).toBe("replaced");
      expect(await linkCount(fileId)).toBe(1);
      const file = await prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: fileId } });
      expect(file.lastCheck).toMatchObject({ AED: { quoteId: fresh } });
    });

    it("a cancelled link is not something to replace; an expired one is", async () => {
      const cancelled = await newFile();
      const first = await sent(cancelled);
      await links.cancel(agent.actor, cancelled);
      expect(await links.replace(agent.actor, { fileId: cancelled, idempotencyKey: key() })).toEqual({ linkId: null });

      const fileId = await newFile();
      const { snapshot, draftHash } = await row(first.linkId);
      const past = { issuedAt: new Date(Date.now() - 3 * 3_600_000), expiresAt: new Date(Date.now() - 60_000) };
      const expired = await deskLink(agent, fileId, { ...past, draftHash, snapshot: snapshot as object });
      const { linkId } = await links.replace(agent.actor, { fileId, idempotencyKey: key() });
      expect(await row(linkId!)).toMatchObject({ replacesId: expired });
      expect((await row(expired)).closeReason).toBe("expired");
    });

    it("is refused while a payment of the link is open", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId: link.quoteId });
      await expect(links.replace(agent.actor, { fileId, idempotencyKey: key() })).rejects.toEqual(refused("payment_open"));
      expect((await row(link.linkId)).closedAt).toBeNull();
    });
  });

  describe("paying", () => {
    it("same price and seats: records the press and the terms once, then opens the page for the issuer", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      h.commit.mockImplementationOnce(async () => {
        expect(await row(link.linkId)).toMatchObject({ termsVersion: expect.any(String), firstPressedAt: expect.any(Date), termsAcceptedAt: expect.any(Date) });
        return { url: PAGE };
      });
      expect(await press(link.token)).toEqual({ ok: true, redirectUrl: PAGE });
      expect(h.commit).toHaveBeenCalledWith(expect.objectContaining({ fileId, payLinkId: link.linkId, approveOwn: false, actor: expect.objectContaining({ id: agent.id, sessionId: agent.sessionId }) }));
      const first = (await row(link.linkId)).firstPressedAt;
      expect(await press(link.token)).toMatchObject({ ok: true });
      expect((await row(link.linkId)).firstPressedAt).toEqual(first);
      expect(await auditActions(fileId)).toContain("desk.link_pressed");
    });

    it("another price closes the link with the new total and takes no payment", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      h.priceForLink.mockImplementationOnce((_i: unknown, id: string) => priced(id, { adultAed: 130 }));
      const answer = await press(link.token);
      expect(answer).toMatchObject({ ok: false, reason: "state", view: { state: "changed", summary: null } });
      expect(await row(link.linkId)).toMatchObject({ closeReason: "changed", closedBy: null, firstPressedAt: null, changedTo: { totalMinor: 26_000, changes: [{ field: "total" }] } });
      expect(h.commit).not.toHaveBeenCalled();
      expect(await auditActions(fileId)).toContain("desk.link_changed");
    });

    it("better refund terms take the payment and the page shows the order's own; worse ones close the link (doc 32)", async () => {
      const until = "2030-01-12T11:00:00.000Z";
      const refundSteps: RefundSteps = { v: 1, basis: "slot_start", startUtc: "2030-01-15T11:00:00.000Z", steps: [{ percent: 75, moreThanHours: 48, untilUtc: "2030-01-13T11:00:00.000Z" }] };
      const plain = { freeCancellationUntilUtc: until };
      const tiered = { ...plain, refundSteps };

      const fileId = await newFile();
      const link = await sent(fileId, agent, plain);
      h.priceForLink.mockImplementationOnce((_i: unknown, id: string) => priced(id, tiered));
      expect(await press(link.token)).toEqual({ ok: true, redirectUrl: PAGE });
      expect((await row(link.linkId)).closedAt).toBeNull();
      const { quoteId } = h.commit.mock.calls[0][0] as { quoteId: string };
      await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId });
      expect(await links.view(link.token)).toMatchObject({ state: "paying", summary: { strict: false, cancellation: freeCancellationCopy(until, refundSteps) } });

      const other = await sent(await newFile(), agent, tiered);
      h.priceForLink.mockImplementationOnce((_i: unknown, id: string) => priced(id, plain));
      expect(await press(other.token)).toMatchObject({ ok: false, view: { state: "changed" } });
      expect((await row(other.linkId)).changedTo).toMatchObject({ changes: [{ field: "cancellation" }] });
    });

    it("no seats closes the link without a total", async () => {
      const link = await sent(await newFile());
      h.priceForLink.mockRejectedValueOnce(deskRefusal("no_seats"));
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "state", view: { state: "changed" } });
      expect((await row(link.linkId)).changedTo).toMatchObject({ totalMinor: null });
    });

    it.each([
      ["read_budget", "try_again"],
      ["supplier_unavailable", "try_again"],
      ["wallet_low", "cannot_pay_now"],
      ["supplier_paused", "cannot_pay_now"],
      ["below_floor", "cannot_pay_now"],
      ["over_cost_limit", "cannot_pay_now"],
    ] as const)("%s at the price check: %s, and the link stays open", async (code, reason) => {
      const link = await sent(await newFile());
      h.priceForLink.mockRejectedValueOnce(deskRefusal(code));
      expect(await press(link.token)).toMatchObject({ ok: false, reason, view: { state: "open" } });
      expect((await row(link.linkId)).closedAt).toBeNull();
      expect(h.commit).not.toHaveBeenCalled();
    });

    it.each([
      ["queue_busy", "try_again"],
      ["payment_page_unavailable", "try_again"],
      ["not_pilot_user", "cannot_pay_now"],
      ["payment_unsettled", "closing_earlier"],
    ] as const)("%s at the commit: %s, and the link stays open", async (code, reason) => {
      const link = await sent(await newFile());
      h.commit.mockRejectedValueOnce(deskRefusal(code));
      expect(await press(link.token)).toMatchObject({ ok: false, reason });
      expect((await row(link.linkId)).closedAt).toBeNull();
    });

    it("links switched off: no payment, no supplier read, link open", async () => {
      const link = await sent(await newFile());
      switchLinks(false);
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "cannot_pay_now" });
      expect(h.priceForLink).not.toHaveBeenCalled();
      expect((await row(link.linkId)).closedAt).toBeNull();
    });

    it("an issuer who may no longer sell: the link closes and answers like an unknown one", async () => {
      const leaver = await deskStaff(run, `link-leaver-${n}`, ["desk_agent"]);
      const fileId = await newFile(leaver);
      const link = await sent(fileId, leaver);
      await prisma.adminUser.update({ where: { id: leaver.id }, data: { status: "suspended" } });
      const answer = await press(link.token);
      expect(answer).toEqual({ ok: false, reason: "state", view: await links.view("nothing") });
      expect(await row(link.linkId)).toMatchObject({ closeReason: "cancelled", closedBy: null });
      expect(h.priceForLink).not.toHaveBeenCalled();
    });

    it("staff hear why a client could not pay, and nothing about a busy supplier", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      h.priceForLink.mockRejectedValueOnce(deskRefusal("read_budget")).mockRejectedValueOnce(deskRefusal("wallet_low"));
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "try_again" });
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "cannot_pay_now" });
      const told = await prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId, action: "desk.payment_refused" } });
      expect(told.map((r) => r.after)).toEqual([{ code: "wallet_low", linkId: link.linkId, pressedBy: "client" }]);
    });

    it("a second press while the page is open returns that order's page without a new check", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId: link.quoteId });
      expect((await links.view(link.token)).state).toBe("paying");
      expect(await press(link.token)).toEqual({ ok: true, redirectUrl: PAGE });
      expect(h.commit).toHaveBeenCalledWith(expect.objectContaining({ quoteId: link.quoteId, payLinkId: link.linkId }));
      expect(h.priceForLink).not.toHaveBeenCalled();

      // Under two minutes of quote left: the earlier page is closing.
      await prisma.quote.update({ where: { id: link.quoteId }, data: { expiresAt: new Date(Date.now() + 60_000) } });
      h.commit.mockClear();
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "closing_earlier" });
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("a paid link starts nothing new and shows its state, also after it is cancelled, for 7 days", async () => {
      const fileId = await newFile();
      const link = await sent(fileId);
      const { paymentId } = await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId: link.quoteId, paid: true });
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "state", view: { state: "paid", reference: expect.any(String) } });
      expect(h.priceForLink).not.toHaveBeenCalled();
      await links.closeEnded(200);
      expect((await links.view(link.token)).state).toBe("paid");
      expect(await links.linkIdFor(link.token)).toBe(link.linkId);
      await prisma.payment.update({ where: { id: paymentId }, data: { authorizedAt: new Date(Date.now() - 8 * 86_400_000) } });
      expect(await links.view(link.token)).toEqual(await links.view("nothing"));
      expect(await links.linkIdFor(link.token)).toBeNull();
    });

    it("the limits on live checks are per link", async () => {
      const link = await sent(await newFile());
      h.rate.mockResolvedValueOnce({ allowed: false });
      expect(await press(link.token)).toMatchObject({ ok: false, reason: "try_again" });
      expect(h.rate).toHaveBeenCalledWith(expect.objectContaining({ key: `pay.link.gap:${link.linkId}`, limit: 1, windowSeconds: 10 }));
      expect(h.priceForLink).not.toHaveBeenCalled();
    });

    it("tells the client no better than what is stored", () => {
      const order = (state: string, booking: string | null, over: Record<string, unknown> = {}, status = "paid") =>
        ({
          status,
          paymentSaga: { state, payment: { gatewayPaymentId: "zz", authorizedAt: new Date(), capturedMinor: 0n, refundedMinor: 0n, refunds: [], ...over } },
          items: [{ cancellationRequests: [], supplierBookings: booking ? [{ state: booking, events: booking === "cancelled" ? [{ id: "zz" }] : [] }] : [] }],
        }) as unknown as Parameters<typeof paidStateOf>[0];
      expect(paidStateOf(order("authorized", null), false)).toBe("paid");
      expect(paidStateOf(order("confirm_pending", "outcome_unknown", { capturedMinor: 1n }), false)).toBe("paid");
      expect(paidStateOf(order("attention", "manual_review", { capturedMinor: 1n }), false)).toBe("paid");
      expect(paidStateOf(order("fulfilled", "confirmed", { capturedMinor: 1n }), false)).toBe("booked");
      expect(paidStateOf(order("fulfilled", "confirmed", { capturedMinor: 1n }), true)).toBe("ticket_ready");
      expect(paidStateOf(order("release_pending", "rejected"), false)).toBe("not_booked_released");
      expect(paidStateOf(order("release_pending", "rejected", { capturedMinor: 1n }), false)).toBe("not_booked_refunded");
      expect(paidStateOf(order("refunded", "rejected", { capturedMinor: 1n }), false)).toBe("not_booked_refunded");
      expect(paidStateOf(order("fulfilled", "cancelled", { capturedMinor: 1n, refundedMinor: 1n }), false)).toBe("cancelled_refunding");
    });
  });

  it("a cancelled booking reads as cancelled only when TravelDesk had confirmed it", async () => {
    const fileId = await newFile();
    const link = await sent(fileId);
    const { orderId } = await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId: link.quoteId, paid: true, saga: "refunded" });
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    const { supplierId } = await prisma.productSupplierMapping.findUniqueOrThrow({ where: { id: product.mappingId } });
    const id = uuidv7();
    // As the engine leaves a booking that waited for an external supplier: `confirmedAt` is set, the state was never `confirmed`.
    await prisma.supplierBooking.create({
      data: { id, orderId, orderItemId: item.id, supplierId, environment: "test", idempotencyKey: `zz-desk:${item.id}`, clientRef: `ZZDK${id.replace(/-/g, "").slice(-12)}`, state: "cancelled", confirmedAt: new Date(), cancelledAt: new Date(), closedAt: new Date(), bookingKind: "live_book", afterReserve: "await_payment", commitBasis: "staff_gateway", tourExternalId: "zz-tour", offerExternalId: "zz-offer", serviceDate: new Date(`${SERVICE_DATE}T00:00:00Z`), adults: 2, guestName: "zz client", expectedNetMinor: 12_345n, expectedNetUsdMinor: 3_361n },
    });
    const moved = (fromState: string, toState: string) => prisma.supplierBookingEvent.create({ data: { id: uuidv7(), supplierBookingId: id, kind: "state_change", fromState, toState } });
    await moved("confirming", "awaiting_external");
    await moved("awaiting_external", "cancelled");
    expect((await links.view(link.token)).state).toBe("not_booked_refunded");
    const { at } = await moved("awaiting_external", "confirmed");
    expect((await links.view(link.token)).state).toBe("cancelled_refunding");

    // The Desk counts from the same event. It is tested here because the rows of this suite stay: events cannot be deleted.
    const { DESK_ORDER_SELECT, orderFactsOf } = await import("../desk-status.service");
    const read = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: DESK_ORDER_SELECT });
    expect(orderFactsOf(read).items[0].confirmedAt).toBe(at.toISOString());
  });

  it("an open cancellation shows on the link and on the Desk; a request to our team, or a refused one, leaves it booked", async () => {
    const fileId = await newFile();
    const link = await sent(fileId);
    const { orderId } = await linkOrder(run, { staff: agent, product, fileId, linkId: link.linkId, quoteId: link.quoteId, paid: true, saga: "fulfilled" });
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    const { supplierId } = await prisma.productSupplierMapping.findUniqueOrThrow({ where: { id: product.mappingId } });
    const id = uuidv7();
    await prisma.supplierBooking.create({
      data: { id, orderId, orderItemId: item.id, supplierId, environment: "test", idempotencyKey: `zz-desk:${item.id}`, clientRef: `ZZDK${id.replace(/-/g, "").slice(-12)}`, state: "confirmed", confirmedAt: new Date(), bookingKind: "live_book", afterReserve: "await_payment", commitBasis: "staff_gateway", tourExternalId: "zz-tour", offerExternalId: "zz-offer", serviceDate: new Date(`${SERVICE_DATE}T00:00:00Z`), adults: 2, guestName: "zz client", expectedNetMinor: 12_345n, expectedNetUsdMinor: 3_361n },
    });
    const { DESK_ORDER_SELECT, orderFactsOf } = await import("../desk-status.service");
    const shown = async () => {
      const read = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: DESK_ORDER_SELECT });
      return [(await links.view(link.token)).state, orderFactsOf(read).items[0].cancel?.kind ?? null];
    };
    const ask = (data: { kind: string; status: string; requestedVia: string }) => prisma.cancellationRequest.create({ data: { id: uuidv7(), orderId, orderItemId: item.id, supplierBookingId: id, ...data } });

    const question = await ask({ kind: "exception", status: "exception_open", requestedVia: "guest" });
    expect(await shown()).toEqual(["booked", "asked"]);
    expect((await links.view(link.token)).summary?.lastDay).toBe(SERVICE_DATE);
    await prisma.cancellationRequest.update({ where: { id: question.id }, data: { status: "exception_closed", closedAt: new Date() } });
    const request = await ask({ kind: "supported", status: "requested", requestedVia: "staff" });
    expect(await shown()).toEqual(["cancelling", "waiting"]);
    await prisma.cancellationRequest.update({ where: { id: request.id }, data: { status: "refused", closedAt: new Date() } });
    expect(await shown()).toEqual(["booked", null]);

    // Cancelled by hand and the operator returned nothing: no word of a refund, on the link or on the Desk.
    await prisma.supplierBooking.update({ where: { id }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
    await prisma.cancellationRequest.create({
      data: { id: uuidv7(), orderId, orderItemId: item.id, supplierBookingId: id, kind: "supported", status: "refused", reasonCode: "cancelled_no_refund", requestedVia: "staff", closedAt: new Date(), eligibility: { mode: "manual", lockedPercent: 75, lockedStepUntilUtc: null, returnedPercent: 0 } },
    });
    expect((await links.view(link.token)).state).toBe("cancelled_no_refund");
    expect(orderFactsOf(await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: DESK_ORDER_SELECT }))).toMatchObject({ noRefund: true, refundStarted: false });
  });

  describe("approval", () => {
    // Two adults at AED 1,300: AED 2,600, over the approval limit.
    const big = { adultAed: 1_300 };

    async function approve(fileId: string, quoteId: string, over: Record<string, unknown> = {}): Promise<string> {
      const id = uuidv7();
      const quote = (await desk.readDeskQuote(prisma, quoteId))!;
      await prisma.deskSaleApproval.create({
        data: {
          id,
          inquiryId: fileId,
          quoteId,
          draftHash: desk.draftHashOf(draftOf(product)),
          currency: "AED",
          totalMinor: 260_000n,
          totalAedMinor: 260_000n,
          snapshot: desk.deskTermsOf(quote) as unknown as object,
          approvedBy: manager.id,
          sessionId: manager.sessionId,
          expiresAt: new Date(Date.now() + 30 * 60_000),
          ...over,
        },
      });
      return id;
    }

    it("from the limit up a link needs an approval, and uses it up", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId, big);
      const issue = (approveOwn = false) => links.issue(agent.actor, { fileId, quoteId, approveOwn, idempotencyKey: key() });
      await expect(issue()).rejects.toEqual(refused("needs_approval"));
      // An agent cannot approve their own sale.
      await expect(issue(true)).rejects.toMatchObject({ status: 403 });
      const approvalId = await approve(fileId, quoteId);
      const { linkId } = await issue();
      expect(await row(linkId)).toMatchObject({ approvalId, approvalFromMinor: 250_000n });
      expect(await prisma.deskSaleApproval.findUniqueOrThrow({ where: { id: approvalId } })).toMatchObject({ usedPayLinkId: linkId, usedOrderId: null });

      // Spent: the next link of the file needs a new one.
      await links.cancel(agent.actor, fileId);
      const again = await priced(fileId, big);
      await expect(links.issue(agent.actor, { fileId, quoteId: again.quoteId, idempotencyKey: key() })).rejects.toEqual(refused("needs_approval"));
    });

    it("an approval of another total does not cover the link", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId, { adultAed: 1_310 });
      await approve(fileId, quoteId);
      await expect(links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() })).rejects.toEqual(refused("approval_changed"));
    });

    it("a manager who was switched off since approves nothing", async () => {
      const gone = await deskStaff(run, `link-gone-${n}`, ["desk_approver"]);
      const fileId = await newFile();
      const { quoteId } = await priced(fileId, big);
      await approve(fileId, quoteId, { approvedBy: gone.id, sessionId: gone.sessionId });
      await prisma.adminUser.update({ where: { id: gone.id }, data: { status: "suspended" } });
      await expect(links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() })).rejects.toEqual(refused("approval_ended"));
    });

    it("an approval that ran out says so", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId, big);
      await approve(fileId, quoteId, { approvedAt: new Date(Date.now() - 3_600_000), expiresAt: new Date(Date.now() - 60_000) });
      await expect(links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() })).rejects.toEqual(refused("approval_ended"));
    });

    /** What a client is told once nobody stands behind the link any more: the answer of an unknown link. */
    async function endsWithoutSeller(link: { linkId: string; token: string }, fileId: string, cause: string) {
      expect(await press(link.token)).toEqual({ ok: false, reason: "state", view: await links.view("nothing") });
      expect(await row(link.linkId)).toMatchObject({ closeReason: "cancelled", closedBy: null, tokenCiphertext: null });
      const [closed] = await prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: fileId, action: "desk.link_cancelled" } });
      expect(closed.after).toMatchObject({ linkId: link.linkId, cause });
    }

    it.each([
      ["was switched off", (id: string) => prisma.adminUser.update({ where: { id }, data: { status: "suspended" } })],
      ["lost the role", (id: string) => prisma.adminUserRole.deleteMany({ where: { adminUserId: id } })],
    ] as [string, (id: string) => Promise<unknown>][])("a link sells only while its approver may approve: the approver %s", async (_name, lose) => {
      const boss = await deskStaff(run, `link-boss-${n}`, ["desk_approver"]);
      const fileId = await newFile();
      const { quoteId } = await priced(fileId, big);
      await approve(fileId, quoteId, { approvedBy: boss.id, sessionId: boss.sessionId });
      const { linkId, url } = await links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() });
      await lose(boss.id);
      await endsWithoutSeller({ linkId, token: tokenOf(url) }, fileId, "approver_cannot_approve");
      expect(h.priceForLink).not.toHaveBeenCalled();
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("an approver lost while the price was being checked ends the link the same way", async () => {
      const fileId = await newFile();
      const { quoteId } = await priced(fileId, big);
      await approve(fileId, quoteId);
      const { linkId, url } = await links.issue(agent.actor, { fileId, quoteId, idempotencyKey: key() });
      h.priceForLink.mockImplementation((_issuer: unknown, id: string) => priced(id, big));
      h.commit.mockRejectedValueOnce(deskRefusal("approval_ended"));
      await endsWithoutSeller({ linkId, token: tokenOf(url) }, fileId, "approver_cannot_approve");
    });

    it("a manager approves their own sale in the same press, stored as such", async () => {
      const fileId = await newFile(manager);
      const link = await sent(fileId, manager, big, true);
      const { approvalId } = await row(link.linkId);
      expect(await prisma.deskSaleApproval.findUniqueOrThrow({ where: { id: approvalId! } })).toMatchObject({ selfApproved: true, approvedBy: manager.id, usedPayLinkId: link.linkId });
      expect(await auditActions(fileId)).toContain("desk.sale_self_approved");
    });

    it("a replacement from the limit up needs the manager's own yes again", async () => {
      const fileId = await newFile(manager);
      await sent(fileId, manager, big, true);
      h.price.mockImplementation((_a: unknown, id: string) => priced(id, big));
      expect(await links.replace(manager.actor, { fileId, idempotencyKey: key() })).toEqual({ linkId: null });
      const { linkId } = await links.replace(manager.actor, { fileId, approveOwn: true, idempotencyKey: key() });
      expect(linkId).not.toBeNull();
      expect(await prisma.deskSaleApproval.count({ where: { inquiryId: fileId } })).toBe(2);
    });
  });

  it("the terms sentence names the partial refund steps; no free window with steps open is not strict (doc 32)", async () => {
    const refundSteps: RefundSteps = { v: 1, basis: "slot_start", startUtc: "2030-01-15T11:00:00.000Z", steps: [{ percent: 75, moreThanHours: 48, untilUtc: "2030-01-13T11:00:00.000Z" }, { percent: 50, moreThanHours: 24, untilUtc: "2030-01-14T11:00:00.000Z" }] };
    const summaryFor = async (spec: Partial<QuoteSpec>) => (await links.view((await sent(await newFile(), agent, spec)).token)).summary!;
    const both = await summaryFor({ freeCancellationUntilUtc: "2030-01-12T11:00:00.000Z", refundSteps });
    expect(both).toMatchObject({ strict: false, cancellation: freeCancellationCopy("2030-01-12T11:00:00.000Z", refundSteps) });
    const partial = await summaryFor({ freeCancellationUntilUtc: null, refundSteps });
    expect(partial).toMatchObject({ strict: false, cancellation: freeCancellationCopy(null, refundSteps) });
    expect(await summaryFor({ freeCancellationUntilUtc: null })).toMatchObject({ strict: true });
  });

  it("shows words frozen at issue, whose amounts add up", async () => {
    const link = await sent(await newFile());
    await prisma.product.update({ where: { id: product.id }, data: { title: "zz renamed later" } });
    const { summary, state } = await links.view(link.token);
    expect(state).toBe("open");
    expect(summary).toMatchObject({ activity: `zz desk tour ${run}`, option: "Standard", guests: "2 adults", totalMinor: 20_000, currency: "AED", strict: false, payBefore: link.expiresAt, lastDay: null });
    expect(summary!.when).toMatch(/15 Jan.*, 15:00$/);
    expect(summary!.lines).toEqual([{ label: "2 adults", amountMinor: 20_000 }]);
    expect(summary!.cancellation).toContain("Free cancellation until");
    expect(SERVICE_DATE).toBe("2030-01-15");
  });
});
