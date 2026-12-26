import { beforeEach, describe, expect, it, vi } from "vitest";

/** "TravelDesk returns N%" at the edge the browser calls: what reaches the service, and what staff read when it refuses. */

const h = vi.hoisted(() => ({ recordReturned: vi.fn(), checkManual: vi.fn(), refuseManual: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/server/wiring", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("@/server/services/auth.service", () => ({ authService: { requireCookies: async () => ({ actor: { type: "admin", id: "zz-staff" } }) } }));
vi.mock("@/server/services/cancellation.service", async (original) => ({ ...(await original<object>()), cancellationService: { recordReturned: h.recordReturned, checkManual: h.checkManual, refuseManual: h.refuseManual } }));

const { checkManualCancelAction, recordReturnedAction, refuseManualCancelAction } = await import("../bookings");
const { EVIDENCE_MAX } = await import("@/server/services/ops-queue.service");

const ORDER = "0190a000-0000-7000-8000-000000000001";
const REQUEST = "0190a000-0000-7000-8000-000000000002";
const send = (percent: string | null, evidence = "zz call note 7731") => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ orderId: ORDER, requestId: REQUEST, reference: "OUT-000001", evidence })) fd.set(k, v);
  if (percent !== null) fd.set("percent", percent);
  return recordReturnedAction(null, fd);
};

