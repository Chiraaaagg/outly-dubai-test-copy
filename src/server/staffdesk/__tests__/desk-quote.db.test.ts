import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assertDisposableDb, createStaff, dbEnabled, runId } from "../../__tests__/helpers/fixtures";
import { assertDisposableDbLive } from "../../__tests__/helpers/target-guard";
import { ROLE_PERMISSIONS } from "../../lib/permissions";
import { uuidv7 } from "../../lib/ids";
import { assessReadiness, READINESS_RULES_VERSION } from "../../services/readiness.service";
import type { StaffSupplierQuoteResult } from "../../services/supplier-quote.service";
import { fakeMargin, instantDoc, mapping, MAPPING_ID, product, PRODUCT_ID } from "../../services/__tests__/_b2-fakes";
import { deskRefusalCode } from "../desk-refusal";
import type { DeskActor, DeskDraft, DeskLimits } from "../contracts";

/**
 * The Desk's stored prices against the disposable database (target guard): one live price
 * per booking, the comparison with the frozen baseline, and a draft that changes while the
 * supplier answers. The real `prismaDeskQuoteStore`; fakes for supplier, readiness and
 * margin. Synthetic figures only.
 */

const NOW = new Date("2026-11-01T08:00:00Z");
const LIMITS: DeskLimits = {
  maxOrderSellAedMinor: 350_000,
  approvalFromTotalAedMinor: 250_000,
  maxNetPerBookingMinor: 50_000,
  maxNetPerStaffPerDayMinor: 250_000,
  minWalletAfterMinor: 0,
  maxItemsPerOrder: 1,
  maxDeskUncapturedHolds: 5,
  maxDeskRiskyPaymentsPer15Min: 10,
  staffReadsPerMinute: 6,
  pilotStaffIds: [],
  linkCurrencies: ["AED"],
  linkMaxHours: 24,
};
const DRAFT: DeskDraft = { lines: [{ productId: PRODUCT_ID, variantId: "shared", mappingId: MAPPING_ID, serviceDate: "2026-11-05", slotRef: "09:00", units: { adult: 2 }, pickup: null }] };

const supplierYes = (slotRef = "17@09:00"): StaffSupplierQuoteResult => ({
  ok: true,
  slotRef,
  netAedMinor: 23_457n,
  netUsdMinor: 6_389n,
  checkedAt: NOW.toISOString(),
  capacity: "limited",
  seatsLeft: 12,
  cutoffUtc: "2026-11-05T03:00:00.000Z",
  issuesTicketsAtConfirm: "yes",
  supplierFreeCancellationUntilUtc: null,
  ticketValidUntil: null,
});

