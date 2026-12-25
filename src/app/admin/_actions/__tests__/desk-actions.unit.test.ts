import { beforeEach, describe, expect, it, vi } from "vitest";
import { Errors } from "@/server/lib/errors";
import type { ActionResult } from "../result";

/**
 * No staff codes on the Desk (doc 31 §2.18), at the edge the browser calls: every Desk
 * action answers without an authenticator code and takes none, except the admin's order
 * close. The services are stand-ins that write down what they were given. Anything here
 * that asked for a step-up would get the refusal a missing code gets.
 */

const h = vi.hoisted(() => {
  const calls: { method: string; args: unknown[] }[] = [];
  /** What a stand-in answers, by method. Nothing unless a test says so. */
  const answers = new Map<string, unknown>();
  const answer = (method: string) => async (...args: unknown[]) => {
    calls.push({ method, args });
    return answers.get(method);
  };
  const service = () => new Proxy({}, { get: (_target, method) => answer(String(method)) });
  return { calls, answers, service, requireCookies: vi.fn(), stepUp: vi.fn() };
});
vi.mock("@/server/wiring", () => ({}));
vi.mock("@/server/services/auth.service", () => ({ authService: { requireCookies: h.requireCookies }, requireFreshTotp: h.stepUp }));
vi.mock("@/server/services/approval.service", () => ({ approvalService: {}, verifyStepUp: h.stepUp, hasFullRights: () => true }));
vi.mock("@/server/repositories/admin.repo", () => ({ adminRepo: {} }));
vi.mock("@/server/staffdesk/desk-approval.service", () => ({ deskApprovalService: h.service() }));
vi.mock("@/server/staffdesk/desk-checkout.service", () => ({ deskCheckoutService: h.service() }));
vi.mock("@/server/staffdesk/desk-contact.service", () => ({ deskContactService: h.service() }));
vi.mock("@/server/staffdesk/desk-delivery.service", () => ({ deskDeliveryService: h.service() }));
vi.mock("@/server/staffdesk/desk-file.service", () => ({ deskFileService: h.service() }));
vi.mock("@/server/staffdesk/desk-handover.service", () => ({ deskHandoverService: h.service() }));
vi.mock("@/server/staffdesk/desk-pay-link.service", () => ({ deskPayLinkService: h.service() }));
vi.mock("@/server/staffdesk/desk-quote.service", () => ({ deskQuoteService: h.service() }));
vi.mock("@/server/staffdesk/desk-review.service", () => ({ deskReviewService: h.service() }));
vi.mock("@/server/staffdesk/desk-search.service", () => ({ deskSearchService: h.service() }));
vi.mock("@/server/staffdesk/desk-status.service", () => ({ deskStatusService: h.service() }));

const actions = (await import("../desk")) as unknown as Record<string, (...args: unknown[]) => Promise<ActionResult<unknown>>>;

const FILE = "0190a000-0000-7000-8000-000000000001";
const OTHER = "0190a000-0000-7000-8000-000000000002";
const KEY = "zz-press-0001";
const STAFF_CODE = "918273";
const client = { name: "ZZ Client", phoneE164: "+971500000000", email: "zz@outlyy.test" };
const offer = { productId: FILE, variantId: "std" };
const pickup = { hotelRef: "zz-1", hotelName: "ZZ Hotel" };
const line = { ...offer, mappingId: OTHER, serviceDate: "2030-01-15", slotRef: "1@15:00", units: { adult: 2 }, pickup };

/** Every Desk action except the order close, with arguments it accepts. */
const ACCEPTED: Record<string, unknown[]> = {
  createBooking: [{ ...client, idempotencyKey: KEY }],
  openLead: [FILE],
  leadForPhone: [client.phoneE164],
  searchLeads: ["zz"],
  updateClient: [FILE, client],
  updateDraft: [FILE, { lines: [line] }],
  moveToManual: [FILE, "No seats"],
  colleagues: [FILE],
  handOver: [FILE, OTHER],
  searchOffers: ["zz"],
  getOffer: [offer],
  startTimes: [{ ...offer, serviceDate: "2030-01-15" }],
  pickupHotels: [offer, "zz"],
  checkPrice: [FILE],
  requestApproval: [FILE, OTHER],
  refreshForApproval: [FILE],
  reviewChange: [FILE, OTHER],
  approve: [FILE, OTHER],
  withdrawApproval: [FILE],
  sendEmailCode: [FILE],
  // The client's own code, read out of their email.
  checkEmailCode: [FILE, "4821"],
  giveTicketMyself: [FILE],
  useEmail: [FILE],
  ticketChatOpened: [FILE],
  resendTicket: [FILE],
  changeTicketEmail: [FILE, client.email],
  takePayment: [{ fileId: FILE, quoteId: OTHER, approveOwn: true }],
  cancelPayment: [FILE],
  sendPaymentLink: [{ fileId: FILE, quoteId: OTHER, approveOwn: true, idempotencyKey: KEY }],
  cancelLink: [FILE],
  replaceLink: [{ fileId: FILE, approveOwn: true, idempotencyKey: KEY }],
  linkCopied: [FILE],
  deskList: [],
  deskFile: [FILE],
  deskStatus: [FILE],
  deskSellStop: [],
  deskUnread: [],
  deskSales: [{ reviewed: false, range: { from: "2026-12-01", to: "2026-12-25" }, soldBy: OTHER, page: 2 }],
  markReviewed: [FILE, "Looks right"],
};

