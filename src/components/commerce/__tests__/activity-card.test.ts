import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CardActivity } from "@/lib/catalog/card";

/**
 * The activity card (preview C2; plan 10 B2-1; owner changes 2 and 6). With
 * every flag set on the listing it still shows at most one photo badge, no
 * pill row, one link and one button (the heart), and none of the removed
 * actions. Synthetic listing.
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
const { ActivityCard, UnavailableActivityCard, focusRestoredSave, heartAfterUnsave, unsaveFocusTarget } = await import("../activity-card");

const everyFlag = {
  id: "act-synthetic",
  slug: "synthetic-safari",
  title: "Synthetic desert safari",
  subtitle: "A subtitle that must not be on the card",
  tier: "A",
  categorySlug: "synthetic-category",
  images: ["dune-sunset"],
  imageAlt: "Dunes at sunset",
  rating: 4.9,
  reviewCount: 1200,
  bookedThisMonth: 300,
  durationMinutes: 360,
  isPrivate: true,
  pickupIncluded: true,
  confirmation: "instant",
  fulfilmentMode: "instant",
  freeCancellationHours: 24,
  mobileVoucher: true,
  dietary: ["jain", "veg", "halal"],
  suitability: ["seniors", "kids"],
  location: "Dubai desert · Al Marmoom",
  timeSlots: ["15:00"],
  price: { adult: { inr: 3000, aed: 135 } },
  quoteOnly: false,
  variants: [],
  addOns: [],
  badges: ["bestseller", "selling_fast"],
} as unknown as CardActivity;

function visible(html: string): string {
  return html
    .replace(/<span class="sr-only">[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

const render = (props: Record<string, unknown> = {}, activity: CardActivity = everyFlag) =>
  renderToStaticMarkup(
    h(AppProvider, null, h(ActivityCard, { activity, ...props })),
  );

describe("ActivityCard with every flag set", () => {
  const html = render();
  const text = visible(html);

  it("one link and one button (the heart)", () => {
    expect(count(html, /<a\b/g)).toBe(1);
    expect(count(html, /<button\b/g)).toBe(1);
    expect(html).toMatch(/<button[^>]*aria-label="Save Synthetic desert safari"/);
  });

  it("at most one photo badge, and no pill row", () => {
    expect(count(text, /Free cancellation/g)).toBe(1);
    expect(text).not.toMatch(/\bPrivate\b/);
    expect(text).not.toMatch(/Instant confirmation/i);
    expect(text).not.toMatch(/Jain|Veg|Halal|Senior/i);
  });

  it("no Compare, no Add to inquiry, no WhatsApp, no Non-refundable, no category label, no subtitle", () => {
    expect(text).not.toMatch(/compare/i);
    expect(text).not.toMatch(/inquiry/i);
    expect(text).not.toMatch(/whatsapp|ask about this/i);
    expect(text).not.toMatch(/non-refundable/i);
    expect(text).not.toMatch(/synthetic category/i);
    expect(text).not.toContain("subtitle");
    expect(text).not.toMatch(/bestseller|selling fast|booked/i);
  });

  it("one meta line, the price and the Book now cue", () => {
    expect(text).toContain("6 hours · Hotel pickup");
    expect(text).toContain("per adult");
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>Book now/);
  });

  it("compact uses the 16:9 photo", () => {
    expect(render({ layout: "compact" })).toContain("aspect-[16/9]");
  });
});

describe("ActivityCard cues and states", () => {
  it("an inquiry listing reads See details", () => {
    const html = render({}, { ...everyFlag, fulfilmentMode: "inquiry", confirmation: "manual" } as CardActivity);
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>See details/);
    expect(visible(html)).not.toContain("Book now");
  });

  it("a zero price reads Price on request and never Book now", () => {
    const html = render({}, { ...everyFlag, price: { adult: { inr: 0, aed: 0 } } } as CardActivity);
    expect(visible(html)).toContain("Price on request");
    expect(visible(html)).not.toContain("Book now");
  });

  it("the row layout is one link too", () => {
    expect(count(render({ layout: "row" }), /<a\b/g)).toBe(1);
  });

  it("unavailable: the reason sits over the photo and only the photo fades", () => {
    const html = renderToStaticMarkup(
      h(AppProvider, null, h(UnavailableActivityCard, { activity: everyFlag, reason: "Sold out on 3 Dec" })),
    );
    expect(visible(html)).toContain("Sold out on 3 Dec");
    expect(html).toContain("grayscale");
  });
});

describe("ActivityCard source", () => {
  const src = readFileSync(join(process.cwd(), "src/components/commerce/activity-card.tsx"), "utf8");

  it("builds on ListingCard and cardModel, with no badge imports beyond the generic Badge", () => {
    expect(src).toMatch(/from "\.\/listing-card"/);
    expect(src).toMatch(/cardModel\(/);
    expect(src).not.toMatch(/InstantBadge|FreeCancellationBadge|PrivateBadge|VegBadge|SeniorFriendlyBadge/);
  });

  it("undo on unsave: offers Undo only when the heart removes a saved listing", () => {
    expect(src).toMatch(/if \(removing && undoOnUnsave\)/);
    expect(src).toMatch(/offerUndo\(\{\s*message: "Removed from saved"/);
  });

  it("undo restores through restoreSaved at the old index (no activity_saved event), then moves focus", () => {
    const onHeart = src.slice(src.indexOf("const onHeart = () => {"), src.indexOf("return (\n    <ListingCard"));
    expect(onHeart).toContain("const index = wishlist.indexOf(slug);");
    const onUndo = onHeart.slice(onHeart.indexOf("onUndo:"));
    expect(onUndo).toContain("restoreSaved(slug, index);");
    // The undo must not go through toggleWishlist, which sends activity_saved.
    expect(onUndo).not.toContain("toggleWishlist");
    expect(onUndo).not.toMatch(/\btrack\(/);
    expect(onUndo).toMatch(/window\.setTimeout\(\(\) => focusRestoredSave\(slug, heartRef\.current\), 0\)/);
    // The heart carries the slug so a re-rendered card's heart can be found.
    expect(src).toMatch(/ref=\{heartRef\}\s*type="button"\s*data-save-slug=\{activity\.slug\}/);
  });

  it("no inline button shadow, no emoji", () => {
    expect(src).not.toContain("shadow-[0_2px_0");
    expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

/** A stand-in element and document: the unit project runs without a DOM. */
function fakeEl(opts: { slug?: string; shown?: boolean; connected?: boolean; tabindex?: string } = {}) {
  const attrs = new Map<string, string>(opts.tabindex ? [["tabindex", opts.tabindex]] : []);
  const el = {
    focused: 0,
    isConnected: opts.connected ?? true,
    dataset: { saveSlug: opts.slug },
    getClientRects: () => ({ length: opts.shown === false ? 0 : 1 }),
    focus: () => {},
    hasAttribute: (n: string) => attrs.has(n),
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    getAttribute: (n: string) => attrs.get(n) ?? null,
  };
  el.focus = () => {
    el.focused++;
  };
  return el;
}
type FakeEl = ReturnType<typeof fakeEl>;
function fakeDoc(hearts: FakeEl[], main: FakeEl | null) {
  return {
    querySelectorAll: (sel: string) => {
      expect(sel).toBe("button[data-save-slug]");
      return hearts;
    },
    getElementById: (id: string) => (id === "main" ? main : null),
  } as unknown as Parameters<typeof focusRestoredSave>[2];
}

