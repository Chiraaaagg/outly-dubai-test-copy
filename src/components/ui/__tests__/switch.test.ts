import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Switch, switchThumbClasses, switchTrackClasses } from "@/components/ui/switch";

/**
 * The shared Switch (halaska-studio Switch, adapted; frontend review 140,
 * package B6-3, pick 28): a native switch button, 44px, visible focus, a
 * readable off state, reduced motion respected.
 */

const render = (props: Partial<Parameters<typeof Switch>[0]> = {}) =>
  renderToStaticMarkup(h(Switch, { checked: false, "aria-label": "Email", ...props }));

const opening = (html: string) => html.slice(0, html.indexOf(">") + 1);

describe("Switch markup", () => {
  it("is a button with the switch role and its state", () => {
    const off = opening(render());
    expect(off).toMatch(/^<button/);
    expect(off).toContain('type="button"');
    expect(off).toContain('role="switch"');
    expect(off).toContain('aria-checked="false"');
    expect(opening(render({ checked: true }))).toContain('aria-checked="true"');
  });

  it("passes the caller's name and description through", () => {
    const top = opening(render({ "aria-label": undefined, "aria-labelledby": "row-label", "aria-describedby": "row-hint", id: "pref-email" }));
    expect(top).toContain('aria-labelledby="row-label"');
    expect(top).toContain('aria-describedby="row-hint"');
    expect(top).toContain('id="pref-email"');
  });

  it("has a 44px hit area", () => {
    const top = opening(render());
    expect(top).toContain("h-11");
    expect(top).toContain("w-14");
  });

  it("hides the track from assistive tech (the button carries the state)", () => {
    expect(render()).toContain('aria-hidden="true"');
  });

  it("is disabled when asked", () => {
    expect(opening(render({ disabled: true }))).toMatch(/\bdisabled=""/);
  });
});

describe("Switch styling", () => {
  it("shows OUTLYY's focus outline on the track while the button has keyboard focus", () => {
    const track = switchTrackClasses(false);
    expect(track).toContain("group-focus-visible:outline-3");
    expect(track).toContain("group-focus-visible:outline-ink-800");
    expect(opening(render())).toContain("group");
  });

  it("has a readable off track (not the old 1.5:1 ink-300) and a distinct on track", () => {
    expect(switchTrackClasses(false)).toContain("bg-ink-500");
    expect(switchTrackClasses(false)).not.toContain("ink-300");
    expect(switchTrackClasses(true)).toContain("bg-[var(--color-success)]");
  });

  it("moves the thumb with the state and stops moving under reduced motion", () => {
    expect(switchThumbClasses(false)).toContain("translate-x-0");
    expect(switchThumbClasses(true)).toContain("translate-x-5");
    expect(switchThumbClasses(true)).toContain("motion-reduce:transition-none");
    expect(switchThumbClasses(true)).toContain("duration-[160ms]");
  });
});
