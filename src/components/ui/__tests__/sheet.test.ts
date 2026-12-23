import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  markBackgroundInert,
  sheetIds,
  sheetPanelClasses,
  sheetSwipeEnabled,
  SHEET_BACKDROP_CLASS,
  SHEET_CLOSE_CLASS,
  SHEET_EASE,
  SHEET_ENTER_MS,
  SHEET_EXIT_MS,
  type InertTarget,
  type SheetVariant,
} from "@/components/ui/sheet";

/**
 * The shared Sheet (wensity Drawer, adapted; frontend review 140, package F-1,
 * pick 18). The panel renders through a portal, which a node render does not
 * mount, so the markup is pinned from the source and the behaviour from the
 * exported helpers.
 */

const source = readFileSync(join(process.cwd(), "src/components/ui/sheet.tsx"), "utf8");
const VARIANTS: SheetVariant[] = ["sheet", "drawer", "dialog"];

describe("Sheet dialog semantics", () => {
  it("is a modal dialog labelled by its title and described by its description", () => {
    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain("aria-labelledby={titleId}");
    expect(source).toContain("aria-describedby={description ? descriptionId : undefined}");
    expect(source).toMatch(/<Drawer\.Title id=\{titleId\}/);
    expect(source).toMatch(/<Drawer\.Description id=\{descriptionId\}/);
  });

  it("takes its ids from useId, so two sheets never share one", () => {
    expect(source).toMatch(/const uid = useId\(\);/);
    expect(source).not.toContain('"sheet-title"');
    expect(source).not.toContain('"sheet-desc"');
    const a = sheetIds(":r1:");
    const b = sheetIds(":r2:");
    expect(a.titleId).not.toBe(b.titleId);
    expect(a.descriptionId).not.toBe(b.descriptionId);
    expect(a.titleId).not.toBe(a.descriptionId);
  });

  it("uses the caller's labelledBy as the title id when given", () => {
    expect(sheetIds(":r1:", "time-label").titleId).toBe("time-label");
  });

  it("keeps today's props and adds keepMounted and initialFocus", () => {
    for (const prop of ["open", "onClose", "title", "description", "children", "footer", "variant", "className", "labelledBy", "keepMounted", "initialFocus"]) {
      expect(source).toMatch(new RegExp(`\\b${prop}\\??:`));
    }
    expect(source).toContain("keepMounted={keepMounted}");
    // Without initialFocus: [data-autofocus] inside, otherwise the panel, as before.
    expect(source).toContain('querySelector<HTMLElement>("[data-autofocus]")');
  });
});

