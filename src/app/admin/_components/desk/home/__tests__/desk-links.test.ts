import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/lib/actor";

/** What a lead's page and a booking's page show of the Desk, and when "Close desk order" is offered. */

const state = vi.hoisted(() => ({ on: true, file: null as { inquiryId: string } | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/admin/bookings/OUT-000001" }));
vi.mock("@/app/admin/_actions/desk", () => ({ closeDeskOrder: vi.fn(), openLead: vi.fn() }));
vi.mock("@/server/lib/env", () => ({ env: () => ({ STAFF_DESK_ENABLED: state.on }) }));
vi.mock("@/server/lib/db", () => ({ prisma: { deskFile: { findUnique: async () => state.file } } }));

const { deskOrderCanClose, isOnDesk, showsDesk } = await import("../desk-file-link");
const { CloseDeskOrder } = await import("../close-order");
const { OpenLeadButton } = await import("../open-lead");
const actor = (...permissions: string[]): Actor => ({ type: "agent", id: "a", roles: [], permissions: new Set(permissions) });

describe("links to the Desk", () => {
  beforeEach(() => void Object.assign(state, { on: true, file: null }));

  it("show only with desk.use, and never while the Desk is off", () => {
    expect(showsDesk(actor("desk.use"))).toBe(true);
    expect(showsDesk(actor("orders.view_all", "inquiries.view_all"))).toBe(false);
    state.on = false;
    expect(showsDesk(actor("desk.use"))).toBe(false);
  });

  it("know whether a lead is already on the Desk", async () => {
    expect(await isOnDesk("lead-1")).toBe(false);
    state.file = { inquiryId: "lead-1" };
    expect(await isOnDesk("lead-1")).toBe(true);
  });

  it("offer a lead that is not there yet as one button with a place for its error", () => {
    const html = renderToStaticMarkup(h(OpenLeadButton, { inquiryId: "lead-1" }));
    expect(html).toContain("Book with TravelDesk");
    expect(html).toMatch(/<p role="alert"[^>]*><\/p>/);
  });
});

describe("Close desk order", () => {
  const cleared = { state: "attention", attentionRequiredAt: null };
  const flagged = { state: "attention", attentionRequiredAt: "2026-12-23T10:00:00.000Z" };
  const order = (status: string, desk: unknown = { fileId: "lead-1" }) => ({ status, desk });

  it("is offered for a Desk order whose stopped payment was cleared, while it still blocks the client", () => {
    for (const status of ["pending_payment", "paid", "supplier_pending"]) expect(deskOrderCanClose({ order: order(status), sagas: [cleared] }), status).toBe(true);
    for (const status of ["confirmed", "refunded", "cancelled", "payment_failed"]) expect(deskOrderCanClose({ order: order(status), sagas: [cleared] }), status).toBe(false);
  });

  it("is not offered while the flag stands, while the payment still runs, or for any other order", () => {
    expect(deskOrderCanClose({ order: order("paid"), sagas: [flagged] })).toBe(false);
    expect(deskOrderCanClose({ order: order("paid"), sagas: [cleared, flagged] })).toBe(false);
    expect(deskOrderCanClose({ order: order("paid"), sagas: [{ state: "captured", attentionRequiredAt: null }] })).toBe(false);
    expect(deskOrderCanClose({ order: order("paid"), sagas: [] })).toBe(false);
    expect(deskOrderCanClose({ order: order("paid", null), sagas: [cleared] })).toBe(false);
  });

  it("asks for a labelled 6-digit code, and draws nothing when it cannot be used", () => {
    const html = renderToStaticMarkup(h(CloseDeskOrder, { orderId: "o", canClose: true }));
    expect(html).toMatch(/<label for="close-order-code"/);
    expect(html).toMatch(/<input[^>]*id="close-order-code"/);
    expect(html).toContain("Close desk order");
    expect(renderToStaticMarkup(h(CloseDeskOrder, { orderId: "o", canClose: false }))).toBe("");
  });
});