describe.skipIf(!dbEnabled)("prismaDeskQuoteStore", () => {
  let prisma: typeof import("../../lib/db").prisma;
  let mod: typeof import("../desk-quote.service");
  let commit: typeof import("../desk-commit");
  let agent: DeskActor;
  let colleague: DeskActor;
  let manager: DeskActor;
  const files: string[] = [];

  let now = NOW;
  let supplier: () => StaffSupplierQuoteResult | Promise<StaffSupplierQuoteResult> = supplierYes;

  beforeAll(async () => {
    assertDisposableDb();
    ({ prisma } = await import("../../lib/db"));
    await assertDisposableDbLive(prisma);
    mod = await import("../desk-quote.service");
    commit = await import("../desk-commit");
    const run = runId();
    const staff = async (label: string, role: "desk_agent" | "desk_approver"): Promise<DeskActor> => {
      const s = await createStaff(run, label, [role]);
      return { type: "agent", id: s.id, email: s.email, displayName: label, roles: [role], permissions: new Set<string>(ROLE_PERMISSIONS[role]), sessionId: s.sessionId };
    };
    agent = await staff("quote-agent", "desk_agent");
    colleague = await staff("quote-colleague", "desk_agent");
    manager = await staff("quote-manager", "desk_approver");
  });

  beforeEach(() => {
    now = NOW;
    supplier = supplierYes;
  });

  afterAll(async () => {
    if (!prisma) return;
    // Staff and leads stay: audit rows are append-only and name them. The database is thrown away.
    await prisma.quote.deleteMany({ where: { staffUserId: { in: [agent, colleague, manager].flatMap((a) => (a ? [a.id] : [])) } } });
    await prisma.deskFile.deleteMany({ where: { inquiryId: { in: files } } });
    await prisma.$disconnect();
  });

  async function newFile(): Promise<string> {
    const id = uuidv7();
    await prisma.inquiry.create({ data: { id, reference: `INQ-ZZ${id.replace(/-/g, "").slice(-12)}`, source: "agent_created", status: "contacted", leadName: "zz-desk traveller", leadPhone: "+971500000000", countryCode: "AE" } });
    await prisma.deskFile.create({ data: { inquiryId: id, createdBy: agent.id, draft: JSON.parse(JSON.stringify(DRAFT)) } });
    files.push(id);
    return id;
  }

  const service = () =>
    mod.createDeskQuoteService({
      enabled: () => true,
      limits: async () => LIMITS,
      readiness: {
        async assess(productId) {
          const a = await assessReadiness({ product: product({}, instantDoc()), mappings: [mapping({ accountId: "synthetic-account" })], releaseEnabled: true, margin: fakeMargin() });
          return { ...a, result: { productId, requested: a.requested, effective: a.effective, reasons: a.reasons, readinessVersion: READINESS_RULES_VERSION, evaluatedAt: NOW.toISOString() } };
        },
      },
      supplierQuote: async () => supplier(),
      margin: fakeMargin(),
      inrPerAed: async () => null,
      partialRefundSteps: async () => false,
      store: mod.prismaDeskQuoteStore,
      now: () => now,
    });

  const quotesOf = (fileId: string) => prisma.quote.findMany({ where: { request: { path: ["deskFileId"], equals: fileId } }, orderBy: { createdAt: "asc" } });
  const fileOf = (fileId: string) => prisma.deskFile.findUniqueOrThrow({ where: { inquiryId: fileId } });
  const refusal = async (p: Promise<unknown>) => deskRefusalCode(await p.then(() => null, (e: unknown) => e));

  /** "Send for approval": the terms of the agent's price, frozen on the file (part 8 writes this in the product). */
  async function sendForApproval(fileId: string, quoteId: string) {
    const facts = await commit.readDeskQuote(prisma, quoteId);
    await prisma.deskFile.update({ where: { inquiryId: fileId }, data: { approvalBaseline: JSON.parse(JSON.stringify(commit.deskTermsOf(facts!))), approvalRequestedAt: now, approvalRequestedBy: agent.id } });
  }

  it("a price is one staff quote and a last check that holds no cost", async () => {
    const id = await newFile();
    const check = await service().price(agent, id);
    const [quote, ...others] = await quotesOf(id);
    expect(others).toEqual([]);
    expect(quote).toMatchObject({ id: check.quoteId, ownerKind: "staff", staffUserId: agent.id, customerId: null, guestSessionId: null, currency: "AED", totalMinor: 40_000n, status: "active" });
    expect(quote.request).toMatchObject({ deskFileId: id, draftHash: check.draftHash, currency: "AED", couponCode: null });

    const { lastCheck } = await fileOf(id);
    expect(lastCheck).toEqual({ AED: { ...check, cutoffUtc: "2026-11-05T03:00:00.000Z" } });
    const audited = await prisma.auditLog.findMany({ where: { entityType: "desk_file", entityId: id } });
    expect(audited.map((a) => a.action)).toEqual(["desk.price_checked"]);
    for (const shown of [lastCheck, audited[0].after]) expect(JSON.stringify(shown)).not.toMatch(/:"?(23457|6389)\b/);
  });

  it("a new price ends the earlier one of the same booking, whoever asked, and no other booking's", async () => {
    const [id, other] = [await newFile(), await newFile()];
    await service().price(agent, id);
    await service().price(agent, other);
    now = new Date(NOW.getTime() + 1_000);
    const second = await service().price(manager, id);
    expect((await quotesOf(id)).map((q) => [q.status, q.staffUserId])).toEqual([["superseded", agent.id], ["active", manager.id]]);
    expect((await quotesOf(id))[1].id).toBe(second.quoteId);
    expect((await quotesOf(other)).map((q) => q.status)).toEqual(["active"]);
  });

  it("a changed answer is a change against the baseline, and stays one after a reload", async () => {
    const id = await newFile();
    await sendForApproval(id, (await service().price(agent, id)).quoteId);
    now = new Date(NOW.getTime() + 1_000);
    expect((await service().refreshForApproval(manager, id)).changes).toEqual([]);

    // The supplier now answers another start for the same choice.
    supplier = () => supplierYes("18@10:00");
    for (const later of [2_000, 3_000]) {
      now = new Date(NOW.getTime() + later);
      const { changes } = await service().refreshForApproval(manager, id);
      expect(changes.map((c) => c.field)).toEqual(["slot"]);
    }
  });

  it("sold out keeps the draft and ends the price; the reason is on the file", async () => {
    const id = await newFile();
    await sendForApproval(id, (await service().price(agent, id)).quoteId);
    supplier = () => ({ ok: false, reason: "sold_out" });
    expect(await refusal(service().refreshForApproval(manager, id))).toBe("no_seats");
    const file = await fileOf(id);
    expect(file.draft).toEqual(DRAFT);
    expect(file.approvalBaseline).not.toBeNull();
    expect(file.lastCheck).toEqual({ refusal: { code: "no_seats", text: expect.any(String), at: NOW.toISOString() } });
    expect((await quotesOf(id)).map((q) => q.status)).toEqual(["superseded"]);
  });

  it("a busy supplier leaves the last price as it was", async () => {
    const id = await newFile();
    const check = await service().price(agent, id);
    supplier = () => ({ ok: false, reason: "read_budget" });
    expect(await refusal(service().price(agent, id))).toBe("read_budget");
    expect((await quotesOf(id)).map((q) => [q.id, q.status])).toEqual([[check.quoteId, "active"]]);
    expect((await fileOf(id)).lastCheck).toMatchObject({ AED: { quoteId: check.quoteId } });
  });

  it("a draft edited while the supplier answers gets no price", async () => {
    const id = await newFile();
    supplier = async () => {
      const edited = { lines: [{ ...DRAFT.lines[0], units: { adult: 3 } }] };
      await prisma.deskFile.update({ where: { inquiryId: id }, data: { draft: JSON.parse(JSON.stringify(edited)) } });
      return supplierYes();
    };
    expect(await refusal(service().price(agent, id))).toBe("quote_mismatch");
    expect(await quotesOf(id)).toEqual([]);
    expect((await fileOf(id)).lastCheck).toBeNull();
  });

  it("a colleague without the file is refused and nothing is written", async () => {
    const id = await newFile();
    expect(await refusal(service().price(colleague, id))).toBe("not_your_file");
    expect(await quotesOf(id)).toEqual([]);
  });

  it("a press on a link prices in the issuer's name and leaves the last check alone", async () => {
    const id = await newFile();
    await service().price(agent, id);
    const before = (await fileOf(id)).lastCheck;
    now = new Date(NOW.getTime() + 1_000);
    const check = await service().priceForLink(agent, id, "AED");
    expect((await quotesOf(id)).map((q) => [q.id === check.quoteId, q.status, q.staffUserId])).toEqual([[false, "superseded", agent.id], [true, "active", agent.id]]);
    expect((await fileOf(id)).lastCheck).toEqual(before);
  });
});
