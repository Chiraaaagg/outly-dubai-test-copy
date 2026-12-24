import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayLinkState } from "@/lib/pay-link";
import { canPay, dubaiDayTime, refreshDelayMs, refreshesItself, refreshWhileVisible } from "../pay-state";

/** The page asks again politely: slower and slower, never while hidden, never in a final state. */

function fakeDocument() {
  let listener: (() => void) | null = null;
  return {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: string, fn: () => void) => void (listener = fn),
    removeEventListener: () => void (listener = null),
    show(next: DocumentVisibilityState) {
      this.visibilityState = next;
      listener?.();
    },
    get listening() {
      return listener !== null;
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("which states ask again", () => {
  it("only paying, paid, booked and a cancellation in progress", () => {
    const all: PayLinkState[] = ["open", "paying", "paid", "booked", "ticket_ready", "cancelling", "not_booked_released", "not_booked_refunded", "cancelled_refunding", "ended", "replaced", "changed", "unavailable"];
    expect(all.filter(refreshesItself)).toEqual(["paying", "paid", "booked", "cancelling"]);
  });

  it("the pay button shows for open, and for paying unless we just came back from paying", () => {
    expect(canPay("open", null)).toBe(true);
    expect(canPay("paying", null)).toBe(true);
    expect(canPay("paying", "cancel")).toBe(true);
    expect(canPay("paying", "success")).toBe(false);
    expect(canPay("paid", null)).toBe(false);
  });
});

describe("refreshWhileVisible", () => {
  const start = (doc: ReturnType<typeof fakeDocument>, refresh: () => Promise<boolean>) =>
    refreshWhileVisible(refresh, doc as unknown as Document);

  it("slows down to once a minute", () => {
    const delays = Array.from({ length: 12 }, (_, i) => refreshDelayMs(i));
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(delays[0]).toBe(3_000);
    expect(delays.at(-1)).toBe(60_000);
  });

  it("rests while the tab is hidden and asks soon after it comes back", async () => {
    const doc = fakeDocument();
    const refresh = vi.fn(async () => true);
    const stop = start(doc, refresh);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.show("hidden");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.show("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it("switching tabs quickly does not send a burst", async () => {
    const doc = fakeDocument();
    const refresh = vi.fn(async () => true);
    const stop = start(doc, refresh);
    await vi.advanceTimersByTimeAsync(3_000);
    for (let i = 0; i < 10; i++) {
      doc.show("hidden");
      doc.show("visible");
    }
    await vi.advanceTimersByTimeAsync(2_900);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it("backs off faster without an answer, and never overlaps", async () => {
    const doc = fakeDocument();
    const failing = vi.fn(async () => false);
    const stop = start(doc, failing);
    await vi.advanceTimersByTimeAsync(3_000 + 4_900);
    expect(failing).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(failing).toHaveBeenCalledTimes(2);
    stop();

    const never = vi.fn(() => new Promise<boolean>(() => {}));
    const stopNever = start(doc, never);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(never).toHaveBeenCalledTimes(1);
    stopNever();
  });

  it("stops for good", async () => {
    const doc = fakeDocument();
    const refresh = vi.fn(async () => true);
    start(doc, refresh)();
    expect(doc.listening).toBe(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("dubaiDayTime", () => {
  it("shows Dubai's day and time", () => {
    expect(dubaiDayTime("2026-12-25T20:30:00.000Z")).toBe("Sat 26 Dec, 00:30");
    expect(dubaiDayTime("not a time")).toBe("not a time");
  });
});
