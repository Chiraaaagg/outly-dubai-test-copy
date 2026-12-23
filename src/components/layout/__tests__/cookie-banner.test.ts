import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {} }) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, prefetch: _prefetch, ...rest }: { href: string; children?: unknown; prefetch?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

import { COOKIE_SWITCH_DEFAULTS, CookieBannerView, initialSwitches } from "@/components/layout/cookie-banner";
import { CONSENT_COOKIE, CONSENT_VERSION } from "@/lib/consent";

/**
 * Cookie banner (Expandable Consent Banner by olewandowski1, adapted; frontend
 * review 140, package B6-3, pick 26, decision D-13). Presentation and defaults
 * only: the consent store, its cookie, its version and the analytics gate are
 * unchanged.
 */

const noop = () => {};
const render = (over: Partial<Parameters<typeof CookieBannerView>[0]> = {}) =>
  renderToStaticMarkup(
    h(CookieBannerView, {
      details: false,
      measurement: COOKIE_SWITCH_DEFAULTS.measurement,
      marketing: COOKIE_SWITCH_DEFAULTS.marketing,
      onToggleDetails: noop,
      onMeasurementChange: noop,
      onMarketingChange: noop,
      onRejectAll: noop,
      onAcceptAll: noop,
      onSave: noop,
      ...over,
    }),
  );

/** The opening tag of the button whose text is `label` (the text ends at a tag, so "Choose which…" does not match "Choose"). */
function buttonTag(html: string, label: string): string {
  const end = html.indexOf(`>${label}<`);
  expect(end).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<button", end);
  return html.slice(start, end + 1);
}

const classOf = (tag: string) => /class="([^"]*)"/.exec(tag)?.[1] ?? "";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("defaults (D-13)", () => {
  it("starts every optional category off", () => {
    expect(COOKIE_SWITCH_DEFAULTS).toEqual({ measurement: false, marketing: false });
    expect(initialSwitches(null)).toEqual({ measurement: false, marketing: false });
  });

  it("shows the stored choice when reopened", () => {
    expect(initialSwitches({ measurement: true, marketing: false })).toEqual({ measurement: true, marketing: false });
  });

  it("renders both optional switches unticked when Choose is opened for the first time", () => {
    const html = render({ details: true });
    const switches = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
    expect(switches).toHaveLength(2);
    for (const s of switches) expect(s).toContain('aria-checked="false"');
  });
});

describe("buttons", () => {
  it("has Reject all and Accept all as two equal 44px buttons", () => {
    const html = render();
    const reject = classOf(buttonTag(html, "Reject all"));
    const accept = classOf(buttonTag(html, "Accept all"));
    expect(reject).toBe(accept);
    expect(reject).toContain("min-h-11");
    expect(reject).not.toContain("min-h-9");
  });

  it("puts Reject all first", () => {
    const html = render();
    expect(html.indexOf(">Reject all")).toBeLessThan(html.indexOf(">Accept all"));
  });

  it("has Choose as a 44px text button that expands the switches", () => {
    const closed = buttonTag(render(), "Choose");
    expect(closed).toContain('aria-expanded="false"');
    expect(classOf(closed)).toContain("min-h-11");
    expect(classOf(closed)).toContain("underline");
    const open = buttonTag(render({ details: true }), "Choose");
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-controls="cookie-choices"');
    expect(render({ details: true })).toContain('id="cookie-choices"');
  });

  it("offers Save my choice only once the switches are shown", () => {
    expect(render()).not.toContain("Save my choice");
    expect(classOf(buttonTag(render({ details: true }), "Save my choice"))).toContain("min-h-11");
  });

  it("has no dismiss control that closes without a choice", () => {
    const html = render({ details: true });
    expect(html).not.toMatch(/aria-label="(Dismiss|Close)"/);
  });
});

describe("content and landmarks", () => {
  it("is a region named by its heading, and the heading can take focus", () => {
    const html = render();
    expect(html).toMatch(/^<section[^>]*aria-labelledby="cookie-title"/);
    expect(html).toMatch(/<h2[^>]*id="cookie-title"[^>]*tabindex="-1"|<h2[^>]*tabindex="-1"[^>]*id="cookie-title"/);
  });

  it("uses the reviewed sentence and links to the cookie and privacy pages", () => {
    const html = render();
    expect(html).toContain("We use a few cookies to keep the site working. Those are always on.");
    expect(html).not.toContain("We need a couple of cookies");
    expect(html).toContain('href="/cookies"');
    expect(html).toContain('href="/privacy"');
  });

  it("says strictly necessary cookies are always on, and names each switch by its row", () => {
    const html = render({ details: true });
    expect(html).toContain("Strictly necessary");
    expect(html).toContain("Always on");
    expect(html).toContain('aria-labelledby="cookie-measurement-label"');
    expect(html).toContain('aria-labelledby="cookie-marketing-label"');
    expect(html).toContain('for="cookie-measurement"');
  });

  it("is never taller than half the screen and sits above the sticky bar", () => {
    const top = render().slice(0, render().indexOf(">") + 1);
    expect(top).toContain("max-h-[50svh]");
    expect(top).toContain("overflow-y-auto");
    expect(top).toContain("bottom-[var(--sticky-bar-h,0px)]");
    expect(top).toContain("z-50");
  });
});

describe("wiring kept", () => {
  const banner = stripComments(read("src/components/layout/cookie-banner.tsx"));
  const link = stripComments(read("src/components/layout/cookie-settings-link.tsx"));

  it("keeps the consent cookie and version", () => {
    expect(CONSENT_COOKIE).toBe("outlyy_consent");
    // Bumped once for release O-R3 (Clarity, PostHog, account id): returning visitors are asked again.
    expect(CONSENT_VERSION).toBe(2);
  });

  it("records every choice through the consent store", () => {
    expect(banner).toContain("setConsent(choice)");
    expect(banner).toContain("decide(CONSENT_NONE)");
    expect(banner).toContain("decide(CONSENT_ALL)");
    expect(banner).toContain("decide({ measurement, marketing })");
    expect(banner).toContain("CONSENT_REOPEN_EVENT");
    expect(banner).toContain("getConsent()");
    expect(banner).not.toMatch(/document\.cookie|localStorage/);
  });

  it("moves focus to the heading on reopen and back to the opener after a choice", () => {
    expect(banner).toContain("heading.current?.focus()");
    expect(banner).toMatch(/back\.focus\(\)/);
    expect(link).toContain("e.currentTarget.focus()");
    expect(link).toContain("openConsentSettings()");
  });

  it("still publishes its height for the page", () => {
    expect(banner).toContain('"--cookie-banner-height"');
  });
});