describe("focus after Undo on an unsave", () => {
  it("goes back to the heart that was pressed when that card is still on the page", () => {
    const own = fakeEl({ slug: "a" });
    const main = fakeEl();
    focusRestoredSave("a", own as unknown as HTMLElement, fakeDoc([own], main));
    expect(own.focused).toBe(1);
    expect(main.focused).toBe(0);
  });

  it("finds the restored card's new heart by its slug when the pressed one unmounted (the saved list)", () => {
    const gone = fakeEl({ slug: "a", connected: false });
    const other = fakeEl({ slug: "b" });
    const hidden = fakeEl({ slug: "a", shown: false });
    const restored = fakeEl({ slug: "a" });
    const main = fakeEl();
    focusRestoredSave("a", gone as unknown as HTMLElement, fakeDoc([other, hidden, restored], main));
    expect(gone.focused).toBe(0);
    expect(other.focused).toBe(0);
    expect(hidden.focused).toBe(0);
    expect(restored.focused).toBe(1);
    expect(main.focused).toBe(0);
  });

  it("falls back to the main content, made focusable by script only, when the heart is not on screen", () => {
    const main = fakeEl();
    focusRestoredSave("a", null, fakeDoc([fakeEl({ slug: "a", shown: false })], main));
    expect(main.focused).toBe(1);
    expect(main.getAttribute("tabindex")).toBe("-1");
  });

  it("keeps a tabindex the main element already has", () => {
    const main = fakeEl({ tabindex: "0" });
    focusRestoredSave("a", null, fakeDoc([], main));
    expect(main.focused).toBe(1);
    expect(main.getAttribute("tabindex")).toBe("0");
  });
});

