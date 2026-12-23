import { afterEach, describe, expect, it, vi } from "vitest";
import { DESK_STEP_CAP_MS, deskUpkeep, runBookingTick, type BookingTickOptions } from "../booking-tick";

/**
 * The staff Desk step in the booking tick (plan 31 §2.26): ended payment links,
 * then timed alerts. It is housekeeping behind the two booking steps, so the
 * things worth proving are that it can never delay, fail or reorder them, and
 * that one half failing leaves the other.
 */

const desk = vi.hoisted(() => ({ order: [] as string[], linksFail: false, alertsFail: false }));
vi.mock("../../staffdesk/desk-pay-link.service", () => ({
  deskPayLinkService: {
    closeEnded: async () => {
      desk.order.push("links");
      if (desk.linksFail) throw new Error("synthetic");
      return 2;
    },
  },
}));
vi.mock("../../staffdesk/desk-status.service", () => ({
  deskStatusService: {
    sweepAlerts: async () => {
      desk.order.push("alerts");
      if (desk.alertsFail) throw new Error("synthetic");
      return 1;
    },
  },
}));

const DONE = { linksClosed: 3, alertsRaised: 0 };

const OPTIONS: BookingTickOptions = {
  budgetMs: 270_000,
  paymentsCapMs: 45_000,
  mutationWindowMs: 270_000,
  killMs: 300_000,
  mutationEndBeforeKillMs: 10_000,
  mutationStartMarginMs: 30_000,
};

const booking = (order: string[]) => ({
  payments: async () => {
    order.push("payments");
    return { processed: 1 };
  },
  supplier: async () => {
    order.push("supplier");
    return { processed: [] };
  },
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(desk, { order: [], linksFail: false, alertsFail: false });
});

describe("booking tick: staff Desk step", () => {
  it("runs last, after both booking steps, and reports what it did", async () => {
    const order: string[] = [];
    const result = await runBookingTick({ ...booking(order), desk: async () => (order.push("desk"), DONE) }, OPTIONS);
    expect(order).toEqual(["payments", "supplier", "desk"]);
    expect(result).toMatchObject({ ok: true, desk: DONE });
  });

  it("a failure is not a failure of the tick", async () => {
    for (const desk of [async () => Promise.reject(new Error("synthetic")), () => { throw new Error("synthetic, before any await"); }]) {
      const result = await runBookingTick({ ...booking([]), desk }, OPTIONS);
      expect(result.ok).toBe(true);
      expect(result.desk).toBeNull();
    }
  });

  it("a failed booking step stays failed when the Desk step succeeds", async () => {
    const steps = { ...booking([]), payments: async () => Promise.reject(new Error("synthetic")), desk: async () => DONE };
    expect(await runBookingTick(steps, OPTIONS)).toMatchObject({ ok: false, payments: { ok: false }, supplier: { ok: true }, desk: DONE });
  });

  it("a step that hangs is waited for at most the cap", async () => {
    vi.useFakeTimers();
    let done = false;
    const run = runBookingTick({ ...booking([]), desk: () => new Promise<never>(() => {}) }, OPTIONS).then((r) => ((done = true), r));
    await vi.advanceTimersByTimeAsync(DESK_STEP_CAP_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toMatchObject({ ok: true, desk: null });
  });

  it("is skipped when the booking steps used the tick's time", async () => {
    let now = 0;
    const step = vi.fn(async () => DONE);
    const steps = { ...booking([]), supplier: async () => ((now = OPTIONS.budgetMs), { processed: [] }), desk: step };
    const result = await runBookingTick(steps, { ...OPTIONS, clock: () => now });
    expect(step).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, desk: null });
  });

  it("a tick without the step answers exactly as before", async () => {
    expect(await runBookingTick(booking([]), OPTIONS)).not.toHaveProperty("desk");
  });

  it("closes links first, then raises alerts, and one failing never skips the other", async () => {
    expect(await deskUpkeep()).toEqual({ linksClosed: 2, alertsRaised: 1 });
    expect(desk.order).toEqual(["links", "alerts"]);
    desk.linksFail = true;
    expect(await deskUpkeep()).toEqual({ linksClosed: null, alertsRaised: 1 });
    desk.linksFail = false;
    desk.alertsFail = true;
    expect(await deskUpkeep()).toEqual({ linksClosed: 2, alertsRaised: null });
  });
});
