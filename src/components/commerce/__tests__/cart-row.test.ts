import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CartRow, cartModeSentence } from "../cart-row";
import type { CartItem } from "@/lib/types";
import { cancellationPolicyBeforeQuote } from "@/lib/utils";

/**
 * Cart row and the summary's mode sentence (frontend review 140, B4-2,
 * preview P14, owner pick 21 kept as built). Synthetic lines and figures.
 */

const ITEM: CartItem = {
  id: "zz-line-1",
  kind: "activity",
  slug: "zz-synthetic-frame",
  title: "Synthetic frame ticket",
  image: "/icon.svg",
  date: "2026-12-05",
  time: "17:00",
  pax: { adult: 2, child: 1, infant: 0, senior: 0 },
  addOnIds: [],
  unit: { inr: 5000, aed: 220 },
  total: { inr: 12000, aed: 530 },
  confirmation: "instant",
  fulfilmentMode: "instant",
  freeCancellationHours: 24,
  durationMinutes: 90,
};

const render = (over: Partial<CartItem> = {}, unavailable = false) =>
  renderToStaticMarkup(
    createElement(CartRow, { item: { ...ITEM, ...over }, currency: "AED", unavailable, onRemove: () => {} }),
  );

describe("CartRow", () => {
  it("shows title, guests and time, one policy sentence and the price; no badge", () => {
    const html = render();
    expect(html).toContain("Synthetic frame ticket");
    expect(html).toContain("2 adults, 1 child · 17:00");
    expect(html).toContain(cancellationPolicyBeforeQuote(24).replace(/'/g, "&#x27;"));
    expect(html.match(/data-testid="cart-cancellation-policy"/g)).toHaveLength(1);
    expect(html).toContain("530");
    expect(html).not.toMatch(/Instant confirmation|Free cancellation ·|We confirm before you pay|Book and pay online/);
  });

  it("keeps the chosen option in the line", () => {
    expect(render({ variantName: "Synthetic sunset slot" })).toContain("Synthetic sunset slot · 2 adults, 1 child · 17:00");
  });

  it("an open-dated ticket gets the non-refundable sentence, as on the activity page", () => {
    const html = render({ openDatedTicket: true });
    expect(html).toContain(
      cancellationPolicyBeforeQuote(24, { openDatedTicket: true }).replace(/'/g, "&#x27;").replace(/"/g, "&quot;"),
    );
  });

  it("the Remove button has the id focus targets, 44px and the line's name", () => {
    const html = render();
    expect(html).toMatch(/<button id="cart-remove-zz-line-1" type="button" class="[^"]*\bh-11\b[^"]*\bmin-w-11\b/);
    expect(html).toContain('<span class="sr-only">Remove Synthetic frame ticket</span>');
  });

  it("the photo is not a second tab stop", () => {
    const photo = /<a [^>]*>/.exec(render())?.[0] ?? "";
    expect(photo).toContain('tabindex="-1"');
    expect(photo).toContain('aria-hidden="true"');
  });

  it("an unavailable line is muted, says so, shows no price or policy, and its Remove is labelled", () => {
    const html = render({}, true);
    expect(html).toContain('data-unavailable="true"');
    expect(html).toContain("No longer available");
    expect(html).not.toContain("cart-cancellation-policy");
    expect(html).not.toContain("530");
    expect(html).toContain('Remove<span class="sr-only"> Synthetic frame ticket</span>');
  });
});

describe("cartModeSentence", () => {
  const instant = { fulfilmentMode: "instant" as const };
  const inquiry = { fulfilmentMode: "inquiry" as const };

  it("instant checkout", () => {
    expect(cartModeSentence([instant, instant], false)).toBe("You book and pay for the whole trip online in one go.");
  });

  it("one line needs our team: the preview's sentence", () => {
    expect(cartModeSentence([instant, inquiry], true)).toBe(
      "One of these needs our team to confirm it, so the whole trip goes to us first. You pay after we confirm.",
    );
  });

  it("follows the route it is given for every other cart", () => {
    expect(cartModeSentence([inquiry], true)).toBe("This one needs our team to confirm it first. You pay after we confirm.");
    expect(cartModeSentence([inquiry, inquiry], true)).toBe("Our team confirms these with the operators first. You pay after we confirm.");
    expect(cartModeSentence([instant, inquiry, inquiry], true)).toBe(
      "Some of these need our team to confirm them, so the whole trip goes to us first. You pay after we confirm.",
    );
    // All bookable online but over the per-order cap: still goes to the team.
    expect(cartModeSentence(Array(6).fill(instant), true)).toBe(
      "A trip this size goes to our team to confirm first. You pay after we confirm.",
    );
  });
});

/* ---------------------------------------------------------------------------
 * The cart page wiring (client page, no render harness): pinned on the source,
 * comments removed and whitespace collapsed.
 * ------------------------------------------------------------------------ */

const read = (path: string) =>
  readFileSync(join(process.cwd(), path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");

describe("cart page (B4-2)", () => {
  const shell = read("src/app/cart/page.tsx");
  const src = read("src/app/cart/cart-client.tsx");
  const row = read("src/components/commerce/cart-row.tsx");

  it("page.tsx is a server shell with the h1 and the client part", () => {
    expect(shell).not.toContain('"use client"');
    expect(shell).toContain("Your Dubai trip</h1>");
    expect(shell).toContain("<CartClient />");
    // The body pads for the phone bar (globals.css); the page does not add it a second time.
    expect(shell).toContain('className="container-page py-6 pb-8 lg:pb-16"');
    expect(shell).not.toContain("--sticky-bar-h,0px");
  });

  it("the route and what continue sends are unchanged", () => {
    expect(src).toContain("const inquiry = cartGoesToInquiry(cart);");
    expect(src).toContain('const nextHref = inquiry ? "/inquiry" : "/checkout";');
    expect(src).not.toMatch(/\b(removeFromCart|updateCartItem|clearCart)\([^)]*retired/);
  });

  it("no badge component on the cart", () => {
    for (const s of [src, row]) {
      expect(s).not.toMatch(/components\/ui\/badge|<Badge\b|<InstantBadge\b/);
    }
  });

  it("an unavailable line is left out of the estimate and blocks the next step with the reason", () => {
    expect(src).toContain("const available = useMemo(() => cart.filter((i) => !unavailableIds.has(i.id)), [cart, unavailableIds]);");
    expect(src).toContain("inr: available.reduce((s, i) => s + i.total.inr, 0)");
    expect(src).toContain("aed: available.reduce((s, i) => s + i.total.aed, 0)");
    expect(src).toContain('"Remove the unavailable item to continue."');
    expect(src).toMatch(/aria-disabled="true" aria-describedby=\{`cart-blocked-\$\{where\}`\}/);
    expect(src).toContain('id="cart-blocked-summary"');
    expect(src).toContain('id="cart-blocked-bar"');
  });

  it("one always-mounted status line announces the unavailable items and the reason (review J S2)", () => {
    // The region is not inside a `blocked &&` branch, so a later change to it is announced.
    expect(src).toMatch(/<p\s+id="cart-blocked-summary"\s+role="status"/);
    expect(src).not.toMatch(/\{blocked && \(\s*<p id="cart-blocked-summary"/);
    expect(src).toContain('`${unavailableTitles.join(", ")} ${unavailableTitles.length === 1 ? "is" : "are"} no longer available.`');
    expect(src).toContain("{blockedAnnouncement} </span>");
    // Only one live region for it: the sticky bar's copy is not a second one.
    expect(src.match(/role="status"/g)).toHaveLength(1);
    expect(src).not.toMatch(/id="cart-blocked-bar"[^>]*(role=|aria-live)/);
  });

  it("the mode is said once, in the summary; the total is an estimate", () => {
    expect(src.match(/cartModeSentence\(/g)).toHaveLength(1);
    expect(src).not.toMatch(/ConfirmFirstNote|IndicativePriceNote|Review your total again/);
    expect(src).toContain("Estimated total");
  });

  it("clash sentences come from the tested helper; the upsell makes no behavioural claim", () => {
    expect(src).toContain("findClashes(available).map((c) => ({ key: `${c.first.id}:${c.second.id}`, text: clashSentence(c) }))");
    expect(src).toContain("<li key={c.key}>{c.text}</li>");
    expect(src).not.toContain("both start around");
    expect(src).not.toContain("Most suppliers");
    expect(src).toContain('<SectionHeading id="add-more" title="More to do in Dubai" />');
    expect(src).not.toMatch(/Goes well with|Add to the same inquiry/);
  });

  it("day headings are text, with the count", () => {
    expect(src).toContain('{shortDay(date)} · {items.length} {items.length === 1 ? "activity" : "activities"}');
    expect(src).not.toContain("rounded-full bg-sun-100");
  });

  it("the phone action bar is the foundation StickyActionBar, one per page", () => {
    expect(src.match(/<StickyActionBar\b/g)).toHaveLength(1);
    expect(src).toMatch(/<StickyActionBar label="Trip total and next step" className="lg:hidden"/);
    expect(src).not.toContain("fixed inset-x-0 bottom-0");
  });
});