describe("Sheet close button", () => {
  it("is a 44px button named Close with a hidden icon", () => {
    expect(SHEET_CLOSE_CLASS).toMatch(/\bsize-11\b/);
    expect(SHEET_CLOSE_CLASS).toContain("focus-visible:outline");
    expect(source).toMatch(/<Drawer\.Close type="button" className=\{SHEET_CLOSE_CLASS\}>/);
    expect(source).toContain('<span className="sr-only">Close</span>');
    expect(source).toContain('<X aria-hidden="true"');
    expect(source).not.toContain("Close drawer");
    expect(source).not.toMatch(/from "@tabler\//);
  });
});

describe("Sheet motion", () => {
  it("enters in 240ms and leaves in 160ms on the drawer curve", () => {
    expect([SHEET_ENTER_MS, SHEET_EXIT_MS, SHEET_EASE]).toEqual([240, 160, "cubic-bezier(0.32,0.72,0,1)"]);
    for (const v of VARIANTS) {
      const c = sheetPanelClasses(v);
      expect(c).toContain("duration-[240ms]");
      expect(c).toContain("data-[ending-style]:duration-[160ms]");
      expect(c).toContain("ease-[cubic-bezier(0.32,0.72,0,1)]");
    }
    expect(SHEET_BACKDROP_CLASS).toContain("duration-[240ms]");
    expect(SHEET_BACKDROP_CLASS).toContain("data-[ending-style]:duration-[160ms]");
  });

  it("moves only under motion-safe: every transform class is motion-safe", () => {
    for (const v of VARIANTS) {
      const moving = sheetPanelClasses(v)
        .split(/\s+/)
        .filter((c) => /transform:|translate|scale-/.test(c) && !c.startsWith("transition-"));
      expect(moving.length).toBeGreaterThan(0);
      for (const c of moving) expect(c).toMatch(/(^|:)motion-safe:/);
    }
  });

  it("fades under reduced motion instead of moving", () => {
    for (const v of VARIANTS) {
      const c = sheetPanelClasses(v);
      expect(c).toContain("motion-reduce:data-[starting-style]:opacity-0");
      expect(c).toContain("motion-reduce:data-[ending-style]:opacity-0");
    }
  });

  it("slides the phone sheet up from below and the drawer in from the right", () => {
    expect(sheetPanelClasses("sheet")).toContain("motion-safe:data-[starting-style]:[transform:translateY(100%)]");
    expect(sheetPanelClasses("drawer")).toContain("motion-safe:data-[starting-style]:[transform:translateX(100%)]");
  });

  it("has no backdrop blur and no transition-all", () => {
    expect(source).not.toMatch(/backdrop-blur|transition-all/);
  });

  it("turns drag to dismiss off under reduced motion and on the centred dialog", () => {
    expect(sheetSwipeEnabled("sheet", false)).toBe(true);
    expect(sheetSwipeEnabled("drawer", false)).toBe(true);
    expect(sheetSwipeEnabled("sheet", true)).toBe(false);
    expect(sheetSwipeEnabled("drawer", true)).toBe(false);
    expect(sheetSwipeEnabled("dialog", false)).toBe(false);
    expect(source).toContain('data-base-ui-swipe-ignore={swipe ? undefined : ""}');
  });
});

describe("markBackgroundInert", () => {
  function fakeEl(name: string, opts: { holds?: unknown; inert?: boolean } = {}) {
    const attrs = new Map<string, string>(opts.inert ? [["inert", ""]] : []);
    const el: InertTarget & { name: string; attrs: Map<string, string> } = {
      name,
      attrs,
      contains: (other) => other === el || (opts.holds !== undefined && other === opts.holds),
      hasAttribute: (n) => attrs.has(n),
      setAttribute: (n, v) => void attrs.set(n, v),
      removeAttribute: (n) => void attrs.delete(n),
    };
    return el;
  }

  it("makes every body child but the sheet's own inert, and undoes it", () => {
    const portal = { id: "portal" };
    const page = fakeEl("page");
    const toaster = fakeEl("toaster");
    const host = fakeEl("portal-host", { holds: portal });
    const undo = markBackgroundInert(portal, { children: [page, toaster, host] });
    expect(page.attrs.has("inert")).toBe(true);
    expect(toaster.attrs.has("inert")).toBe(true);
    expect(host.attrs.has("inert")).toBe(false);
    undo();
    expect(page.attrs.has("inert")).toBe(false);
    expect(toaster.attrs.has("inert")).toBe(false);
  });

  it("leaves an element that was already inert as it was", () => {
    const portal = {};
    const already = fakeEl("already", { inert: true });
    const undo = markBackgroundInert(portal, { children: [already] });
    undo();
    expect(already.attrs.has("inert")).toBe(true);
  });

  it("keeps the page inert until the last of two open sheets closes", () => {
    const first = {};
    const second = {};
    const page = fakeEl("page");
    const hostA = fakeEl("a", { holds: first });
    const hostB = fakeEl("b", { holds: second });
    const undoA = markBackgroundInert(first, { children: [page, hostA] });
    const undoB = markBackgroundInert(second, { children: [page, hostA, hostB] });
    expect(hostA.attrs.has("inert")).toBe(true);
    undoB();
    expect(page.attrs.has("inert")).toBe(true);
    expect(hostA.attrs.has("inert")).toBe(false);
    undoA();
    expect(page.attrs.has("inert")).toBe(false);
  });

  it("is applied while open, from the sheet's portal, on document.body", () => {
    expect(source).toContain("markBackgroundInert(portal, document.body)");
    expect(source).toContain("<Drawer.Portal ref={setPortal}");
    expect(source).toMatch(/if \(!open \|\| !portal\) return;/);
  });
});
