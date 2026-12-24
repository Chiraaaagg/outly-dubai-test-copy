import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** The Desk limits form tells the owner what to do next (doc 31 §2.12). Static render; the action is never called. */

vi.mock("@/app/admin/_actions/desk-limits", () => ({ updateDeskLimitsAction: async () => null }));

const { DeskLimitsForm } = await import("../desk-limits-form");
type Props = Parameters<typeof DeskLimitsForm>[0];

const OWNER = { id: "0190a000-0000-7000-8000-000000000001", name: "Test Owner", role: "Administrator" };
const AGENT = { id: "0190a000-0000-7000-8000-000000000002", name: "Test Agent", role: "Desk agent" };
const LEFT = "0190a000-0000-7000-8000-000000000003";
const limits = (pilotStaffIds: string[]): Props["current"] => ({ maxOrderSell: 3500, approvalFrom: 2500, maxNetPerBooking: 500, maxNetPerDay: 2500, minWalletAfter: 0, holds: 3, riskyPayments: 5, readsPerMinute: 6, linkMaxHours: 24, pilotStaffIds });
const html = (props: Props) => renderToStaticMarkup(createElement(DeskLimitsForm, props));
const boxes = (text: string) => text.match(/<input[^>]*name="pilotStaffIds"[^>]*>/g) ?? [];
const NOBODY = "Nobody can take payments yet";

describe("Desk limits form", () => {
  it("always says how a new person gets on the list, also when only the owner is on it", () => {
    for (const staff of [[], [OWNER], [OWNER, AGENT]]) expect(html({ current: limits([]), staff })).toContain("give them the Desk agent or Desk manager role under Users first");
  });

  it("says so when the limits are saved and nobody is ticked", () => {
    expect(html({ current: limits([]), staff: [OWNER, AGENT] })).toContain(NOBODY);
    expect(html({ current: limits([AGENT.id]), staff: [OWNER, AGENT] })).not.toContain(NOBODY);
    // Without limits the other warning says what is missing.
    expect(html({ current: null, staff: [OWNER] })).not.toContain(NOBODY);
  });

  it("someone who left has no box, so the next save drops them, and they do not count as a seller", () => {
    const text = html({ current: limits([LEFT]), staff: [OWNER, AGENT] });
    expect(text).not.toContain(LEFT);
    expect(boxes(text)).toHaveLength(2);
    expect(boxes(text).join()).not.toContain("checked");
    expect(text).toContain(NOBODY);
  });
});
