import { describe, expect, it } from "vitest";
import { DESK_SALE_OPERATION, MAX_SUBJECT_LENGTH, renderTemplate, type TemplateContext } from "@/server/notifications/templates";
import { incidentContext } from "@/server/services/ops-alert.service";
import { DESK_INCIDENT_TITLES, type DeskIncidentKind } from "@/server/services/ops-alert.kinds";
import { deskSaleAlertContext } from "@/server/services/owner-alert";

/** Words of the owner alert of a Desk sale and of the payment link alerts (doc 31, pilot). Synthetic values. */

const SITE = "https://outly.example.test/";
const sale = { orderId: "01a2b3c4-0000-7000-8000-0000000000aa", reference: "OUT-000000", currency: "AED", totalMinor: 260_000n, viaLink: false, at: new Date("2026-12-24T10:00:00.000Z") };
const email = (over: Partial<Parameters<typeof deskSaleAlertContext>[0]> = {}) =>
  renderTemplate("OWNER_ACTION_ALERT", "email", deskSaleAlertContext({ ...sale, sellerName: "Asha Specimen", approverName: null, ...over }, SITE) as unknown as TemplateContext);

describe("owner alert of a Desk sale", () => {
  it("names the order, the total, how it was sold, the seller and the order's address", () => {
    const r = email();
    expect(r.subject).toBe("[OUTLY OWNER ALERT] Desk sale started: OUT-000000, AED 2,600.00");
    for (const line of ["Order: OUT-000000", "Total: AED 2,600.00", "Sold through: take payment", "Sold by: Asha Specimen", "Approved by: no second person", "Admin: https://outly.example.test/admin/bookings/OUT-000000"]) expect(r.text).toContain(line);
    expect(r.html).toContain('href="https://outly.example.test/admin/bookings/OUT-000000"');
  });

  it("names the second person, a link, and the charged currency", () => {
    const r = email({ viaLink: true, approverName: "Omar Specimen", currency: "INR", totalMinor: 1_500_050n });
    expect(r.text).toContain("Total: INR 15,000.50");
    expect(r.text).toContain("Sold through: payment link");
    expect(r.text).toContain("Approved by: Omar Specimen");
  });

  it("does not say that it is paid or booked, and does not use the one-person approval text", () => {
    const r = email();
    for (const part of [r.subject!, r.text, r.html!]) expect(part).not.toMatch(/\bpaid\b|confirmed|\bbooked\b|authenticator|To undo/i);
    expect(r.text).toContain("Nothing is charged yet.");
  });

  it("has no field for a client, a cost or a margin", () => {
    expect(Object.keys(deskSaleAlertContext({ ...sale, sellerName: "A", approverName: null }, SITE)).sort()).toEqual(["adminUrl", "approverName", "openedAt", "operation", "orderId", "orderReference", "sellerName", "soldThrough", "total"]);
    expect(DESK_SALE_OPERATION).toBe("desk.sale");
  });
});

describe("payment link alerts", () => {
  it.each(["desk_link_changed", "desk_link_blocked", "desk_link_stopped"] satisfies DeskIncidentKind[])("%s: the subject keeps the whole title, which says what to do", (kind) => {
    const title = DESK_INCIDENT_TITLES[kind];
    const context = incidentContext(
      { kind, entityKind: "crm_subject", entityId: "desk_link:zz", reason: "desk_link_wallet_low", raisedAt: sale.at, orderId: null, orderReference: null, bookingId: null, supplierBookingRef: null, adminPath: "/admin/desk/zz" },
      SITE,
    );
    const r = renderTemplate("OPS_INCIDENT_ALERT", "email", context as unknown as TemplateContext);
    expect(r.subject).toBe(`[OUTLY ALERT] ${title}`);
    expect(r.subject!.length).toBeLessThanOrEqual(MAX_SUBJECT_LENGTH);
    expect(title).toMatch(/: (send a new|fix the reason)/);
    expect(r.text).toContain("Reason: desk_link_wallet_low");
    expect(r.text).toContain("https://outly.example.test/admin/desk/zz");
  });
});
