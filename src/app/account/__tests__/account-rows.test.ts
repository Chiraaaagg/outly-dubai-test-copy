import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowSkeleton, ROW_SKELETON_BLOCKS } from "@/components/ui/skeleton";
import { InquiryRow, inquiryRowStage } from "../_components/inquiry-row";
import { OrderRow, orderGuestsLabel, orderMetaLine, orderRowStatus, type CustomerOrderLike } from "../_components/order-row";

/**
 * Account rows (owner pick 30, kept as built with the planned fixes of
 * preview spec P21 and P22; plan 11 package B7-2) and the row skeleton.
 */

const pax = (adult: number, child = 0) => ({ adult, child, infant: 0, senior: 0 });

const ORDER: CustomerOrderLike = {
  reference: "OUT-TEST-4821",
  status: "confirmed",
  placedAt: "2026-11-20T10:00:00.000Z",
  items: [
    { id: "a", title: "Desert safari with dinner", date: "2026-12-05", pax: pax(2, 1) },
    { id: "b", title: "Dhow cruise", date: "2026-12-06", pax: pax(2, 1) },
  ],
};

const STATUS = { state: "confirmed", tone: "success", headline: "Your place is confirmed." } as const;

const text = (html: string) => html.replace(/<span class="sr-only">.*?<\/span>/g, "").replace(/<[^>]+>/g, "");

