import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Task pages sweep, undo wiring and the design-system page (frontend review
 * 140, Batch 2, package B2-7; build plan 10 section 5 and pick 8). These are
 * client pages with no render harness, so the wiring is pinned on the source,
 * comments removed and whitespace collapsed.
 */
const root = process.cwd();
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\s+/g, " ");

const TASK_PAGES = [
  "src/app/cart/page.tsx",
  "src/app/cart/cart-client.tsx",
  "src/components/commerce/cart-row.tsx",
  "src/app/support/page.tsx",
  "src/app/faq/page.tsx",
  "src/app/account/page.tsx",
  "src/app/saved/saved-client.tsx",
  "src/app/search/page.tsx",
  "src/components/commerce/compare.tsx",
  "src/app/inquiry/confirmation/page.tsx",
  "src/app/design-system/page.tsx",
];

// B4-2 split the cart: the h1 is in the server shell (page.tsx), the removal and focus
// wiring in cart-client.tsx, and the Remove button in commerce/cart-row.tsx.
describe("cart remove offers Undo (pick 8)", () => {
  const src = read("src/app/cart/cart-client.tsx");
  const row = read("src/components/commerce/cart-row.tsx");

  it("captures the line and its index, removes it, then offers Undo that restores it in place", () => {
    expect(src).toContain("const index = cart.findIndex((i) => i.id === item.id);");
    const removeAt = src.indexOf("removeFromCart(item.id);");
    const offerAt = src.indexOf("offerUndo({ message: `Removed ${item.title}`, onUndo: () => { focusAfterRemove.current = item.id; restoreCartItem(item, index); }, });");
    expect(removeAt).toBeGreaterThan(src.indexOf("const index = cart.findIndex"));
    expect(offerAt).toBeGreaterThan(removeAt);
  });

  it("Undo puts focus on the restored line's Remove button, set before the cart re-renders (review S-1)", () => {
    const onUndo = src.slice(src.indexOf("onUndo: () => {"), src.indexOf("}, });", src.indexOf("onUndo: () => {")));
    expect(onUndo.indexOf("focusAfterRemove.current = item.id;")).toBeGreaterThan(-1);
    expect(onUndo.indexOf("focusAfterRemove.current = item.id;")).toBeLessThan(onUndo.indexOf("restoreCartItem(item, index);"));
  });

  it("the remove button calls the Undo path, is 44px and keeps its accessible name", () => {
    expect(src).toContain("onRemove={() => removeLine(item)}");
    expect(src).not.toContain("removeFromCart(item.id)}");
    expect(row).toMatch(/onClick=\{onRemove\}\s+className=\{cn\(\s*"flex h-11 min-w-11 /);
    expect(row).toContain('<span className="sr-only">Remove {item.title}</span>');
    expect(row).toContain('Remove<span className="sr-only"> {item.title}</span>');
  });

  it("sends no analytics of its own for the restore", () => {
    expect(src).not.toMatch(/\btrack\(/);
    expect(row).not.toMatch(/\btrack\(/);
  });
});

describe("cart remove keeps focus on the page (lead integration, wave 2B)", () => {
  const src = read("src/app/cart/cart-client.tsx");
  const row = read("src/components/commerce/cart-row.tsx");

  it("picks the target from the lines in the order shown, before the line is removed", () => {
    expect(src).toContain("const shown = byDate.flatMap(([, items]) => items.map((i) => i.id));");
    const pickAt = src.indexOf("focusAfterRemove.current = focusAfterRemoval(shown, item.id);");
    expect(pickAt).toBeGreaterThan(-1);
    expect(pickAt).toBeLessThan(src.indexOf("removeFromCart(item.id);"));
  });

  it("moves focus once the cart has re-rendered: a Remove button by id, or the heading", () => {
    expect(src).toContain("document.getElementById(target === null ? CART_HEADING_ID : removeButtonId(target))?.focus();");
    expect(src).toMatch(/\}, \[cart\]\);/);
    expect(row).toMatch(/<button\s+id=\{removeButtonId\(item\.id\)\}\s+type="button"\s+onClick=\{onRemove\}/);
    expect(read("src/app/cart/page.tsx")).toContain('<h1 id={CART_HEADING_ID} tabIndex={-1} className="text-[1.75rem] sm:text-3xl">Your Dubai trip</h1>');
  });
});

describe("saved list offers Undo after an unsave (pick 8)", () => {
  const src = read("src/app/saved/saved-client.tsx");

  it("the saved cards pass undoOnUnsave", () => {
    expect(src).toMatch(/<ActivityCard\s+key=\{a\.slug\}\s+activity=\{a\}\s+position=\{i \+ 1\}\s+source="wishlist"\s+undoOnUnsave\s+\/>/);
  });

  it("shows no unbacked 'Often saved alongside these' suggestions", () => {
    expect(src).not.toMatch(/<h3[^>]*>\s*Often saved alongside these/);
    expect(src).not.toContain("wishlist_suggestions");
  });
});

describe("task pages carry no deprecated card props and no kicker", () => {
  it.each(TASK_PAGES)("%s", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/\bshowCompare\b|\bshowInquiry\b|\bshowWhatsApp\b/);
    expect(src).not.toMatch(/\bkicker[=:]/);
  });
});

describe("no emoji on the task pages or in the header menu", () => {
  const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{FE0F}]/u;
  it.each([...TASK_PAGES, "src/components/layout/header.tsx"])("%s", (file) => {
    const src = read(file);
    expect(src).not.toMatch(EMOJI);
    expect(src).not.toContain(".emoji}");
  });
});

describe("radius standard on the task pages", () => {
  it.each(TASK_PAGES.filter((f) => !f.includes("design-system")))("%s uses no hero radius", (file) => {
    expect(read(file)).not.toContain("--radius-tile");
  });
});

describe("/design-system shows the reduced set", () => {
  const src = read("src/app/design-system/page.tsx");

  it("imports nothing deleted and no invented trust figure", () => {
    expect(src).not.toMatch(/EditorPickBadge|\bSticker\b|\bStat\b|\bRating\b/);
    expect(src).not.toContain("18,400+");
    expect(src).not.toContain("₹");
  });

  it("shows each Batch 2 import once, with its source named", () => {
    for (const name of ["<ChipGroup", "<ChipLink", "<RemovableChip", "<Field", "<PhoneField", "<CodeEntry", "<EmptyState", "<ActivityCardSkeleton", "<CategoryCard", "<ComboCard", "<CollectionCard", "offerUndo("]) {
      expect(src, name).toContain(name);
    }
    for (const source of ["shadcnstore", "ziegfiroyt", "cnippet-dev", "wensity", "arihantcodes_1f7b8c4d", "kuratlielia"]) {
      expect(src, source).toContain(source);
    }
  });
});

describe("deprecated badges are deleted", () => {
  const src = read("src/components/ui/badge.tsx");
  it("badge.tsx no longer defines EditorPickBadge or Sticker", () => {
    expect(src).not.toMatch(/export (const|function) (EditorPickBadge|Sticker)\b/);
  });
});
