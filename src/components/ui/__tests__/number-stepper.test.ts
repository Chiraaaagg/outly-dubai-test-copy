import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NumberStepper, STEPPER_BUTTON_CLASS, stepperState } from "../number-stepper";

/**
 * The stepper behind the guest counter (owner pick 15, keep as built;
 * frontend review 140, package B3-1): native buttons with names, 44px
 * targets, limits that disable natively, and an unavailable row whose
 * Increase stays focusable.
 */

const noop = () => {};
const render = (props: Partial<Parameters<typeof NumberStepper>[0]> = {}) =>
  renderToStaticMarkup(h(NumberStepper, { label: "Adults", value: 2, onChange: noop, ...props }));
const button = (html: string, name: string) => html.match(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`))![0];

describe("stepperState", () => {
  it("decreases above the minimum and increases below the maximum", () => {
    expect(stepperState({ value: 1, min: 1 })).toEqual({ canDecrease: false, canIncrease: true });
    expect(stepperState({ value: 3, min: 1, max: 3 })).toEqual({ canDecrease: true, canIncrease: false });
    expect(stepperState({ value: 5, max: 3 })).toEqual({ canDecrease: true, canIncrease: false });
    expect(stepperState({ value: 0, unavailable: true })).toEqual({ canDecrease: false, canIncrease: false });
  });
});

describe("NumberStepper", () => {
  it("names both buttons by the row and keeps them native and 44px", () => {
    const html = render();
    for (const name of ["Decrease Adults", "Increase Adults"]) {
      const b = button(html, name);
      expect(b).toContain('type="button"');
      expect(b).toContain("size-11");
    }
    expect(STEPPER_BUTTON_CLASS).toContain("size-11");
  });

  it("puts the count in a polite live region", () => {
    expect(render({ value: 3 })).toContain('aria-live="polite">3</span>');
  });

  it("disables natively at the limits", () => {
    const atMin = render({ value: 1, min: 1 });
    expect(button(atMin, "Decrease Adults")).toContain(' disabled=""');
    expect(button(atMin, "Increase Adults")).not.toContain(' disabled=""');
    const atMax = render({ value: 4, min: 1, max: 4 });
    expect(button(atMax, "Increase Adults")).toContain(' disabled=""');
    expect(button(atMax, "Decrease Adults")).not.toContain(' disabled=""');
  });

  it("an unavailable row keeps Increase focusable and announced unavailable", () => {
    const html = render({ label: "Children", value: 1, unavailable: true });
    const increase = button(html, "Increase Children");
    expect(increase).toContain('aria-disabled="true"');
    expect(increase).not.toContain(' disabled=""');
    expect(button(html, "Decrease Children")).not.toContain(' disabled=""');
  });

  it("describes each button by the row's hint; Increase can carry the limit too", () => {
    const html = render({ describedBy: "hint", increaseDescribedBy: "hint limit" });
    expect(button(html, "Decrease Adults")).toContain('aria-describedby="hint"');
    expect(button(html, "Increase Adults")).toContain('aria-describedby="hint limit"');
  });

  it("hides the icons from screen readers", () => {
    expect(render().match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(2);
  });
});
