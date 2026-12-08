import { describe, expect, it } from "vitest";
import { CART_HEADING_ID, focusAfterRemoval, removeButtonId } from "../cart-focus";

/**
 * Focus after a cart line is removed (lead integration after wave 2B): the
 * next line's Remove button in the order shown, else the previous line's,
 * else the cart heading (`null`), so focus never drops to <body>. The cart
 * page wiring is pinned in src/app/__tests__/task-pages-sweep.test.ts.
 */
describe("focusAfterRemoval", () => {
  const shown = ["a", "b", "c"];

  it("moves to the next line when there is one", () => {
    expect(focusAfterRemoval(shown, "a")).toBe("b");
    expect(focusAfterRemoval(shown, "b")).toBe("c");
  });

  it("moves to the previous line when the last one is removed", () => {
    expect(focusAfterRemoval(shown, "c")).toBe("b");
  });

  it("moves to the heading when the only line is removed", () => {
    expect(focusAfterRemoval(["a"], "a")).toBeNull();
  });

  it("follows the order shown, not the order stored", () => {
    // Stored a, b, c; shown by date as c, a, b.
    expect(focusAfterRemoval(["c", "a", "b"], "a")).toBe("b");
    expect(focusAfterRemoval(["c", "a", "b"], "b")).toBe("a");
  });

  it("falls back to the heading for a line it cannot find", () => {
    expect(focusAfterRemoval(shown, "zz")).toBeNull();
  });

  it("names the Remove button and the heading by stable ids", () => {
    expect(removeButtonId("line-1")).toBe("cart-remove-line-1");
    expect(CART_HEADING_ID).toBe("cart-title");
  });
});
