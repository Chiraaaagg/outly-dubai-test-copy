import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeskActor } from "../contracts";

/** The booking opens without its history (doc 34 §4.2): a failed read is logged, never thrown. */

const h = vi.hoisted(() => ({ count: vi.fn(), firstOrder: vi.fn(), firstItem: vi.fn(), error: vi.fn() }));
vi.mock("../../lib/db", () => ({ prisma: { order: { count: h.count, findFirst: h.firstOrder }, orderItem: { findFirst: h.firstItem } } }));
vi.mock("../../lib/logger", () => ({ log: { error: h.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const { historyFor } = await import("../desk-history");

const FILE = "0190a000-0000-7000-8000-000000000001";
const PHONE = "+447700900001";
const actor = { type: "agent", id: FILE, sessionId: FILE, roles: ["desk_agent"], permissions: new Set(["desk.use"]) } as unknown as DeskActor;
const lines = [{ productId: FILE, variantId: "std", mappingId: FILE, serviceDate: "2030-01-15", slotRef: null, units: { adult: 1 }, pickup: null }];
const NONE = { history: null, same: null };

beforeEach(() => {
  vi.resetAllMocks();
  h.count.mockResolvedValue(0);
  h.firstOrder.mockResolvedValue(null);
  h.firstItem.mockResolvedValue(null);
});

describe("historyFor", () => {
  it("answers nothing when a read fails, and logs it without the phone", async () => {
    h.firstOrder.mockRejectedValue(new Error("connection lost"));
    expect(await historyFor(actor, { fileId: FILE, phone: PHONE, lines })).toEqual(NONE);
    expect(h.error).toHaveBeenCalledWith("desk.history_failed", expect.objectContaining({ fileId: FILE }));
    expect(JSON.stringify(h.error.mock.calls)).not.toContain(PHONE);
  });

  it("asks nothing for a number that is not one", async () => {
    for (const phone of ["", "erased", "12345"]) expect(await historyFor(actor, { fileId: FILE, phone, lines })).toEqual(NONE);
    expect(h.count).not.toHaveBeenCalled();
    expect(h.firstOrder).not.toHaveBeenCalled();
    expect(h.firstItem).not.toHaveBeenCalled();
  });

  it("stops counting at 100 and reads no money, seller or contact", async () => {
    await historyFor(actor, { fileId: FILE, phone: PHONE, lines });
    expect(h.count).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
    const selected = JSON.stringify([...h.firstOrder.mock.calls, ...h.firstItem.mock.calls].map(([q]) => q.select));
    expect(selected).not.toMatch(/cost|margin|total|unit|amount|phone|email|leadName|createdByAgent/i);
  });

  it("compares no activity once the file is paid", async () => {
    await historyFor(actor, { fileId: FILE, phone: PHONE, lines: [] });
    expect(h.firstItem).not.toHaveBeenCalled();
  });
});