/** Each object an action takes, with a staff code slipped into it. */
const withCode = (field: string): [string, unknown[]][] => {
  const code = { [field]: STAFF_CODE };
  return [
    ["createBooking", [{ ...client, idempotencyKey: KEY, ...code }]],
    ["updateClient", [FILE, { ...client, ...code }]],
    ["updateDraft", [FILE, { lines: [line], ...code }]],
    ["updateDraft", [FILE, { lines: [{ ...line, ...code }] }]],
    ["updateDraft", [FILE, { lines: [{ ...line, pickup: { ...pickup, ...code } }] }]],
    ["getOffer", [{ ...offer, ...code }]],
    ["startTimes", [{ ...offer, serviceDate: "2030-01-15", ...code }]],
    ["pickupHotels", [{ ...offer, ...code }, "zz"]],
    ["takePayment", [{ fileId: FILE, quoteId: OTHER, ...code }]],
    ["sendPaymentLink", [{ fileId: FILE, quoteId: OTHER, idempotencyKey: KEY, ...code }]],
    ["replaceLink", [{ fileId: FILE, idempotencyKey: KEY, ...code }]],
    ["deskSales", [{ reviewed: false, ...code }]],
  ];
};

beforeEach(() => {
  h.calls.length = 0;
  h.answers.clear();
  h.requireCookies.mockReset().mockResolvedValue({ actor: { type: "admin", id: OTHER, roles: ["admin"], permissions: new Set() }, sessionId: "zz-session" });
  h.stepUp.mockReset().mockRejectedValue(Errors.totpRequired());
});

describe("no staff codes in the Desk actions", () => {
  it("the list below holds every action, so a new one cannot be left out", () => {
    expect([...Object.keys(ACCEPTED), "closeDeskOrder"].sort()).toEqual(Object.keys(actions).sort());
  });

  it.each(Object.entries(ACCEPTED))("%s answers without asking for one, and passes none on", async (name, args) => {
    // One more argument than the action has: a server action can be called with anything.
    const answer = await actions[name](...args, STAFF_CODE);
    expect(answer).toEqual({ ok: true, data: undefined });
    expect(h.stepUp).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(1);
    expect(JSON.stringify(h.calls)).not.toContain(STAFF_CODE);
  });

  describe.each(["totpCode", "code"])("a field named %s", (field) => {
    it.each(withCode(field))("is refused by %s, and nothing is done", async (name, args) => {
      expect(await actions[name](...args)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
      expect(h.calls).toEqual([]);
    });
  });

  it("every object an action takes is in the refusal list", () => {
    const takesObject = Object.entries(ACCEPTED).filter(([, args]) => args.some((a) => typeof a === "object")).map(([name]) => name);
    expect([...new Set(withCode("code").map(([name]) => name))].sort()).toEqual(takesObject.sort());
  });

  it("the order close is the one that needs a code", async () => {
    expect(await actions.closeDeskOrder(FILE)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(h.calls).toEqual([]);
    expect(await actions.closeDeskOrder(FILE, STAFF_CODE)).toMatchObject({ ok: true });
    expect(h.calls).toMatchObject([{ method: "closeOrder", args: [{ id: OTHER }, FILE, STAFF_CODE] }]);
  });
});

describe("the phone match", () => {
  const lead = { id: FILE, reference: "INQ-000001", name: "ZZ Client", phoneMasked: "+971", note: "", deskFile: true };

  it("says when the sale of a Desk file is finished, and asks that of a Desk file only", async () => {
    h.answers.set("leadForPhone", lead).set("sold", true);
    expect(await actions.leadForPhone(client.phoneE164)).toEqual({ ok: true, data: { ...lead, sold: true } });
    expect(h.calls.map((c) => c.method)).toEqual(["leadForPhone", "sold"]);

    h.calls.length = 0;
    h.answers.set("leadForPhone", { ...lead, deskFile: false });
    expect(await actions.leadForPhone(client.phoneE164)).toEqual({ ok: true, data: { ...lead, deskFile: false } });
    expect(h.calls.map((c) => c.method)).toEqual(["leadForPhone"]);
  });
});
