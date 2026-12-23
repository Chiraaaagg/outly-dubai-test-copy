import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The browser API client adds the GA4 client and session ids to the
 * checkout and inquiry requests (analytics plan batch O2), and only the ids
 * that are known: without measurement consent or under an ad blocker the
 * request bodies stay exactly as they were before O2. Synthetic ids only.
 */

const ga = vi.hoisted(() => ({ ids: { clientId: null as string | null, sessionId: null as string | null } }));
vi.mock("../ga-ids", () => ({ getGaIds: vi.fn(async () => ga.ids) }));

const { startCheckout, submitInquiry } = await import("../api");

const checkoutInput = {
  quoteId: "0190a000-0000-7000-8000-0000000000f1",
  verificationId: "0190a000-0000-7000-8000-0000000000c1",
  method: "card",
  traveller: { fullName: "Synthetic Traveller", phoneE164: null, email: "traveller@example.test" },
};

const inquiryInput = {
  items: [],
  leadName: "Synthetic Lead",
  leadPhone: "5550100017",
  countryCode: "+91",
  datesFlexible: true,
  currency: "INR" as const,
  source: "inquiry_form" as const,
  whatsappConsent: true,
};

let bodies: Record<string, unknown>[];

beforeEach(() => {
  bodies = [];
  ga.ids = { clientId: null, sessionId: null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ orderReference: "OUT-TEST01", redirectUrl: "https://fake.invalid/pay", id: "x", reference: "INQ-000017" }), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GA ids on checkout and inquiry requests", () => {
  it("startCheckout: no GA keys at all when the ids are unknown", async () => {
    await startCheckout(checkoutInput);
    expect(bodies).toEqual([checkoutInput]);
  });

  it("startCheckout: both ids when known, only the client id when the session is unknown", async () => {
    ga.ids = { clientId: "1234567890.1700000000", sessionId: "1700000001" };
    await startCheckout(checkoutInput);
    ga.ids = { clientId: "1234567890.1700000000", sessionId: null };
    await startCheckout(checkoutInput);
    expect(bodies).toEqual([
      { ...checkoutInput, gaClientId: "1234567890.1700000000", gaSessionId: "1700000001" },
      { ...checkoutInput, gaClientId: "1234567890.1700000000" },
    ]);
  });

  it("submitInquiry: no GA keys when unknown; the known ids otherwise", async () => {
    await submitInquiry(inquiryInput);
    ga.ids = { clientId: null, sessionId: "1700000001" };
    await submitInquiry(inquiryInput);
    expect(bodies[0]).not.toHaveProperty("gaClientId");
    expect(bodies[0]).not.toHaveProperty("gaSessionId");
    expect(bodies[1]).not.toHaveProperty("gaClientId");
    expect(bodies[1]).toMatchObject({ gaSessionId: "1700000001" });
  });
});
