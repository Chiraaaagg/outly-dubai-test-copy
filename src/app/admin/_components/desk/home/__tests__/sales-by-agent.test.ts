import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentSales } from "@/server/staffdesk/after-sale-contracts";

/** By agent: totals only, the sum last, and the open reviews as a way into the first tab. Synthetic people and amounts. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/desk/sales" }));

const { SalesByAgent } = await import("../sales-by-agent");

const AGENT = "00000000-0000-7000-8000-0000000000c1";
const totals = { sales: 3, valueAedMinor: 123_450, byQr: 1, byLink: 2, cancelled: 1, cancelledAedMinor: 45_000, notReviewed: 2 };
const range = { from: "2026-12-01", to: "2026-12-25" };
const render = (data: AgentSales) => renderToStaticMarkup(h(SalesByAgent, { sales: { ok: true, data }, range }));

describe("SalesByAgent", () => {
  it("ends with all agents and links the open reviews with the same dates", () => {
    const html = render({ rows: [{ staffId: AGENT, name: "Test Agent", ...totals }], all: totals });
    expect(html.lastIndexOf("All agents")).toBeGreaterThan(html.lastIndexOf("Test Agent"));
    expect(html).toContain("1,234.50");
    expect(html).toContain("450.00");
    expect(html).toContain(`href="/admin/desk/sales?from=2026-12-01&amp;to=2026-12-25&amp;by=${AGENT}"`);
    expect(html).toContain('href="/admin/desk/sales?from=2026-12-01&amp;to=2026-12-25"');
    expect(html).toContain('2<span class="sr-only">, Test Agent, not yet reviewed</span>');
    expect(html).not.toMatch(/margin|cost/i);
  });

  it("has no link for nothing open, and says when there are no sales", () => {
    const done = { ...totals, notReviewed: 0 };
    expect(render({ rows: [{ staffId: AGENT, name: "Test Agent", ...done }], all: done })).not.toContain("<a ");
    expect(render({ rows: [], all: { ...totals, sales: 0 } })).toContain("No Desk sales in these dates.");
  });
});