describe("recordReturnedAction", () => {
  beforeEach(() => {
    h.recordReturned.mockReset();
    h.recordReturned.mockImplementation(async (_actor: unknown, input: { percent: number }) => ({ ok: true, returnedPercent: input.percent, refundMinor: String(input.percent * 450), currency: "AED" }));
  });

  it("an empty or broken percent never reaches the service, and empty never counts as 0", async () => {
    for (const percent of [null, "", "   ", "1e1", "-1", "40.5", "101", "0x10", "abc"]) {
      expect(await send(percent), String(percent)).toMatchObject({ ok: false, fields: { percent: "Enter a whole number in the allowed range" } });
    }
    expect(h.recordReturned).not.toHaveBeenCalled();
  });

  it("evidence too short or too long never reaches the service", async () => {
    for (const evidence of ["", "ab", "  ab  ", "x".repeat(EVIDENCE_MAX + 1)]) expect(await send("40", evidence), evidence.slice(0, 5)).toMatchObject({ ok: false, fields: { evidence: expect.any(String) } });
    expect(h.recordReturned).not.toHaveBeenCalled();
    expect(await send("40", "x".repeat(EVIDENCE_MAX))).toMatchObject({ ok: true });
  });

  it("a whole number goes on as a number, a typed 0 too", async () => {
    expect(await send(" 40 ")).toMatchObject({ ok: true, data: { message: "Recorded: TravelDesk returns 40%. The client gets AED 180.00.", requestId: REQUEST } });
    expect(await send("0")).toMatchObject({ ok: true, data: { message: "Recorded: TravelDesk returns nothing. No refund." } });
    expect(h.recordReturned.mock.calls.map(([, input]) => input.percent)).toEqual([40, 0]);
  });

  it("names the share and the states it is true in, so the page can drop it later", async () => {
    expect(await send("40")).toMatchObject({ data: { speaksOf: { statuses: ["requested", "refund_failed", "refund_pending", "refunded"], returned: 40 } } });
    expect(await send("0")).toMatchObject({ data: { speaksOf: { statuses: ["requested", "refund_failed", "refused"], returned: 0 } } });
    h.recordReturned.mockResolvedValue({ ok: true, returnedPercent: 0, refundMinor: "0", currency: "AED", heldBy: "refund_open" });
    expect(await send("0")).toMatchObject({ data: { speaksOf: { statuses: ["refund_failed"], returned: 0 } } });
  });

  it("a 0 that did not close the request says so and why, about the payment and not as money for this item", async () => {
    const said: string[] = [];
    for (const heldBy of ["provider_unread", "provider_mismatch", "refund_open", "money_back"]) {
      h.recordReturned.mockResolvedValue({ ok: true, returnedPercent: 0, refundMinor: "0", currency: "AED", heldBy });
      const r = await send("0");
      if (!r.ok) throw new Error(heldBy);
      expect(r.data.message, heldBy).toMatch(/^Recorded: TravelDesk returns nothing\. Not closed yet: /);
      said.push(r.data.message);
    }
    expect(new Set(said).size).toBe(said.length);
    expect(said[3]).toContain("money already went back on this payment");
    expect(said.join(" ")).not.toMatch(/to the client|[\u2013\u2014]/);
  });

  it("each refusal has its own words", async () => {
    h.recordReturned.mockResolvedValue({ ok: false, reason: "too_high", max: 75 });
    expect(await send("76")).toMatchObject({ ok: false, fields: { percent: "The client can get at most 75%" } });
    const said: string[] = [];
    for (const reason of ["started", "failed_refund", "ended", "lock_unreadable"]) {
      h.recordReturned.mockResolvedValue({ ok: false, reason });
      const r = await send("0");
      if (r.ok) throw new Error(reason);
      expect(r.message, reason).toMatch(/Nothing (changed|was recorded)\./);
      said.push(r.message);
    }
    expect(new Set(said).size).toBe(said.length);
    expect(said[1]).toContain("was started and failed");
    expect(said.join(" ")).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("checkManualCancelAction", () => {
  const check = (outcome: string) => {
    h.checkManual.mockResolvedValue({ ok: true, outcome, returnedPercent: null, maxPercent: 75, refundMinor: null, currency: "AED" });
    const fd = new FormData();
    for (const [k, v] of Object.entries({ orderId: ORDER, requestId: REQUEST, reference: "OUT-000001" })) fd.set(k, v);
    return checkManualCancelAction(null, fd);
  };

  it("a request that has moved on is a refusal, and the page is still refreshed", async () => {
    h.revalidatePath.mockClear();
    expect(await check("not_open")).toMatchObject({ ok: false, code: "CONFLICT", message: "This request is not waiting for TravelDesk any more. Nothing changed." });
    expect(h.revalidatePath).toHaveBeenCalled();
  });

  it("every other answer stays an answer", async () => {
    expect(await check("still_booked")).toMatchObject({ ok: true, data: { ended: false, requestId: REQUEST } });
    expect(await check("cancelled")).toMatchObject({ ok: true, data: { ended: true, requestId: REQUEST } });
  });
});

describe("TravelDesk shows it cancelled", () => {
  /** The same words from both buttons. */
  const said = async (r: object) => {
    const found = { ok: true, outcome: "cancelled", maxPercent: 75, returnedPercent: 40, refundMinor: "13440", currency: "AED", ...r };
    h.checkManual.mockResolvedValue(found);
    h.refuseManual.mockResolvedValue(found);
    const fd = new FormData();
    for (const [k, v] of Object.entries({ orderId: ORDER, requestId: REQUEST, reference: "OUT-000001" })) fd.set(k, v);
    const [checked, refused] = [await checkManualCancelAction(null, fd), await refuseManualCancelAction(null, fd)];
    if (!checked.ok || !refused.ok) throw new Error("refused");
    expect(refused.data).toEqual({ ...checked.data, message: `Not saved as refused. ${checked.data.message}` });
    return checked.data;
  };

  it("a refund that is open or made has already started, and never 'starts by itself'", async () => {
    expect(await said({})).toMatchObject({ message: "TravelDesk shows it cancelled. The refund of AED 134.40, 40%, starts by itself.", speaksOf: { statuses: ["requested"], returned: 40 } });
    expect(await said({ refund: "started" })).toMatchObject({ message: "TravelDesk shows it cancelled. The refund of AED 134.40, 40%, has already started.", speaksOf: { statuses: ["refund_pending", "refunded"], returned: 40 } });
    expect((await said({ refund: "started", returnedPercent: null, refundMinor: null })).message).toBe("TravelDesk shows it cancelled. The refund has already started.");
  });

  it("a request past its refund without one never promises that it starts", async () => {
    for (const share of [{}, { returnedPercent: null, refundMinor: null }]) {
      expect(await said({ refund: "not_here", ...share })).toMatchObject({ message: "TravelDesk shows it cancelled. The refund was not made here and does not start by itself.", speaksOf: { statuses: ["refund_failed", "refused"] } });
    }
    for (const refund of [undefined, "not_here"]) expect((await said({ refund, returnedPercent: 0, refundMinor: "0" })).message).toBe("TravelDesk shows it cancelled. TravelDesk returns nothing, so there is no refund.");
  });
});

describe("refuseManualCancelAction", () => {
  const refuse = (result: object) => {
    h.refuseManual.mockResolvedValue({ ok: false, ...result });
    const fd = new FormData();
    for (const [k, v] of Object.entries({ orderId: ORDER, requestId: REQUEST, reference: "OUT-000001" })) fd.set(k, v);
    return refuseManualCancelAction(null, fd);
  };

  it("an unclear answer has its own code: only a request that is gone or closed is a final refusal", async () => {
    for (const check of ["not_cancelled", "unknown", "read_failed", "busy", "payment_open", "other_account", "not_configured"]) {
      expect(await refuse({ reason: "unclear", check }), check).toMatchObject({ ok: false, code: "UNAVAILABLE", message: expect.stringContaining("Nothing changed.") });
    }
    expect(await refuse({ reason: "not_open" })).toMatchObject({ code: "CONFLICT", message: "This request is not open any more. Nothing changed." });
    expect(await refuse({ reason: "not_found" })).toMatchObject({ code: "NOT_FOUND" });
  });
});
