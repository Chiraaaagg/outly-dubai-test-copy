import { describe, expect, it } from "vitest";
import { changedByHand, freshDelayMs } from "../keep-fresh-rules";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-23T10:00:00.000Z");

describe("how often an open order page looks for changes", () => {
  it("every 15 seconds while a cancellation waits, then every minute, and every 5 minutes once the activity is over", () => {
    expect([0, 9, 10, 600].map((m) => freshDelayMs(true, m * MINUTE, "2026-12-25", NOW))).toEqual([15_000, 15_000, MINUTE, MINUTE]);
    expect([0, 10, 600].map((m) => freshDelayMs(true, m * MINUTE, "2026-12-01", NOW))).toEqual([5 * MINUTE, 5 * MINUTE, 5 * MINUTE]);
  });

  it("otherwise quietly, and not at all once the activity is over", () => {
    expect([0, 10, 60].map((m) => freshDelayMs(false, m * MINUTE, "2026-12-25", NOW))).toEqual([MINUTE, 2 * MINUTE, 5 * MINUTE]);
    expect(freshDelayMs(false, 0, "2026-12-01", NOW)).toBeNull();
    expect(freshDelayMs(false, 0, null, NOW)).toBeNull();
  });
});

describe("a field someone has used stops the refresh", () => {
  const options = (chosen: number) => [0, 1, 2].map((i) => ({ defaultSelected: i === chosen }));

  it("typed text, a chosen option, a changed tick", () => {
    expect(changedByHand({ type: "text", value: "TD-12" })).toBe(true);
    expect(changedByHand({ type: "select-one", value: "b", options: options(-1), selectedIndex: 1 })).toBe(true);
    expect(changedByHand({ type: "select-one", value: "a", options: options(2), selectedIndex: 0 })).toBe(true);
    expect(changedByHand({ type: "radio", value: "handled_offline", checked: true, defaultChecked: false })).toBe(true);
  });

  it("a prefilled field counts only once it differs from what the page put there", () => {
    const percent = (value: string, prefilled: string) => changedByHand({ type: "number", value, dataset: { prefilled } });
    expect(percent("40", "40")).toBe(false);
    expect(percent("0", "0")).toBe(false);
    expect(percent("", "")).toBe(false);
    expect(percent("30", "40")).toBe(true);
    expect(percent("40", "")).toBe(true);
    // Emptied to type another one.
    expect(percent("", "40")).toBe(true);
    // Any other field, also one that React controls, says nothing about itself: typed text counts.
    expect(changedByHand({ type: "text", value: "call 12", dataset: {} })).toBe(true);
  });

  it("not a hidden value, nor a field as the page drew it", () => {
    expect(changedByHand({ type: "hidden", value: "order-1" })).toBe(false);
    expect(changedByHand({ type: "text", value: "" })).toBe(false);
    expect(changedByHand({ type: "select-one", value: "a", options: options(-1), selectedIndex: 0 })).toBe(false);
    expect(changedByHand({ type: "select-one", value: "c", options: options(2), selectedIndex: 2 })).toBe(false);
    expect(changedByHand({ type: "radio", value: "declined", checked: true, defaultChecked: true })).toBe(false);
  });
});
