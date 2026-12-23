import { describe, expect, it, vi } from "vitest";
import type { SupplierQuoteInput } from "../../quotes/contracts";
import { offerTermsHash, slotHoursOf } from "../../suppliers/traveldesk/traveldesk.offer-terms";
import { pickupHotels, row, SERVICE_DATE, storedOffer, storedTour, ticketStock } from "../../suppliers/__tests__/fixtures/traveldesk-terms";

/**
 * The staff Desk's supplier check (plan 2.10): the website's checks and fresh reads, paid
 * for from the staff class and never from the quote share. Synthetic payloads only.
 */

vi.mock("../../lib/db", () => ({ prisma: {}, TX_OPTIONS: {} }));
vi.mock("../../lib/env", () => ({ env: () => ({}) }));

const { createSupplierQuoteService } = await import("../supplier-quote.service");
type Deps = Parameters<typeof createSupplierQuoteService>[0];
type Context = NonNullable<Awaited<ReturnType<Deps["load"]>>>;

const input: SupplierQuoteInput = { mappingId: "m-1", serviceDate: SERVICE_DATE, slotRef: "21:00", supplierUnits: { adult: 2 }, pickup: null };

function harness(offer = storedOffer(), over: Partial<Context["mapping"]> = {}) {
  const reads: string[] = [];
  const quoteTokens: string[] = [];
  const svc = createSupplierQuoteService({
    load: async () => ({
      mapping: {
        id: "m-1",
        isActive: true,
        environment: "test",
        adapter: "traveldesk",
        supplierCode: "traveldesk",
        externalRef: { tourId: 3001, offerId: 501, bookingKind: "live_book", isExternal: false },
        approvedOfferHash: offerTermsHash(offer, storedTour()),
        approvedSlotHours: slotHoursOf(offer),
        ...over,
      },
      offer: { payload: offer, removed: false },
      tour: { payload: storedTour(), removed: false },
    }),
    source: () => ({
      accountId: "acct",
      source: {
        getAvailability: async () => (reads.push("availability"), { rows: [row()] }),
        getTicketStock: async () => (reads.push("tickets"), ticketStock()),
        listPickupHotels: async () => (reads.push("hotels"), pickupHotels()),
      },
    }),
    takeQuoteReadToken: async () => (quoteTokens.push("quote"), true),
    now: () => new Date("2026-11-01T08:00:00Z"),
  });
  return { svc, reads, quoteTokens };
}

describe("supplierQuoteService.staffQuote", () => {
  it("answers as the website's quote does, on the staff token only", async () => {
    const h = harness();
    const take = vi.fn(async () => true);
    const staff = await h.svc.staffQuote(input, take);
    expect(staff.ok).toBe(true);
    expect(take).toHaveBeenCalledExactlyOnceWith("traveldesk", "test", "acct");
    expect(h.quoteTokens).toEqual([]);
    expect(await h.svc.quote(input)).toEqual(staff);
    expect(h.quoteTokens).toEqual(["quote"]);
  });

  it("a spent staff share is read_budget, with nothing read", async () => {
    const h = harness();
    expect(await h.svc.staffQuote(input, async () => false)).toEqual({ ok: false, reason: "read_budget" });
    expect(h.reads).toEqual([]);
  });

  it("the hotel list is paid for from the staff share too", async () => {
    const h = harness(storedOffer({ isDirectReporting: false }));
    const hotelRef = String(pickupHotels()[0].hotelId);
    let left = 1;
    // One token: the hotel list is read, the availability is not.
    expect(await h.svc.staffQuote({ ...input, pickup: { hotelRef } }, async () => left-- > 0)).toEqual({ ok: false, reason: "read_budget" });
    expect(h.reads).toEqual(["hotels"]);
    expect(h.quoteTokens).toEqual([]);
  });

  it("a refusal that is not about the budget keeps its own reason", async () => {
    const h = harness(storedOffer(), { isActive: false });
    expect(await h.svc.staffQuote(input, async () => false)).toEqual({ ok: false, reason: "availability_unknown" });
  });
});