describe("focus after an unsave on the saved list (review S-2)", () => {
  it("picks the next card's heart, else the previous, else the heading (null)", () => {
    expect(heartAfterUnsave(["a", "b", "c"], "a")).toBe("b");
    expect(heartAfterUnsave(["a", "b", "c"], "b")).toBe("c");
    expect(heartAfterUnsave(["a", "b", "c"], "c")).toBe("b");
    expect(heartAfterUnsave(["a"], "a")).toBeNull();
    expect(heartAfterUnsave(["a", "b"], "zz")).toBeNull();
  });

  /** A heart inside (or outside) a list marked by the page. */
  function heartIn(list: { hearts: unknown[]; heading?: string } | null) {
    const listEl = list
      ? {
          dataset: { unsaveHeading: list.heading },
          querySelectorAll: (sel: string) => {
            expect(sel).toBe("button[data-save-slug]");
            return list.hearts;
          },
        }
      : null;
    return {
      closest: (sel: string) => {
        expect(sel).toBe("[data-unsave-list]");
        return listEl;
      },
    };
  }
  const docWith = (heading: unknown) => ({ getElementById: (id: string) => (id === "saved-title" ? heading : null) }) as unknown as Document;

  it("is the next heart in the list, chosen while the card is still in it", () => {
    const list = { hearts: [] as unknown[], heading: "saved-title" };
    const own = heartIn(list);
    const next = { name: "next" };
    list.hearts.push({ name: "before" }, own, next);
    expect(unsaveFocusTarget(own as unknown as HTMLElement, docWith({ name: "heading" }))).toBe(next);
  });

  it("is the list's heading when the card was the only one", () => {
    const list = { hearts: [] as unknown[], heading: "saved-title" };
    const own = heartIn(list);
    list.hearts.push(own);
    const heading = { name: "heading" };
    expect(unsaveFocusTarget(own as unknown as HTMLElement, docWith(heading))).toBe(heading);
  });

  it("is undefined outside a saved list (the card stays, so focus stays on its heart)", () => {
    expect(unsaveFocusTarget(heartIn(null) as unknown as HTMLElement, docWith(null))).toBeUndefined();
    expect(unsaveFocusTarget(null, docWith(null))).toBeUndefined();
  });

  it("the heart moves focus after an unsave from the saved list, before Undo is offered", () => {
    const src = readFileSync(join(process.cwd(), "src/components/commerce/activity-card.tsx"), "utf8");
    const onHeart = src.slice(src.indexOf("const onHeart = () => {"), src.indexOf("return (\n    <ListingCard"));
    const pick = onHeart.indexOf("const afterUnsave = removing && undoOnUnsave ? unsaveFocusTarget(heartRef.current) : undefined;");
    expect(pick).toBeGreaterThan(-1);
    expect(pick).toBeLessThan(onHeart.indexOf("toggleWishlist(slug);"));
    expect(onHeart).toContain("if (afterUnsave !== undefined) window.setTimeout(() => focusOrMain(afterUnsave), 0);");
  });

  it("the saved page marks its grid and makes its heading focusable", () => {
    // The list moved to the public /saved in Batch 7 (B7-3); the review S-1 wiring moved with it.
    const page = readFileSync(join(process.cwd(), "src/app/saved/saved-client.tsx"), "utf8");
    expect(page).toContain('const SAVED_HEADING_ID = "saved-title";');
    expect(page).toContain('<h1 id={SAVED_HEADING_ID} ref={headingRef} tabIndex={-1} className="text-[1.75rem] sm:text-3xl">');
    expect(page).toContain('data-unsave-list="" data-unsave-heading={SAVED_HEADING_ID}');
  });
});
