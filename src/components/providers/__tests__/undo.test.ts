import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UNDO_TIMEOUT_MS, insertCartItemAt, insertSavedAt } from "@/components/providers/app-provider";
import type { CartItem } from "@/lib/types";

/**
 * The undo contract in the app provider (frontend review 140, Batch 2, package B2-P; plan doc 10
 * section 3.4). The provider has no render harness that can call its callbacks, so the pure helper
 * is tested directly and the callbacks are pinned on the source, as
 * src/app/checkout/__tests__/checkout-paid-empty.test.ts does for `addToCart`.
 * Synthetic cart lines; no storage, no network.
 */

const PROVIDER = "src/components/providers/app-provider.tsx";
const source = () => readFileSync(join(process.cwd(), PROVIDER), "utf8");

/** The text from `start` up to (not including) `end`, trimmed. Fails loudly when a marker is missing. */
function slice(src: string, start: string, end: string): string {
  const from = src.indexOf(start);
  const to = src.indexOf(end, from + start.length);
  expect(from, start).toBeGreaterThanOrEqual(0);
  expect(to, end).toBeGreaterThan(from);
  return src.slice(from, to).trim();
}

const line = (id: string) => ({ id, slug: `slug-${id}`, title: `Line ${id}` }) as CartItem;
const ids = (cart: CartItem[]) => cart.map((i) => i.id);

describe("insertCartItemAt (restore a removed cart line)", () => {
  const cart = [line("a"), line("b"), line("c")];

  it("puts the line back at its old position", () => {
    expect(ids(insertCartItemAt(cart, line("x"), 0))).toEqual(["x", "a", "b", "c"]);
    expect(ids(insertCartItemAt(cart, line("x"), 1))).toEqual(["a", "x", "b", "c"]);
    expect(ids(insertCartItemAt(cart, line("x"), 3))).toEqual(["a", "b", "c", "x"]);
  });

  it("clamps an index past either end (the cart may have changed since the removal)", () => {
    expect(ids(insertCartItemAt(cart, line("x"), 9))).toEqual(["a", "b", "c", "x"]);
    expect(ids(insertCartItemAt(cart, line("x"), -2))).toEqual(["x", "a", "b", "c"]);
    expect(ids(insertCartItemAt(cart, line("x"), Number.NaN))).toEqual(["a", "b", "c", "x"]);
    expect(ids(insertCartItemAt([], line("x"), 2))).toEqual(["x"]);
  });

  it("never adds a line twice: the same cart comes back", () => {
    const same = insertCartItemAt(cart, line("b"), 0);
    expect(same).toBe(cart);
  });

  it("does not change the cart it was given", () => {
    insertCartItemAt(cart, line("x"), 1);
    expect(ids(cart)).toEqual(["a", "b", "c"]);
  });
});

describe("the undo contract on AppState", () => {
  it("declares the four members of plan section 3.4", () => {
    const src = source();
    expect(src).toMatch(/export interface UndoOffer \{\s*id: string;\s*message: string;\s*undoLabel\?: string;\s*onUndo: \(\) => void;\s*\}/);
    expect(src).toContain("undo: UndoOffer | null;");
    expect(src).toContain('offerUndo: (o: Omit<UndoOffer, "id">) => void;');
    expect(src).toContain("dismissUndo: () => void;");
    expect(src).toContain("restoreCartItem: (item: CartItem, index: number) => void;");
    const value = slice(src, "const value: AppState = {", "return <Ctx.Provider");
    for (const name of ["undo,", "offerUndo,", "dismissUndo,", "restoreCartItem,"]) expect(value, name).toContain(name);
  });

  it("an offer clears itself after eight seconds", () => {
    expect(UNDO_TIMEOUT_MS).toBe(8000);
  });
});

describe("offerUndo", () => {
  const body = () => slice(source(), "const offerUndo = useCallback(", "const restoreCartItem");

  it("replaces a previous offer instead of queueing a second one", () => {
    const src = body();
    // A new object in place of the old one, never appended to a list.
    expect(src).toContain("setUndo({ ...o, id });");
    expect(src).not.toMatch(/\[\s*\.\.\.\w+/);
    // The previous offer's timer is cancelled so it cannot clear the new offer early.
    expect(src.indexOf("window.clearTimeout(undoTimer.current)")).toBeGreaterThanOrEqual(0);
    expect(src.indexOf("window.clearTimeout(undoTimer.current)")).toBeLessThan(src.indexOf("setUndo({ ...o, id });"));
  });

  it("the timer clears only its own offer, after UNDO_TIMEOUT_MS", () => {
    const src = body();
    expect(src).toContain("setUndo((current) => (current?.id === id ? null : current));");
    expect(src).toMatch(/\}, UNDO_TIMEOUT_MS\);/);
  });

  it("dismissUndo clears the offer and its timer", () => {
    const src = slice(source(), "const dismissUndo = useCallback(", "const offerUndo");
    expect(src).toContain("window.clearTimeout(undoTimer.current)");
    expect(src).toContain("setUndo(null);");
  });
});

