import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Consent relay for the Google tag (src/components/analytics/google-analytics.tsx).
 *
 * Regression: the relay used to push the consent update as a plain array.
 * gtag.js only runs `arguments` objects from `dataLayer`, so the update was
 * dropped and every visitor stayed at the head snippet's "denied" default,
 * including visitors who had agreed to measurement. GA4 then received only
 * cookieless pings and reported nothing.
 */

const { gtagPush } = await import("@/components/analytics/google-analytics");
const { googleTagBootstrap } = await import("@/lib/google-tag");

const kind = (v: unknown) => Object.prototype.toString.call(v);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("gtagPush", () => {
  it("pushes an arguments object, not an array", () => {
    const win: { dataLayer?: unknown[] } = {};
    vi.stubGlobal("window", win);

    gtagPush("consent", "update", { analytics_storage: "granted" });

    expect(win.dataLayer).toHaveLength(1);
    const entry = win.dataLayer![0];
    expect(Array.isArray(entry)).toBe(false);
    expect(kind(entry)).toBe("[object Arguments]");
    expect(Array.from(entry as ArrayLike<unknown>)).toEqual(["consent", "update", { analytics_storage: "granted" }]);
  });

  it("matches the shape the head snippet's gtag() pushes", () => {
    const win: { dataLayer: unknown[] } = { dataLayer: [] };
    vi.stubGlobal("window", win);

    // The head snippet defines gtag() this way; keep the copy below in step with it.
    expect(googleTagBootstrap("G-TEST")).toContain("function gtag(){dataLayer.push(arguments)}");
    const gtag = function () {
      win.dataLayer.push(arguments);
    };
    gtag();
    gtagPush("consent", "default", {});

    expect(kind(win.dataLayer[1])).toBe(kind(win.dataLayer[0]));
  });

  it("appends to an existing dataLayer without replacing it", () => {
    const earlier = { event: "gtm.js" };
    const win = { dataLayer: [earlier] as unknown[] };
    vi.stubGlobal("window", win);

    gtagPush("consent", "update", {});

    expect(win.dataLayer[0]).toBe(earlier);
    expect(win.dataLayer).toHaveLength(2);
  });

  it("does nothing outside the browser", () => {
    expect(typeof window).toBe("undefined");
    expect(() => gtagPush("consent", "update", {})).not.toThrow();
  });
});
