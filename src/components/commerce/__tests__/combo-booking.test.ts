import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComboResolution } from "@/lib/catalog/combo-savings";
import type { Combo } from "@/lib/types";

/**
 * The combo booking panel shows "bought separately" and "You save" only for a
 * saving computed from today's part prices (frontend review 140, FR-2; owner
 * change 3). The stored comparison figure on the combo record is never shown.
 * Synthetic combo and figures.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }) }));
// A plain anchor in place of the router-aware link: no app router is mounted in a static render.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: unknown } & Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { AppProvider } = await import("@/components/providers/app-provider");
const { ComboBooking } = await import("../combo-booking");
const { BookingHost } = await import("../booking-widget-host");
const { SHEET_FOOTER_CLASS } = await import("../sheet-footer");

const combo: Combo = {
  slug: "test-pair",
  name: "Test pair",
  tagline: "Two test experiences",
  heroImage: "img:combo:test-pair:0",
  tier: "C",
  audience: "everyone",
  includedSlugs: ["part-a", "part-b"],
  bundlePrice: { inr: 9000, aed: 400 },
  // Stored figure that must never reach the screen: AED 777 per adult, 1,554 for the default two adults.
  separatePrice: { inr: 17000, aed: 777 },
  durationLabel: "Two days",
  validity: "Both within 14 days",
  highlights: [],
  upgrades: [],
  cancellationPolicy: "Free cancellation up to 24 hours before the first activity.",
  freeCancellationHours: 24,
  faqs: [],
  confirmation: "manual",
  fulfilmentMode: "inquiry",
};

const render = (resolution: ComboResolution, over: Partial<Combo> = {}, placement?: "column" | "sheet") =>
  renderToStaticMarkup(
    h(AppProvider, null, h(BookingHost, { children: h(ComboBooking, { combo: { ...combo, ...over }, resolution, placement }) })),
  );

const upgrade = (id: string, over: Partial<Combo["upgrades"][number]> = {}): Combo["upgrades"][number] => ({
  id,
  name: `Upgrade ${id}`,
  description: "",
  price: { inr: 2000, aed: 90 },
  perPerson: true,
  category: "comfort",
  ...over,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ComboBooking", () => {
  it("saving: shows today's separate total and the computed saving for the party, never the stored figure", () => {
    // Parts today: AED 300 + AED 200 = 500 per adult; bundle 400; saving 100. Two adults by default.
    const html = render({ state: "saving", separate: { inr: 11000, aed: 500 }, saving: { inr: 2000, aed: 100 } });
    expect(html).toContain("bought separately today");
    expect(html).toContain("You save");
    expect(html).toMatch(/1,000/);
    expect(html).not.toMatch(/1,554|777/);
    expect(html).not.toContain("line-through");
  });

  it("no_saving: no comparison and no saving", () => {
    const html = render({ state: "no_saving", separate: { inr: 9000, aed: 400 } });
    expect(html).not.toContain("bought separately");
    expect(html).not.toContain("You save");
    expect(html).not.toMatch(/1,554|777/);
  });

  it("incomplete: no comparison and no saving", () => {
    const html = render({ state: "incomplete" });
    expect(html).not.toContain("bought separately");
    expect(html).not.toContain("You save");
    expect(html).not.toMatch(/1,554|777/);
  });

  it("inquiry: no payment-mark wall and no 'all taxes included' claim on an indicative price", () => {
    const html = render({ state: "incomplete" });
    expect(html).not.toMatch(/UPI|GPay|RuPay|Netbanking|EMI|Razorpay/);
    expect(html).not.toContain("All taxes and fees included");
    expect(html).toContain("Indicative. We confirm the final price before you pay.");
  });

  it("instant: card marks only", () => {
    const html = render({ state: "no_saving", separate: { inr: 9000, aed: 400 } }, { fulfilmentMode: "instant" });
    expect(html).toContain("Visa");
    expect(html).toContain("Mastercard");
    expect(html).not.toMatch(/UPI|GPay|RuPay|Netbanking|EMI/);
  });
});

describe("ComboBooking (B3-3)", () => {
  it("the first date is the Dubai date, not the visitor's clock (21:00 UTC is the next day in Dubai)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T21:00:00Z"));
    const html = render({ state: "incomplete" });
    expect(html).toMatch(/Chosen: <b[^>]*>Wed 2 Dec<\/b>/);
    expect(html).not.toContain("Tue 1 Dec");
  });

  it("order: date, guests, upgrades, total, action, next line", () => {
    const html = render({ state: "incomplete" }, { upgrades: [upgrade("dinner")] });
    const steps = ["date", "guests", "total", "action", "next"].map((s) => html.indexOf(`data-booking-step="${s}"`));
    for (const i of steps) expect(i).toBeGreaterThan(-1);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    const upgrades = html.indexOf("Upgrade dinner");
    expect(upgrades).toBeGreaterThan(steps[1]);
    expect(upgrades).toBeLessThan(steps[2]);
  });

  it("upgrades show their own price with the unit, never a + difference; more than two fold behind Add extras", () => {
    const two = render({ state: "incomplete" }, { upgrades: [upgrade("dinner"), upgrade("car", { perPerson: false })] });
    expect(two).toContain("per guest");
    expect(two).toContain("per booking");
    expect(two).not.toMatch(/\+\s*<span class="ccy/);
    const three = render({ state: "incomplete" }, { upgrades: [upgrade("a"), upgrade("b"), upgrade("c")] });
    expect(three).toContain("Add extras (3)");
  });

  it("one primary action, the next-step line, WhatsApp as one line", () => {
    const html = render({ state: "incomplete" });
    expect(html).toContain("Request availability &amp; price");
    expect(html).toMatch(/we reply/);
    expect(html).toContain("Ask us on WhatsApp");
    const instant = render({ state: "incomplete" }, { fulfilmentMode: "instant" });
    expect(instant).toContain("Book this package");
    expect(instant).toContain("You pay by card on Stripe&#x27;s page. Nothing is charged before you confirm.");
  });

  it("in the booking sheet the panel drops its card and the action block is the sheet's footer", () => {
    expect(render({ state: "incomplete" }, {}, "column")).toContain("shadow-[var(--shadow-lift)]");
    const sheet = render({ state: "incomplete" }, {}, "sheet");
    expect(sheet).not.toContain("shadow-[var(--shadow-lift)]");
    expect(sheet).toContain(SHEET_FOOTER_CLASS);
  });

  it("the sheet footer holds the total and the action only; the next-step line scrolls with the fields (review S2)", () => {
    const sheet = render({ state: "incomplete" }, { fulfilmentMode: "instant" }, "sheet");
    const start = sheet.indexOf(SHEET_FOOTER_CLASS);
    const next = sheet.indexOf('data-booking-step="next"');
    const action = sheet.indexOf('data-booking-step="action"');
    expect(start).toBeGreaterThan(-1);
    expect(action).toBeGreaterThan(start);
    // The footer's closing tags come between the action and the next-step line.
    expect(sheet.slice(action, next)).toMatch(/<\/button><\/div><\/div>/);
    expect(sheet.indexOf("You pay by card on Stripe")).toBeGreaterThan(next);
  });

  it("source: the date comes from the shared state (Dubai date), the cart line is unchanged", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/combo-booking.tsx"), "utf8");
    expect(src).not.toContain("toDateKey(new Date())");
    expect(src).toContain("const today = useDubaiToday();");
    expect(src).toContain("useBookingSelection()");
    expect(src).toContain('id: `combo-${combo.slug}-${date}`,');
    expect(src).toContain('time: "We\'ll sequence your slots",');
  });
});
