import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHEET_FOOTER_CLASS, coveredBy } from "../sheet-footer";

/**
 * The booking sheet's footer (frontend review 140, Batch 3 review S2): sticky
 * only with the height for it, and focused fields kept clear of it. Pure
 * helper and source checks (node, no DOM; the layout itself is checked by the
 * e2e at 640 x 360 in CI).
 */

describe("SHEET_FOOTER_CLASS", () => {
  it("is sticky only from 560px of height; in the flow on a short or landscape screen", () => {
    expect(SHEET_FOOTER_CLASS).toContain("[@media(min-height:560px)]:sticky");
    expect(SHEET_FOOTER_CLASS).toContain("[@media(min-height:560px)]:bottom-[-1rem]");
    expect(SHEET_FOOTER_CLASS.split(" ")).not.toContain("sticky");
  });
});

describe("coveredBy", () => {
  it("how far a field's bottom sits under the footer's top; 0 when clear", () => {
    expect(coveredBy({ bottom: 300 }, { top: 250 })).toBe(50);
    expect(coveredBy({ bottom: 250 }, { top: 250 })).toBe(0);
    expect(coveredBy({ bottom: 100 }, { top: 250 })).toBe(0);
  });
});

describe("useSheetFooterGuard (source)", () => {
  const src = readFileSync(join(process.cwd(), "src/components/commerce/sheet-footer.ts"), "utf8");

  it("pads the sheet's scroll area by the footer's height while it is sticky, and clears it after", () => {
    expect(src).toContain('area.style.scrollPaddingBottom = sticky() ? `${footer.offsetHeight}px` : "";');
    expect(src).toContain('if (area) area.style.scrollPaddingBottom = "";');
    expect(src).toContain("new ResizeObserver(sync)");
  });

  it("scrolls a focused field out from under the footer", () => {
    expect(src).toContain('root.addEventListener("focusin", onFocusIn);');
    expect(src).toContain('field.scrollIntoView({ block: "center" })');
  });

  it("both booking panels use it", () => {
    for (const file of ["booking-widget.tsx", "combo-booking.tsx"]) {
      const panel = readFileSync(join(process.cwd(), "src/components/commerce", file), "utf8");
      expect(panel, file).toContain("useSheetFooterGuard(");
      expect(panel, file).toContain("ref={footerRef}");
    }
  });
});