describe("restoreCartItem", () => {
  const body = () => slice(source(), "const restoreCartItem = useCallback(", "const cartTotalINR");

  it("sends no analytics event and leaves the paid-booking marker alone (R-11)", () => {
    const src = body();
    expect(src).not.toMatch(/\btrack\(/);
    expect(src).not.toContain("clearPaidMarker");
    expect(src).not.toContain("addToCart");
  });

  it("puts the line back through the pure helper and writes the cart to storage", () => {
    const src = body();
    expect(src).toContain("insertCartItemAt(prev, item, index)");
    expect(src).toContain("write(KEYS.cart, next);");
  });

  it("writes the earlier price-lock start back instead of starting a new lock", () => {
    const src = body();
    expect(src).toMatch(/setLockStartedAt\(\(prev\) => \{\s*const started = prev \?\? Date\.now\(\);\s*write\(KEYS\.lock, started\);\s*return started;\s*\}\);/);
  });
});

describe("insertSavedAt (restore an unsaved listing)", () => {
  const saved = ["a", "b", "c"];

  it("puts the slug back at its old position, or at the end without an index", () => {
    expect(insertSavedAt(saved, "x", 0)).toEqual(["x", "a", "b", "c"]);
    expect(insertSavedAt(saved, "x", 1)).toEqual(["a", "x", "b", "c"]);
    expect(insertSavedAt(saved, "x")).toEqual(["a", "b", "c", "x"]);
  });

  it("clamps an index past either end", () => {
    expect(insertSavedAt(saved, "x", 9)).toEqual(["a", "b", "c", "x"]);
    expect(insertSavedAt(saved, "x", -1)).toEqual(["x", "a", "b", "c"]);
    expect(insertSavedAt(saved, "x", Number.NaN)).toEqual(["a", "b", "c", "x"]);
  });

  it("never saves a slug twice and does not change the list it was given", () => {
    expect(insertSavedAt(saved, "b", 0)).toBe(saved);
    insertSavedAt(saved, "x", 1);
    expect(saved).toEqual(["a", "b", "c"]);
  });
});

describe("restoreSaved", () => {
  const body = () => slice(source(), "const restoreSaved = useCallback(", "const value: AppState = {");

  it("is declared on AppState and provided", () => {
    const src = source();
    expect(src).toContain("restoreSaved: (slug: string, index?: number) => void;");
    expect(slice(src, "const value: AppState = {", "return <Ctx.Provider")).toContain("restoreSaved,");
  });

  it("sends no activity_saved event: it is the undo of an unsave, not a new save", () => {
    const src = body();
    expect(src).not.toMatch(/\btrack\(/);
    expect(src).not.toContain("activity_saved");
    expect(src).not.toContain("toggleWishlist");
  });

  it("puts the slug back through the pure helper and writes the saved list to storage", () => {
    const src = body();
    expect(src).toContain("insertSavedAt(prev, slug, index)");
    expect(src).toContain("write(KEYS.wishlist, next);");
  });
});

/**
 * `addToCart`, `removeFromCart` and `toggleWishlist` keep their signatures and behaviour (plan section
 * 3.4). Their bodies are pinned word for word as they were before the undo work; a deliberate change
 * to one of them updates the copy here in the same commit.
 */
const ADD_TO_CART = `const addToCart = useCallback(
    (item: CartItem) => {
      // A new cart: an empty cart page no longer points to the booking paid before (src/lib/paid-booking.ts).
      clearPaidMarker();
      setCart((prev) => {
        const next = prev.some((i) => i.id === item.id)
          ? prev.map((i) => (i.id === item.id ? item : i))
          : [...prev, item];
        write(KEYS.cart, next);
        return next;
      });
      setLockStartedAt((prev) => {
        const started = prev ?? Date.now();
        write(KEYS.lock, started);
        return started;
      });
      track("add_to_cart", {
        activity_slug: item.slug,
        value: item.total.inr,
        currency: "INR",
        selected_date: item.date,
        guest_count: item.pax.adult + item.pax.child + item.pax.infant + item.pax.senior,
      });
    },
    [],
  );`;

const REMOVE_FROM_CART = `const removeFromCart = useCallback((id: string) => {
    setCart((prev) => {
      const next = prev.filter((i) => i.id !== id);
      write(KEYS.cart, next);
      if (next.length === 0) {
        write(KEYS.lock, null);
      }
      return next;
    });
  }, []);`;

const TOGGLE_WISHLIST = `const toggleWishlist = useCallback(
    (slug: string) => {
      setWishlist((prev) => {
        const saved = prev.includes(slug);
        const next = saved ? prev.filter((s) => s !== slug) : [...prev, slug];
        write(KEYS.wishlist, next);
        if (!saved) track("activity_saved", { activity_slug: slug });
        return next;
      });
    },
    [],
  );`;

describe("existing cart and saved callbacks are unchanged", () => {
  it("addToCart", () => {
    expect(slice(source(), "const addToCart = useCallback(", "const removeFromCart")).toBe(ADD_TO_CART);
  });

  it("removeFromCart", () => {
    expect(slice(source(), "const removeFromCart = useCallback(", "const updateCartItem")).toBe(REMOVE_FROM_CART);
  });

  it("toggleWishlist", () => {
    expect(slice(source(), "const toggleWishlist = useCallback(", "const dismissUndo")).toBe(TOGGLE_WISHLIST);
  });

  it("their signatures on AppState", () => {
    const src = source();
    expect(src).toContain("addToCart: (item: CartItem) => void;");
    expect(src).toContain("removeFromCart: (id: string) => void;");
    expect(src).toContain("toggleWishlist: (slug: string) => void;");
  });
});
