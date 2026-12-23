import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { apiRequest, assertDisposableDb, cleanupPeople, createStaff, dbEnabled, params, runId, type StaffFixture } from "@/server/__tests__/helpers/fixtures";
import { setupCustomerFixtures, type CustomerFixtures } from "@/server/__tests__/b5/customer-fixtures";
import { cleanupBusinessRows, db, forbidNetwork, publishedProduct } from "@/server/__tests__/security/_mercury-fixtures";
import { resetEnvCache } from "@/server/lib/env";
import { uuidv7 } from "@/server/lib/ids";
import type { ServableDocument } from "@/server/services/document.service";
import { cleanupDeskSales, deskSale, type DeskSale } from "./_delivery-fixtures";

/**
 * `desk.tickets.own` through the real ticket routes, on the disposable
 * database (doc 31 §2.11, §2.18 "Ticket at the desk" and "QR and downloads"):
 * a Desk agent opens the documents of their own booking files and nobody
 * else's, every opening is audited before a byte is read, and they never get
 * more than the client may. The file bytes are a synthetic stand-in; access is
 * decided from real rows.
 */

const run = runId();
const runOctet = (Number.parseInt(run.slice(-2), 16) % 200) + 20;
let ipSeq = 0;
const nextIp = () => `198.19.${runOctet}.${(ipSeq++ % 250) + 1}`;
const saved = { ...process.env };
const PDF = new TextEncoder().encode("%PDF-1.7\n% zz synthetic ticket\n%%EOF\n");

type Prisma = Awaited<ReturnType<typeof db>>;
let prisma: Prisma;
let fx: CustomerFixtures;
let agent: StaffFixture;
let colleague: StaffFixture;
let manager: StaffFixture;
let plain: StaffFixture;
let reads: { mock: { calls: unknown[][] }; mockClear: () => unknown };
const sales: DeskSale[] = [];
/** Audit rows that existed at the moment the bytes were asked for. */
const auditedAtRead: number[] = [];

async function sale(label: string, n: number): Promise<DeskSale> {
  const s = await deskSale(prisma, run, fx, { label, n, createdBy: agent.id });
  sales.push(s);
  return s;
}

async function open(kind: "documents" | "generated", id: string, staff?: StaffFixture): Promise<Response> {
  const { GET } = kind === "documents" ? await import("@/app/api/tickets/documents/[id]/route") : await import("@/app/api/tickets/generated/[id]/route");
  return GET(apiRequest(`/api/tickets/${kind}/${id}`, { cookie: staff?.cookie, headers: { "x-real-ip": nextIp() } }), params({ id }));
}
const views = (id: string) => prisma.auditLog.findMany({ where: { entityId: id, action: { in: ["tickets.view_document", "tickets.view_generated_document"] } } });

