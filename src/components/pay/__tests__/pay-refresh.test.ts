import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayLinkState } from "@/lib/pay-link";
import { canPay, dubaiDayTime, refreshDelayMs, refreshesItself, refreshWhileVisible, watchBooked } from "../pay-state";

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
    const all: PayLinkState[] = ["open", "paying", "paid", "booked", "ticket_ready", "cancelling", "cancel_checking", "not_booked_released", "not_booked_refunded", "cancelled_refunding", "cancelled", "cancelled_returning", "ended", "replaced", "changed", "unavailable"];
    expect(all.filter(refreshesItself)).toEqual(["paying", "paid", "booked", "cancelling", "cancel_checking"]);
  });

  it("the pay button shows for open, and for paying unless we just came back from paying", () => {
    expect(canPay("open", null)).toBe(true);
    expect(canPay("paying", null)).toBe(true);
    expect(canPay("paying", "cancel")).toBe(true);
    expect(canPay("paying", "success")).toBe(false);
    expect(canPay("paid", null)).toBe(false);
  });
});

describe("watchBooked: the ticket is ready, but the booking may still be cancelled", () => {
  const DAY = "2026-12-26";
  const watch = (doc: ReturnType<typeof fakeDocument>, refresh: () => Promise<boolean>, lastDay: string | null = DAY) => watchBooked(refresh, lastDay, doc as unknown as Document);
  beforeEach(() => void vi.setSystemTime(new Date("2026-12-24T10:00:00Z")));

  it("asks once a minute, then every two, then every five", async () => {
    const refresh = vi.fn(async () => true);
    const stop = watch(fakeDocument(), refresh)!;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    const firstHour = refresh.mock.calls.length;
    expect(firstHour).toBeLessThan(40);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(refresh.mock.calls.length - firstHour).toBe(12);
    stop();
  });

  it("rests while hidden and asks at once on the return", async () => {
    const doc = fakeDocument();
    const refresh = vi.fn(async () => true);
    const stop = watch(doc, refresh)!;
    doc.show("hidden");
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(refresh).not.toHaveBeenCalled();
    doc.show("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it("stops after the day that follows the activity, and never starts later or without a day", async () => {
    const doc = fakeDocument();
    const refresh = vi.fn(async () => true);
    vi.setSystemTime(new Date("2026-12-27T19:58:30Z"));
    watch(doc, refresh);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(watch(fakeDocument(), refresh)).toBeUndefined();
    vi.setSystemTime(new Date("2026-12-24T10:00:00Z"));
    expect(watch(fakeDocument(), refresh, null)).toBeUndefined();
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
