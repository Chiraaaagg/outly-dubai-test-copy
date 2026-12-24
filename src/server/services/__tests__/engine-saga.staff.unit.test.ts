import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAppError } from "../../lib/errors";
import { storedOffer, storedSlot } from "../../suppliers/__tests__/fixtures/traveldesk-terms";

/**
 * engineSagaApi for a Desk sale (doc 31 §2.2, origin guard §2.24): a
 * `staff_desk` item is booked through `createStaffIntent` on its unrevoked
 * authorisation, under its own key; a public item never touches that path.
 * The database module and the engine are replaced. Synthetic ids and amounts.
 */

vi.mock("../../lib/db", () => ({ prisma: {}, TX_OPTIONS: {} }));
const engine = vi.hoisted(() => ({
  createIntent: vi.fn(async (_tx: unknown, _input: Record<string, unknown>, _opts: unknown) => ({ id: "sb-public" })),
  createStaffIntent: vi.fn(async (_tx: unknown, _input: Record<string, unknown>, _authorisationId: string, _opts: unknown) => ({ id: "sb-staff" })),
  confirmIfPaid: vi.fn(async (_id: string, _deps: unknown) => "confirm_queued"),
}));
vi.mock("../supplier-booking.service", () => ({
  TRAVELDESK_SUPPLIER_CODE: "traveldesk",
  bookingAccountId: (environment: string, pinned: string | null) => pinned ?? (environment === "test" ? "default" : null),
  supplierBookingService: engine,
}));

const { createEngineSagaApi } = await import("../engine-saga.service");

const ORDER = "0190a000-0000-7000-8000-000000000001";
const ITEM = "0190a000-0000-7000-8000-000000000002";
const QUOTE = "0190a000-0000-7000-8000-000000000003";
const MAPPING = "0190a000-0000-7000-8000-000000000004";
const AUTHORISATION = "0190a000-0000-7000-8000-000000000005";
const HASH = "a".repeat(64);

const LINE = {
  index: 0,
  mappingId: MAPPING,
  approvedOfferHash: HASH,
  supplierEnvironment: "test",
  supplierAccountId: "default",
  serviceDate: "2026-11-12",
  slotRef: "11@21:00",
  units: { adult: 2 },
  unitDefinitions: [{ unitId: "adult", supplierUnit: "adult" }],
  pickup: null,
  supplierNetAedMinor: "30000",
  supplierNetUsdMinor: "8200",
};

function fakeTx(origin: string, authorisation: { id: string } | null = { id: AUTHORISATION }) {
  const findAuthorisation = vi.fn(async (_args: unknown) => authorisation);
  return {
    findAuthorisation,
    tx: {
      orderItem: {
        findUnique: async () => ({ orderId: ORDER, quoteId: QUOTE, mappingId: MAPPING, fulfilmentOrigin: origin, serviceDate: new Date("2026-11-12T00:00:00Z"), order: { leadName: "Synthetic Lead" } }),
      },
      quote: { findUnique: async () => ({ usedByOrderId: ORDER, lines: [LINE] }) },
      productSupplierMapping: {
        findUnique: async () => ({
          id: MAPPING,
          isActive: true,
          environment: "test",
          approvedOfferHash: HASH,
          approvedSlotHours: 2,
          supplierId: "sup-1",
          supplierOfferId: "501",
          externalRef: { tourId: 3001, offerId: 501, bookingKind: "live_book", isExternal: false },
          supplier: { code: "traveldesk", adapter: "traveldesk" },
        }),
      },
      supplierCatalogueItem: {
        findUnique: async () => ({ payload: storedOffer({ timeSlots: [storedSlot()] }), removedAt: null }),
        findMany: async () => [{ externalId: "501", parentExternalId: "3001" }],
      },
      supplierCapabilityFlag: { findMany: async () => [{ classKey: "live.fixed_slot_single.self.internal.per_person", enabled: true, requiresOfferEvidence: false }] },
      supplierOfferEnablement: { findMany: async () => [] },
      supplierClassProof: { findMany: async () => [] },
      staffBookingAuthorisation: { findFirst: findAuthorisation },
    },
  };
}

const staff = { validFor: async () => null, gatewayEvidenceFor: async () => null, receiptEvidenceFor: async () => null };
const payments = { capturedFor: async () => null };
const api = createEngineSagaApi({ config: () => ({ environment: "test", agencyId: null, mutationTimeoutMs: 150_000 }), payments, staff });
const ids = { orderId: ORDER, orderItemId: ITEM, quoteId: QUOTE };

describe("engineSagaApi for a Desk sale", () => {
  beforeEach(() => {
    engine.createIntent.mockClear();
    engine.createStaffIntent.mockClear();
    engine.confirmIfPaid.mockClear();
  });

  it("books a staff_desk item on its unrevoked authorisation, under the desk key, in the caller's transaction", async () => {
    const { tx, findAuthorisation } = fakeTx("staff_desk");
    expect(await api.startAttempt(tx, ids)).toEqual({ supplierBookingId: "sb-staff" });
    expect(engine.createIntent).not.toHaveBeenCalled();
    const [passedTx, input, authorisationId] = engine.createStaffIntent.mock.calls[0];
    expect(passedTx).toBe(tx);
    expect(authorisationId).toBe(AUTHORISATION);
    expect(input).toMatchObject({
      idempotencyKey: `desk:${ORDER}:item:${ITEM}:try:1`,
      fulfilmentOrigin: "staff_desk",
      mode: "two_step",
      afterReserve: "await_payment",
      quoteId: QUOTE,
      expectedNetMinor: 30_000n,
      expectedNetUsdMinor: 8_200n,
    });
    expect(findAuthorisation).toHaveBeenCalledWith(expect.objectContaining({ where: { orderItemId: ITEM, revokedAt: null } }));
  });

  it("refuses with a 4xx when the authorisation is missing or was revoked before the payment arrived", async () => {
    const e = await api.startAttempt(fakeTx("staff_desk", null).tx, ids).catch((x) => x);
    expect(isAppError(e) && e.status).toBe(409);
    expect(isAppError(e) && e.details).toMatchObject({ reason: "staff_authorisation_missing" });
    expect(engine.createStaffIntent).not.toHaveBeenCalled();
  });

  it("a public item keeps its key and origin and never asks for an authorisation; other origins stay refused", async () => {
    const pub = fakeTx("instant_checkout");
    expect(await api.startAttempt(pub.tx, ids)).toEqual({ supplierBookingId: "sb-public" });
    expect(engine.createIntent.mock.calls[0][1]).toMatchObject({ idempotencyKey: `order:${ORDER}:item:${ITEM}:try:1`, fulfilmentOrigin: "instant_checkout" });
    expect(pub.findAuthorisation).not.toHaveBeenCalled();
    expect(engine.createStaffIntent).not.toHaveBeenCalled();
    for (const origin of ["assisted_conversion", "something_else"]) {
      const e = await api.startAttempt(fakeTx(origin).tx, ids).catch((x) => x);
      expect(isAppError(e) && e.details).toMatchObject({ reason: "not_instant_checkout" });
    }
  });

  it("confirmIfPaid hands the engine both ports", async () => {
    expect(await api.confirmIfPaid("sb-1")).toBe("queued");
    expect(engine.confirmIfPaid).toHaveBeenCalledWith("sb-1", expect.objectContaining({ payments, staff }));
  });
});