describe.skipIf(!dbEnabled)("own-file ticket access", () => {
  beforeAll(async () => {
    assertDisposableDb();
    forbidNetwork();
    process.env.TRUST_PROXY_IP_HEADERS = "true";
    resetEnvCache();
    prisma = await db();
    fx = await setupCustomerFixtures(prisma, run, await publishedProduct());
    agent = await createStaff(run, "own-agent", ["desk_agent"]);
    colleague = await createStaff(run, "own-colleague", ["desk_agent"]);
    manager = await createStaff(run, "own-manager", ["desk_approver"]);
    plain = await createStaff(run, "own-plain", ["agent"]);
    const { documentService } = await import("@/server/services/document.service");
    reads = vi.spyOn(documentService, "readServable").mockImplementation(async (id: string): Promise<ServableDocument> => {
      auditedAtRead.push((await views(id)).length);
      const row = await prisma.supplierDocument.findUniqueOrThrow({ where: { id } });
      return { kind: "ok", bytes: PDF, contentType: "application/pdf", document: { id: row.id, orderId: row.orderId!, orderItemId: row.orderItemId!, kind: row.kind, version: row.version } };
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = { ...saved };
    resetEnvCache();
    if (!prisma) return;
    await cleanupDeskSales(prisma, fx, sales);
    await cleanupBusinessRows(run);
    await cleanupPeople(run);
  });

  it("the person who made the file opens its ticket, audited before the bytes; so does a manager", async () => {
    const s = await sale("mine", 40);
    auditedAtRead.length = 0;
    const res = await open("documents", s.docId!, agent);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("location")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    expect(auditedAtRead).toEqual([1]);
    const [row] = await views(s.docId!);
    expect(row).toMatchObject({ actorId: agent.id, after: { orderId: s.id } });

    expect((await open("documents", s.docId!, manager)).status).toBe(200);
  });

  it("a colleague, an agent without the Desk and a stranger get the same 404, with no bytes read and no audit row", async () => {
    const s = await sale("closed", 41);
    reads.mockClear();
    for (const who of [colleague, plain, undefined]) expect((await open("documents", s.docId!, who)).status).toBe(404);
    expect(reads.mock.calls).toEqual([]);
    expect(await views(s.docId!)).toEqual([]);
  });

  it("a file handed over opens for the next person, and closes again when it is handed on", async () => {
    const s = await sale("handed", 42);
    const row = await prisma.deskFileHandler.create({ data: { id: uuidv7(), inquiryId: s.fileId, staffUserId: colleague.id, addedBy: agent.id } });
    expect((await open("documents", s.docId!, colleague)).status).toBe(200);
    await prisma.deskFileHandler.update({ where: { id: row.id }, data: { removedAt: new Date() } });
    expect((await open("documents", s.docId!, colleague)).status).toBe(404);
  });

  it("nothing internal, and nothing of a cancelled booking", async () => {
    const s = await sale("hidden", 43);
    await prisma.supplierDocument.update({ where: { id: s.docId! }, data: { customerVisible: false } });
    expect((await open("documents", s.docId!, agent)).status).toBe(404);
    await prisma.supplierDocument.update({ where: { id: s.docId! }, data: { customerVisible: true } });
    await prisma.supplierBooking.update({ where: { id: s.bookingId! }, data: { state: "cancelled", cancelledAt: new Date(), closedAt: new Date() } });
    expect((await open("documents", s.docId!, agent)).status).toBe(404);
    expect(await views(s.docId!)).toEqual([]);
  });

  it("a cover page is not a ticket: refused even while its switch is on", async () => {
    const s = await sale("cover", 44);
    const src = await prisma.supplierDocument.findUniqueOrThrow({ where: { id: s.docId! } });
    const cover = await prisma.generatedDocument.create({
      data: {
        id: uuidv7(), kind: "cover_page", orderId: s.id, orderItemId: s.itemId, sourceDocumentId: src.id, sourceSha256: src.sha256!, templateVersion: 1, status: "valid",
        storageKey: `test/${randomBytes(16).toString("hex")}`, contentType: "application/pdf", byteSize: 10, sha256: randomBytes(32).toString("hex"), validatedAt: new Date(),
      },
    });
    process.env.BRANDED_ENTRY_PDF_ENABLED = "true";
    resetEnvCache();
    try {
      expect((await open("generated", cover.id, agent)).status).toBe(404);
      expect(await views(cover.id)).toEqual([]);
    } finally {
      delete process.env.BRANDED_ENTRY_PDF_ENABLED;
      resetEnvCache();
    }
  });

  it("the permission covers Desk orders only, and never the order's ticket list", async () => {
    const s = await sale("website", 45);
    const { GET } = await import("@/app/api/tickets/orders/[reference]/route");
    const list = await GET(apiRequest(`/api/tickets/orders/${s.reference}`, { cookie: agent.cookie, headers: { "x-real-ip": nextIp() } }), params({ reference: s.reference }));
    expect(list.status).toBe(404);
    // The same rows, sold on the website.
    await prisma.orderItem.update({ where: { id: s.itemId }, data: { fulfilmentOrigin: "instant_checkout" } });
    expect((await open("documents", s.docId!, agent)).status).toBe(404);
    expect((await open("documents", s.docId!, manager)).status).toBe(404);
  });
});
