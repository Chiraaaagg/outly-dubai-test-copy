import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_VERSION } from "@/lib/consent";

/**
 * `POST /api/inquiries` with the inquiry service replaced (analytics plan
 * batch O2): the route hands the service the consent snapshot and analytics
 * ids read from this request's own cookies, never from the body alone, and
 * the ids never reach the response. Synthetic ids only; nothing is written.
 */

const INQUIRY_ID = "0190a000-0000-7000-8000-0000000000e1";
const AID = "0190a000-0000-7000-8000-0000000000aa";

const state = vi.hoisted(() => ({ createCalls: [] as { body: unknown; ctx: Record<string, unknown> }[] }));

vi.mock("@/server/lib/logger", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/server/services/customer-auth.service", () => ({ customerAuthService: { resolveRequest: vi.fn(async () => null) } }));
vi.mock("@/server/services/inquiry-receipt.service", () => ({ inquiryReceipt: { sign: vi.fn(() => null) } }));
vi.mock("@/server/services/inquiry.service", () => ({
  inquiryNeedsVerification: () => false,
  verifiedInquiriesEnforced: () => false,
  inquiryService: {
    create: vi.fn(async (body: unknown, ctx: Record<string, unknown>) => {
      state.createCalls.push({ body, ctx });
      return { id: INQUIRY_ID, reference: "INQ-000017", status: "new" };
    }),
  },
}));

const { POST } = await import("../route");

const goodBody = {
  items: [],
  leadName: "Synthetic Lead",
  leadPhone: "5550100017",
  countryCode: "+91",
  datesFlexible: true,
  currency: "INR",
  source: "inquiry_form",
  whatsappConsent: true,
  anonId: AID,
};

const consent = (measurement: boolean) => `outlyy_consent=${encodeURIComponent(JSON.stringify({ v: CONSENT_VERSION, measurement, marketing: false, at: "2026-12-08T00:00:00.000Z" }))}`;

async function call(body: Record<string, unknown>, cookie?: string) {
  const req = new NextRequest("http://localhost:3000/api/inquiries", {
    method: "POST",
    headers: { origin: "http://localhost:3000", "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const res = await POST(req, undefined as never);
  return { status: res.status, text: await res.text() };
}

const analyticsOf = () => state.createCalls[0]?.ctx.analytics;

beforeEach(() => {
  state.createCalls = [];
});

describe("POST /api/inquiries: analytics snapshot for the inquiry (analytics plan O2)", () => {
  it("without measurement consent: a false snapshot and no ids, even when the body and cookies carry them", async () => {
    const r = await call({ ...goodBody, gaClientId: "1234567890.1700000000", gaSessionId: "1700000000" }, `${consent(false)}; outlyy_aid=${AID}; _ga=GA1.1.1234567890.1700000000`);
    expect(r.status).toBe(201);
    expect(analyticsOf()).toEqual({ analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });
  });

  it("no consent cookie at all: the same false snapshot", async () => {
    await call({ ...goodBody, gaClientId: "1234567890.1700000000" });
    expect(analyticsOf()).toEqual({ analyticsConsent: false, gaClientId: null, gaSessionId: null, analyticsAid: null });
  });

  it("with consent: the body's GA ids and the outlyy_aid cookie", async () => {
    await call({ ...goodBody, gaClientId: "1234567890.1700000000", gaSessionId: "1700000001" }, `${consent(true)}; outlyy_aid=${AID}`);
    expect(analyticsOf()).toEqual({ analyticsConsent: true, gaClientId: "1234567890.1700000000", gaSessionId: "1700000001", analyticsAid: AID });
  });

  it("with consent and no GA ids in the body (ad blocker, or the new client leaving them out): the _ga cookies; the body anonId when there is no aid cookie", async () => {
    await call({ ...goodBody }, `${consent(true)}; _ga=GA1.1.987654321.1700000002`);
    expect(analyticsOf()).toEqual({ analyticsConsent: true, gaClientId: "987654321.1700000002", gaSessionId: null, analyticsAid: AID });
  });

  it("ids of the wrong shape are dropped, and none reach the response", async () => {
    const r = await call({ ...goodBody, gaClientId: "someone@example.test", gaSessionId: "17x" }, consent(true));
    expect(analyticsOf()).toMatchObject({ analyticsConsent: true, gaClientId: null, gaSessionId: null });
    expect(r.text).not.toContain(AID);
    expect(r.text).not.toContain("1700000");
  });
});
