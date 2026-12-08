import { describe, expect, it } from "vitest";
import { focusMain, focusOrMain, type FocusMainDoc } from "../focus-main";

/**
 * The focus fallback for controls that leave the page (independent review of
 * Batch 2, S-1, S-2, S-7): the main content, never <body>. Stand-in elements;
 * the unit project has no DOM.
 */
function fakeEl(opts: { shown?: boolean; connected?: boolean; tabindex?: string } = {}) {
  const attrs = new Map<string, string>(opts.tabindex ? [["tabindex", opts.tabindex]] : []);
  const el = {
    focused: 0,
    isConnected: opts.connected ?? true,
    getClientRects: () => ({ length: opts.shown === false ? 0 : 1 }),
    focus: () => {
      el.focused++;
    },
    hasAttribute: (n: string) => attrs.has(n),
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    getAttribute: (n: string) => attrs.get(n) ?? null,
  };
  return el;
}
type FakeEl = ReturnType<typeof fakeEl>;
const doc = (main: FakeEl | null) => ({ getElementById: (id: string) => (id === "main" ? main : null) }) as unknown as FocusMainDoc;
const asEl = (el: FakeEl) => el as unknown as HTMLElement;

describe("focusMain", () => {
  it("focuses <main>, made focusable by script only", () => {
    const main = fakeEl();
    focusMain(doc(main));
    expect(main.focused).toBe(1);
    expect(main.getAttribute("tabindex")).toBe("-1");
  });

  it("keeps a tabindex <main> already has", () => {
    const main = fakeEl({ tabindex: "0" });
    focusMain(doc(main));
    expect(main.getAttribute("tabindex")).toBe("0");
  });

  it("does nothing on a page without <main>", () => {
    expect(() => focusMain(doc(null))).not.toThrow();
  });
});

describe("focusOrMain", () => {
  it("focuses the element when it is on the page and drawn", () => {
    const target = fakeEl();
    const main = fakeEl();
    focusOrMain(asEl(target), doc(main));
    expect(target.focused).toBe(1);
    expect(main.focused).toBe(0);
  });

  it("falls back to <main> when the element left the page, is hidden, or is missing", () => {
    for (const target of [fakeEl({ connected: false }), fakeEl({ shown: false }), null]) {
      const main = fakeEl();
      focusOrMain(target ? asEl(target) : null, doc(main));
      if (target) expect(target.focused).toBe(0);
      expect(main.focused).toBe(1);
    }
  });
});
