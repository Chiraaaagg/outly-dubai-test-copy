import { describe, expect, it } from "vitest";
import { must } from "../invariant";

describe("must", () => {
  it("returns a present value unchanged", () => {
    const value = { id: 1 };
    expect(must(value, "missing")).toBe(value);
  });

  it("keeps falsy values that are not null or undefined", () => {
    expect(must(0, "missing")).toBe(0);
    expect(must("", "missing")).toBe("");
    expect(must(false, "missing")).toBe(false);
    expect(Number.isNaN(must(Number.NaN, "missing"))).toBe(true);
  });

  it("throws with the given message for null and undefined", () => {
    expect(() => must(null, "row missing")).toThrow(new Error("row missing"));
    expect(() => must(undefined, "first item missing")).toThrow(new Error("first item missing"));
  });
});
