import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onTabReturn, startPoll } from "../use-poll";

/** The quiet refresh: it runs while the tab is in front, never while it is hidden, and once on return. */

function tab() {
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: string, l: () => void) => void listeners.add(l),
    removeEventListener: (_: string, l: () => void) => void listeners.delete(l),
  };
  const turn = (state: DocumentVisibilityState) => {
    page.visibilityState = state;
    listeners.forEach((l) => l());
  };
  return { page: page as unknown as Document, turn, listeners };
}

describe("startPoll", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("asks at each interval, stops when hidden, and asks at once on return", () => {
    const { page, turn } = tab();
    const run = vi.fn();
    const stop = startPoll(page, run, 1000);
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(2);
    turn("hidden");
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(2);
    turn("visible");
    expect(run).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(4);
    stop();
  });

  it("does not start in a tab that opens hidden", () => {
    const { page, turn } = tab();
    turn("hidden");
    const run = vi.fn();
    startPoll(page, run, 1000);
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
  });

  it("with nothing waiting it keeps no timer, only the return to the tab", () => {
    const { page, turn } = tab();
    const run = vi.fn();
    startPoll(page, run, null);
    vi.advanceTimersByTime(60_000);
    expect(run).not.toHaveBeenCalled();
    turn("visible");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("stop leaves no timer and no listener", () => {
    const { page, listeners } = tab();
    const run = vi.fn();
    startPoll(page, run, 1000)();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });
});

describe("onTabReturn", () => {
  it("says so when the tab is shown and when its window gets the focus, never for a hidden tab, and leaves no listener", () => {
    const { page, turn, listeners } = tab();
    const win = tab();
    const back = vi.fn();
    const away = vi.fn();
    const stop = onTabReturn(page, win.page as unknown as Window, back, away);
    const focus = () => win.listeners.forEach((l) => l());
    expect(back).not.toHaveBeenCalled();
    focus();
    expect(back).toHaveBeenCalledTimes(1);
    turn("hidden");
    focus();
    expect([back.mock.calls.length, away.mock.calls.length]).toEqual([1, 1]);
    turn("visible");
    expect([back.mock.calls.length, away.mock.calls.length]).toEqual([2, 1]);
    stop();
    expect([listeners.size, win.listeners.size]).toEqual([0, 0]);
  });
});
