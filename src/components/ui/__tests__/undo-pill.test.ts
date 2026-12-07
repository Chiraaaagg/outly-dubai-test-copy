import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UndoPill } from "@/components/ui/undo-pill";

/**
 * The undo pill (arihantcodes Undo Pill, adapted; plan doc 10, B2-0 pick 8; lead
 * gate 2.0). Two real 44px buttons with names, no live region of its own (the
 * toaster's region announces it), movement only when motion is allowed, Escape
 * dismisses and never undoes, and the countdown is held through the provider.
 */

const noop = () => {};
const render = (props: Partial<Parameters<typeof UndoPill>[0]> = {}) =>
  renderToStaticMarkup(h(UndoPill, { message: "Removed from saved", onUndo: noop, onDismiss: noop, ...props }));

const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((m) => ({ attrs: m[1], inner: m[2] }));
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("UndoPill markup", () => {
  it("has an Undo button named with what it undoes, and a Dismiss button", () => {
    const [undo, dismiss, ...rest] = buttons(render());
    expect(rest).toHaveLength(0);
    expect(undo.attrs).toContain('type="button"');
    expect(undo.attrs).toContain('aria-label="Undo: Removed from saved"');
    expect(undo.inner).toBe("Undo");
    expect(dismiss.attrs).toContain('type="button"');
    expect(dismiss.inner).toContain('<span class="sr-only">Dismiss</span>');
    expect(dismiss.inner).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("takes the caller's undo label", () => {
    const [undo] = buttons(render({ undoLabel: "Put it back" }));
    expect(undo.inner).toBe("Put it back");
    expect(undo.attrs).toContain('aria-label="Put it back: Removed from saved"');
  });

  it("gives both buttons a 44px target", () => {
    const [undo, dismiss] = buttons(render());
    expect(undo.attrs).toMatch(/class="[^"]*\bmin-h-11\b/);
    expect(dismiss.attrs).toMatch(/class="[^"]*\bmin-h-11\b[^"]*\bw-11\b/);
  });

  it("has a visible sun focus ring on the dark pill", () => {
    for (const b of buttons(render())) expect(b.attrs).toContain("focus-visible:outline-sun-500");
  });

  it("is not a live region itself and never takes focus on its own", () => {
    const html = render();
    expect(html).not.toMatch(/role="(status|alert)"|aria-live/);
    expect(html).not.toMatch(/autofocus|tabindex/i);
  });

  it("moves only when motion is allowed: entrance motion-safe, ring hidden under reduced motion", () => {
    const html = render();
    expect(html).toContain("motion-safe:animate-[rise_280ms_var(--ease-out-soft)_both]");
    expect(html).toMatch(/<span aria-hidden="true" class="[^"]*motion-reduce:hidden"/);
    // No unguarded animate- class.
    for (const cls of html.match(/(?:^|[\s"])([\w:-]*animate-[^\s"]+)/g) ?? []) expect(cls.trim().replace(/^"/, "")).toMatch(/^motion-safe:/);
  });

  it("drains the ring over the offer's lifetime, held when it first appears (review S-3)", () => {
    const html = render({ durationMs: 8000 });
    expect(html).toContain("animation:undo-ring 8000ms linear both");
    // The countdown waits until the visitor moves on, so the first render is paused, track brightened.
    expect(html).toContain("animation-play-state:paused");
    expect(html).not.toContain("animation-play-state:running");
    expect(html).toContain("stroke-white/45");
    expect(html).toContain('stroke-dasharray="1"');
    expect(html).toMatch(/pathLength="1"/);
  });

  it("names Control+Z and Command+Z as the Undo button's shortcuts", () => {
    const [undo, dismiss] = buttons(render());
    expect(undo.attrs).toContain('aria-keyshortcuts="Control+Z Meta+Z"');
    expect(dismiss.attrs).not.toContain("aria-keyshortcuts");
  });

  it("uses tokens: ink-900 pill, white text; no transition-all, no dark variants, no source naming", () => {
    const html = render();
    expect(html).toMatch(/^<div data-undo-pill="" class="[^"]*\bbg-ink-900\b[^"]*\btext-white\b/);
    expect(html).not.toContain("transition-all");
    expect(html).not.toMatch(/dark:/);
    expect(html).not.toMatch(/neutral-/);
  });
});

describe("UndoPill source", () => {
  const src = read("src/components/ui/undo-pill.tsx");

  it("Escape dismisses and never undoes", () => {
    const body = src.slice(src.indexOf("const onKeyDown"), src.indexOf("return (", src.indexOf("const onKeyDown")));
    expect(body).toContain('event.key !== "Escape"');
    expect(body).toContain("dismiss();");
    expect(body).not.toContain("onUndo");
  });

  it("dismissing from inside the pill gives focus back first, never to <body> (review S-2)", () => {
    const body = src.slice(src.indexOf("const dismiss = () => {"), src.indexOf("const onKeyDown"));
    expect(body).toContain("if (focused.current) focusOrMain(cameFrom.current);");
    expect(body.indexOf("focusOrMain(")).toBeLessThan(body.indexOf("onDismiss();"));
    // Both ways out use it: the X button and Escape.
    expect(src).toMatch(/<button type="button" onClick=\{dismiss\} className/);
    expect(src).not.toMatch(/onClick=\{onDismiss\}/);
    // Where focus came from is remembered when it first enters the pill, never a button inside it.
    expect(src).toContain("cameFrom.current = from instanceof HTMLElement && !event.currentTarget.contains(from) ? from : null;");
  });

  it("holds the countdown from the start until a real pointer move, a press, or focus leaving (review S-3)", () => {
    expect(src).toContain("const waiting = useRef(true);");
    expect(src).toContain("const [paused, setPaused] = useState(true);");
    expect(src).toContain("const next = hovered.current || focused.current || waiting.current;");
    // The first sync tells the provider to hold.
    expect(src).toMatch(/useEffect\(\(\) => \{\s*syncPaused\(\);/);
    expect(src).toContain('window.addEventListener("pointermove", release);');
    expect(src).toContain('window.addEventListener("pointerdown", release);');
    expect(src).toContain('window.removeEventListener("pointermove", release);');
    // A pointer event with no movement (a layout shift under a resting mouse) does not release it.
    expect(src).toContain('if (event.type === "pointermove" && event.movementX === 0 && event.movementY === 0) return;');
    // Leaving the pill after reaching it starts the countdown.
    const blur = src.slice(src.indexOf("onBlur={(event) => {"), src.indexOf("onKeyDown={onKeyDown}"));
    expect(blur).toContain("waiting.current = false;");
  });

  it("pauses on hover and on focus through onPauseChange", () => {
    for (const handler of ["onPointerEnter", "onPointerLeave", "onFocus", "onBlur"]) expect(src).toContain(`${handler}=`);
    expect(src).toContain("onPauseChange?.(next)");
  });

  it("uses no motion library and keeps no timer of its own", () => {
    expect(src).not.toMatch(/from "(framer-motion|motion|motion\/react)"/);
    expect(src).not.toMatch(/requestAnimationFrame|setTimeout|setInterval/);
    expect(src).not.toContain("UNDO_TIMEOUT_MS");
    expect(src).not.toMatch(/Spectrum UI/);
  });

  it("carries the provenance header", () => {
    expect(src).toContain("https://21st.dev/@arihantcodes_1f7b8c4d/components/undo-pill");
    expect(src).toContain("demo id 29941");
    expect(src).toContain("docs/21st-dev/vendor/undo-pill-arihantcodes.tsx.txt");
  });
});

describe("pauseUndo in the app provider", () => {
  const src = read("src/components/providers/app-provider.tsx");
  const body = src.slice(src.indexOf("const pauseUndo = useCallback("), src.indexOf("const value: AppState = {"));

  it("is declared on AppState and passed in the value", () => {
    expect(src).toContain("pauseUndo: (paused: boolean) => void;");
    expect(src.slice(src.indexOf("const value: AppState = {"))).toContain("pauseUndo,");
  });

  it("holds the timer and keeps the time left; resumes with that time, not a fresh 8 seconds", () => {
    expect(body).toContain("window.clearTimeout(undoTimer.current)");
    expect(body).toContain("clock.remaining = Math.max(0, clock.endsAt - Date.now());");
    expect(body).toMatch(/\}, left\);/);
    expect(body).not.toContain("UNDO_TIMEOUT_MS");
  });

  it("clears only its own offer when the resumed time runs out", () => {
    expect(body).toContain("setUndo((current) => (current?.id === id ? null : current));");
  });

  it("offerUndo starts the clock for the new offer", () => {
    const offer = src.slice(src.indexOf("const offerUndo = useCallback("), src.indexOf("const restoreCartItem"));
    expect(offer).toContain("undoClock.current = { id, endsAt: Date.now() + UNDO_TIMEOUT_MS, remaining: null };");
  });
});
