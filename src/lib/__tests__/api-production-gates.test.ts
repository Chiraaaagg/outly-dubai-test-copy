import { afterEach, describe, expect, it, vi } from "vitest";
import { currentScenario, mocksAllowed } from "../api/client";
import { submitInquiry, type SubmitInquiryInput } from "../api";

/**
 * Production gate on the browser API client (doc 22 B0 gate 5c): `?mock=`
 * scenarios are ignored in a production build except on /design-system
 * (PRD-14). The mocked fulfilment calls that gate 5d refused in production
 * were removed with no caller left (quality batch E).
 *
 * `process.env.NODE_ENV` is what Next inlines into the client bundle, so the
 * tests stub it per case.
 */

function at(url: string) {
  const u = new URL(url, "https://outlyy.test");
  vi.stubGlobal("window", { location: { pathname: u.pathname, search: u.search } });
}

const inquiry: SubmitInquiryInput = {
  items: [],
  leadName: "Test Lead",
  leadPhone: "500000000",
  countryCode: "+971",
  datesFlexible: true,
  currency: "AED",
  source: "web",
  whatsappConsent: false,
} as unknown as SubmitInquiryInput;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("currentScenario (PRD-14)", () => {
  it("honours ?mock= outside production builds", () => {
    vi.stubEnv("NODE_ENV", "development");
    at("/inquiry?mock=error");
    expect(mocksAllowed()).toBe(true);
    expect(currentScenario()).toBe("error");
  });

  it("returns ok in a production build, whatever ?mock= says", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(mocksAllowed()).toBe(false);
    for (const url of ["/inquiry?mock=error", "/checkout?mock=supplier_pending", "/?mock=offline", "/design-systemx?mock=error"]) {
      at(url);
      expect(currentScenario()).toBe("ok");
    }
  });

  it("still honours ?mock= on /design-system in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    at("/design-system?mock=slow");
    expect(currentScenario()).toBe("slow");
    at("/design-system/states?mock=error");
    expect(currentScenario()).toBe("error");
  });

  it("returns ok on the server and for unknown values", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(currentScenario()).toBe("ok"); // no window
    at("/inquiry?mock=not-a-scenario");
    expect(currentScenario()).toBe("ok");
  });

  it("sends a real inquiry in production even with ?mock=error on the link", async () => {
    vi.stubEnv("NODE_ENV", "production");
    at("/inquiry?mock=error");
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ reference: "INQ-TEST01", slaDueAt: "2026-11-01T10:00:00.000Z", agent: {}, outOfHours: false }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await submitInquiry(inquiry);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe("/api/inquiries");
    expect(result.reference).toBe("INQ-TEST01");
  });
});