describe("OrderRow", () => {
  const withStatus = renderToStaticMarkup(h(OrderRow, { order: ORDER, placement: "account_bookings", status: STATUS as never }));
  const without = renderToStaticMarkup(h(OrderRow, { order: ORDER, placement: "account_bookings" }));

  it("prints the first item's title once, with the count of the rest", () => {
    expect(text(withStatus).match(/Desert safari with dinner/g)).toHaveLength(1);
    expect(text(withStatus)).toContain("+ 1 more");
    expect(text(withStatus)).not.toContain("Dhow cruise");
    expect(withStatus).not.toMatch(/<ul/);
  });

  it("shows the trip date with the year and the guests", () => {
    expect(orderGuestsLabel(ORDER)).toBe("3 guests");
    expect(orderGuestsLabel({ ...ORDER, items: [{ title: "x", pax: pax(1) }] })).toBe("1 guest");
    expect(orderGuestsLabel({ ...ORDER, items: [{ title: "x" }] })).toBeUndefined();
    expect(orderMetaLine(ORDER)).toMatch(/5 Dec,? 2026 · 3 guests$/);
    expect(orderMetaLine({ ...ORDER, items: [{ title: "x" }] })).toBe("");
    expect(text(withStatus)).toMatch(/5 Dec,? 2026 · 3 guests/);
  });

  it("drops the placed date and shows the reference at 14px ink-700", () => {
    expect(text(withStatus)).not.toContain("placed");
    expect(withStatus).toContain('<span class="tnum">Ref OUT-TEST-4821</span>');
    expect(withStatus).toMatch(/<p class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-700">/);
  });

  it("with a status projection: the state in words, its headline and one 'View booking' link", () => {
    expect(text(withStatus)).toContain("Your place is confirmed.");
    expect(withStatus).toContain('href="/booking/OUT-TEST-4821"');
    expect(text(withStatus)).toContain("View booking");
    expect(withStatus).toContain('<span class="sr-only">: Desert safari with dinner, OUT-TEST-4821</span>');
    expect(text(withStatus)).not.toContain("Get help with this trip");
    expect(withStatus).toContain("w-full sm:w-auto");
  });

  it("cancelled at the operator while the refund is checked: the pill agrees with the headline, for all items or none", () => {
    const item = (cancelled: boolean) => ({ state: "cancellation_processing", cancellation: { kind: "requested", status: "requested", requestKind: "supported", ...(cancelled ? { cancelled: true } : {}) } });
    const projection = (...items: object[]) => ({ state: "cancellation_processing", tone: "progress", headline: "Your booking is cancelled.", items }) as unknown as Parameters<typeof orderRowStatus>[0];
    const row = (p: ReturnType<typeof projection>) => text(renderToStaticMarkup(h(OrderRow, { order: ORDER, placement: "account_bookings", status: orderRowStatus(p) })));
    expect(orderRowStatus(projection(item(true)))).toEqual({ state: "cancelled", tone: "neutral", headline: "Your booking is cancelled." });
    expect(row(projection(item(true), item(true)))).not.toContain("Cancellation in progress");
    for (const p of [projection(item(false)), projection(item(true), item(false)), projection(item(true), { state: "confirmed", cancellation: { kind: "none" } })]) {
      expect(orderRowStatus(p)).toMatchObject({ state: "cancellation_processing", tone: "progress" });
      expect(row(p)).toContain("Cancellation in progress");
    }
  });

  it("without a projection: the stored status in words and the WhatsApp follow-up, no status-page link", () => {
    expect(text(without)).toContain("Confirmed");
    expect(text(without)).toContain("Get help with this trip");
    expect(without).not.toContain("/booking/");
    expect(text(without)).not.toContain("View booking");
  });

  it("without a projection: lists every item with date, time and guests, the first under its heading (review K, S-4)", () => {
    const timed = { ...ORDER, items: [{ ...ORDER.items[0], time: "15:00" }, ORDER.items[1]] };
    const html = renderToStaticMarkup(h(OrderRow, { order: timed, placement: "account_bookings" }));
    expect(html).toMatch(/<ul/);
    expect(text(html).match(/Desert safari with dinner/g)).toHaveLength(1);
    expect(text(html)).toMatch(/5 Dec,? 2026 · 15:00 · 2 adults, 1 child/);
    expect(text(html)).toMatch(/Dhow cruise · [^<]*6 Dec,? 2026 · 2 adults, 1 child/);
  });

  it("takes the date and the guests from the same item", () => {
    const mixed: CustomerOrderLike = {
      ...ORDER,
      items: [
        { title: "Later, with a party", date: "2026-12-09", pax: pax(4) },
        { title: "Earlier, no party", date: "2026-12-02" },
      ],
    };
    expect(orderGuestsLabel(mixed)).toBeUndefined();
    expect(orderMetaLine(mixed)).toMatch(/2 Dec,? 2026$/);
  });
});

describe("InquiryRow", () => {
  it("says where an open inquiry is as a numbered step, in the inquiry track's own words (lib/inquiry-stages)", () => {
    expect(inquiryRowStage("new")).toBe("Step 1 of 4: received");
    expect(inquiryRowStage("contacted")).toBe("Step 2 of 4: checking with the operator");
    expect(inquiryRowStage("quoted")).toBe("Step 3 of 4: options sent");
    expect(inquiryRowStage("payment_pending")).toBe("Step 4 of 4: confirm and pay");
  });

  it("uses the closed label once an inquiry is closed", () => {
    expect(inquiryRowStage("won")).toBe("Confirmed & paid");
    expect(inquiryRowStage("lost")).toBe("Closed");
  });

  it("shows the title, the stage, the reference at 14px ink-700 and one View link", () => {
    const html = renderToStaticMarkup(
      h(InquiryRow, {
        inquiry: { reference: "INQ-104821", status: "contacted", items: [{ id: "x", title: "Hot air balloon at sunrise" }] },
      }),
    );
    expect(text(html)).toContain("Hot air balloon at sunrise");
    expect(text(html)).toContain("Step 2 of 4: checking with the operator");
    expect(html).toContain('<p class="mt-1 text-sm tnum text-ink-700">Ref INQ-104821</p>');
    expect(html).toContain('href="/account/inquiries"');
    expect(html).toContain('<span class="sr-only"> inquiry INQ-104821</span>');
    expect(html.match(/<a /g)).toHaveLength(1);
  });
});

describe("RowSkeleton", () => {
  const html = renderToStaticMarkup(h(RowSkeleton, { label: "Loading your account" }));

  it("is announced once, with its label", () => {
    expect(html).toMatch(/^<div role="status" aria-live="polite">/);
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toContain('<span class="sr-only">Loading your account</span>');
  });

  it("draws three rows by default, hidden from assistive technology", () => {
    expect(html).toContain('<ul aria-hidden="true"');
    expect(html.match(/<li /g)).toHaveLength(3);
    expect(renderToStaticMarkup(h(RowSkeleton, { count: 2 })).match(/<li /g)).toHaveLength(2);
  });

  it("copies the account row's box and blocks, with the action block from sm", () => {
    expect(html).toContain("rounded-[var(--radius-card)] border border-ink-200 bg-paper p-4 sm:p-5");
    const first = html.slice(html.indexOf("<li "), html.indexOf("</li>"));
    expect([...first.matchAll(/data-skeleton="([a-z]+)"/g)].map((m) => m[1])).toEqual([...ROW_SKELETON_BLOCKS]);
    expect(first).toMatch(/data-skeleton="action" class="[^"]*hidden h-11[^"]*sm:block/);
  });
});
