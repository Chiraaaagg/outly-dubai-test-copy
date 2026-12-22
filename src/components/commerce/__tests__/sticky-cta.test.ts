import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Sticky landing bar (frontend review 140, FR-34, FR-15; preview spec P07;
 * build plan 11, B5-3): the shared bar shell with one action, hidden and
 * inert until the in-page action scrolls away, phones only, no WhatsApp
 * button beside it. Synthetic values.
 */

vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { StickyLandingCTA } = await import("../sticky-cta");

const html = renderToStaticMarkup(
  h(StickyLandingCTA, {
    label: "Synthetic tickets",
    summary: h("span", null, "Synthetic price"),
    actionLabel: "Book now",
    href: "/activities/synthetic-ticket",
    watchId: "landing-action",
  }),
);

describe("StickyLandingCTA", () => {
  it("is a named region on the shared shell, hidden and inert before the action scrolls away", () => {
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Synthetic tickets"');
    expect(html).toContain('data-visible="false"');
    expect(html).toMatch(/\binert=""/);
  });

  it("is for phones only", () => {
    expect(html).toContain("lg:hidden");
  });

  it("carries the page's summary and exactly one action", () => {
    expect(html).toContain("Synthetic price");
    expect(html.match(/<a\b/g)).toHaveLength(1);
    expect(html).toContain('href="/activities/synthetic-ticket"');
    expect(html).toContain(">Book now<");
    expect(html).not.toMatch(/<button\b/);
  });

  it("says nothing about reply times", () => {
    expect(html).not.toMatch(/reply|minutes|WhatsApp/i);
  });
});
