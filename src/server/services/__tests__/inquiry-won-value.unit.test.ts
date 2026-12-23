import { describe, expect, it, vi } from "vitest";

/**
 * The won value of the reports is one INR figure. A Desk sale is charged in dirhams only,
 * so its order holds `totalInr = 0`: it is valued at the stored rate instead of at nothing.
 * Every other lead counts exactly as before. Pure; synthetic amounts.
 */

vi.mock("../../lib/db", () => ({ prisma: {}, TX_OPTIONS: {} }));

const { wonValueInrMinor } = await import("../inquiry.service");

const RATE = 2_500n; // 25.00 INR per AED
const desk = { totalInr: 0n, totalAed: 20_000n, currency: "AED" as const, rail: "assisted" as const, paymentCollection: "gateway" as const };

describe("wonValueInrMinor", () => {
  it("values a Desk sale in dirhams at the stored rate", () => {
    expect(wonValueInrMinor({ indicativeTotalInr: 1n, convertedOrder: desk }, RATE)).toBe(500_000n);
  });

  it("adds nothing for it without a rate: never a guess", () => {
    expect(wonValueInrMinor({ indicativeTotalInr: 1n, convertedOrder: desk }, null)).toBe(0n);
  });

  it("leaves a Desk sale in rupees, a manual conversion and a lead without an order as they were", () => {
    expect(wonValueInrMinor({ indicativeTotalInr: 1n, convertedOrder: { ...desk, currency: "INR", totalInr: 510_000n, totalAed: 0n } }, RATE)).toBe(510_000n);
    expect(wonValueInrMinor({ indicativeTotalInr: 1n, convertedOrder: { ...desk, paymentCollection: "manual_link", totalInr: 777_700n } }, RATE)).toBe(777_700n);
    expect(wonValueInrMinor({ indicativeTotalInr: 640_000n, convertedOrder: null }, RATE)).toBe(640_000n);
  });
});
