import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, expectNoRunningAnimations, expectTabReaches } from "./support/a11y";
import { LISTED_START_SLUG, PICKUP_SLUG } from "./support/a11y-shop";
import {
  cartLine,
  dubaiDate,
  expectAxeClean,
  expectVisibleFocusOn,
  instantActivity,
  plantCart,
  preparePage,
  readCart,
} from "./support/controls";
import type { Activity, CartItem } from "../src/lib/types";

/**
 * The Batch 2 shared components in the browser (frontend review 140; build
 * plan 07 section 4 "Browser specs", plan 10 step 14; independent review of
 * Batch 2, S-4). Runs in the `a11y` project against the synthetic shop
 * (scripts/shop/a11y.sh); synthetic data only.
 *
 * Checked: axe (serious and critical, outside the tracked KNOWN_AXE_ISSUES)
 * on home, search, one product page, /contact and /inquiry; no horizontal
 * scroll and every visible text control at 16px or more at 375 px; an icon in
 * a shared Button beside its label at 320, 768 and 1280 px; no running
 * animation on a card grid under reduced motion; Tab reaches a card's link
 * with a visible focus; the filter chips by keyboard (arrows, Home, End,
 * Space) and focus after an applied filter is removed (S-7); the undo pill
 * after a cart removal: announced with its key, held while the visitor makes
 * no pointer move, Control+Z and the Undo button restore the line and focus
 * it, Escape gives focus back and never undoes (S-1, S-2, S-3).
 */

const PAGES = [
  { name: "home", path: "/" },
  { name: "search", path: "/search" },
  { name: "product page", path: `/activities/${LISTED_START_SLUG}` },
  { name: "contact", path: "/contact" },
  { name: "inquiry", path: "/inquiry" },
] as const;

const PHONE_375 = { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 } as const;

test.beforeEach(async ({ page }) => {
  await preparePage(page);
});

async function open(page: Page, path: string): Promise<void> {
  const res = await page.goto(path);
  expect(res?.status(), `${path} answers`).toBeLessThan(400);
  await expect(page.locator("main h1").first()).toBeAttached();
}

test.describe("axe on the storefront templates", () => {
  for (const p of PAGES) {
    test(`${p.name}: no serious or critical violations`, async ({ page }) => {
      await open(page, p.path);
      await expectAxeClean(page);
    });
  }
});

test.describe("375 px wide", () => {
  test.use(PHONE_375);
  for (const p of PAGES) {
    test(`${p.name}: no horizontal scroll; every visible text control is at least 16px`, async ({ page }) => {
      await open(page, p.path);
      await expectNoHorizontalScroll(page);
      const small = await page.evaluate(() => {
        const NOT_TEXT = new Set(["checkbox", "radio", "hidden", "range", "submit", "button", "reset", "file", "color", "image"]);
        return [...document.querySelectorAll<HTMLElement>("input, select, textarea")]
          .filter((el) => !(el instanceof HTMLInputElement && NOT_TEXT.has(el.type)))
          .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden")
          .map((el) => ({ id: el.id || el.getAttribute("aria-label") || el.getAttribute("name") || el.tagName, size: Number.parseFloat(getComputedStyle(el).fontSize) }))
          .filter((c) => c.size < 16);
      });
      expect(small, "text controls under 16px (phones zoom the page on focus)").toEqual([]);
    });
  }
});

test.describe("a button's icon sits beside its label", () => {
  const BUTTONS = [
    { path: "/inquiry/track", name: "Show my inquiry" },
    { path: "/inquiry/track", name: "Message us on WhatsApp" },
    { path: "/contact", name: "Chat with a Dubai expert" },
    { path: "/login", name: "Send code" },
  ] as const;
  for (const width of [320, 768, 1280]) {
    test(`${width} px wide`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      for (const b of BUTTONS) {
        await open(page, b.path);
        const button = page.locator("main").getByRole("button", { name: b.name }).first();
        await expect(button).toBeVisible();
        const at = await button.evaluate((el) => {
          const icon = el.querySelector("svg")!.getBoundingClientRect();
          const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          range.selectNodeContents(words.nextNode()!);
          const label = range.getBoundingClientRect();
          return { middle: icon.top + icon.height / 2, right: icon.right, top: label.top, bottom: label.bottom, left: label.left };
        });
        expect(at.left - at.right, `${b.name}: a gap between the icon and the label`).toBeGreaterThanOrEqual(6);
        expect(at.middle, `${b.name}: the icon is not above the label`).toBeGreaterThan(at.top);
        expect(at.middle, `${b.name}: the icon is not below the label`).toBeLessThan(at.bottom);
      }
    });
  }
});

test("320 px wide: the result count beside Filters and Sort is never cut off", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const query of ["freeCancellation=1", "freeCancellation=1&sort=price_asc"]) {
    await open(page, `/search?${query}`);
    const count = page.locator("main p").filter({ hasText: /^\d+ results$/ });
    await expect(count).toBeVisible();
    const box = (await count.boundingBox())!;
    expect(box.x + box.width, `${query}: the count ends inside the screen`).toBeLessThanOrEqual(320);
  }
});

test.describe("card grid", () => {
  const firstCardLink = (page: Page) => page.locator("main article h3 a, main article h2 a").first();

  test.describe("prefers-reduced-motion: reduce", () => {
    test.use({ reducedMotion: "reduce" });
    test("no running animation on the search card grid", async ({ page }) => {
      await open(page, "/search");
      await expect(page.locator("main article").first()).toBeVisible();
      await expectNoRunningAnimations(page);
    });
  });

  test("Tab reaches the first card's link, with a visible focus", async ({ page }) => {
    await open(page, "/search");
    await expectTabReaches(page, firstCardLink(page), 200);
  });
});

test.describe("filter chips by keyboard (search sidebar)", () => {
  const sidebar = (page: Page) => page.locator('aside[aria-label="Filters"]');
  const meals = (page: Page) => sidebar(page).getByRole("group", { name: "Meals" });
  const chip = (page: Page, name: string) => meals(page).getByRole("button", { name, exact: true });
  const applied = (page: Page, name: string) => page.getByRole("group", { name: "Active filters" }).getByRole("button", { name: `Remove filter: ${name}` });

  test("arrows, Home and End move between chips; Space toggles; removing applied filters keeps focus on the page", async ({ page }) => {
    await open(page, "/search");
    await expect(meals(page)).toBeVisible();

    // One tab stop for the group; arrows wrap, Home and End jump.
    await chip(page, "Vegetarian").focus();
    await page.keyboard.press("ArrowRight");
    await expectVisibleFocusOn(chip(page, "Jain"));
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "Vegetarian")).toBeFocused();
    await page.keyboard.press("End");
    await expect(chip(page, "Jain")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(chip(page, "Vegetarian")).toBeFocused();

    await page.keyboard.press("Space");
    await expect(page).toHaveURL(/dietary=veg(?!,)/);
    await expect(chip(page, "Vegetarian")).toHaveAttribute("aria-pressed", "true");
    await chip(page, "Jain").focus();
    await page.keyboard.press("Space");
    await expect(page).toHaveURL(/dietary=veg(%2C|,)jain/);
    await expect(chip(page, "Jain")).toHaveAttribute("aria-pressed", "true");

    // Remove the first applied filter: focus moves to the next chip, not <body>.
    await applied(page, "Vegetarian").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/dietary=jain/);
    await expect(applied(page, "Vegetarian")).toHaveCount(0);
    await expect(applied(page, "Jain")).toBeFocused();

    // Remove the last one: the row leaves with it, focus goes to the results heading.
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/dietary=/);
    await expect(page.locator("#search-results-title")).toBeFocused();
  });
});

test.describe("undo after a cart removal", () => {
  let activity: Activity;
  let lines: CartItem[];

  test.beforeAll(async ({ request }) => {
    activity = await instantActivity(request, PICKUP_SLUG);
  });

  test.beforeEach(async ({ page }) => {
    const variantId = activity.variants[0].id;
    // Two synthetic lines of the same listing on two dates; the cart shows them by date.
    lines = [
      cartLine(activity, { date: dubaiDate(5), time: "15:00", variantId }),
      cartLine(activity, { date: dubaiDate(6), time: "15:00", variantId }),
    ];
    await plantCart(page, lines);
    await open(page, "/cart");
    await expect(page.locator("#cart-title")).toBeVisible();
  });

  const removeButton = (page: Page, line: CartItem): Locator => page.locator(`[id="cart-remove-${line.id}"]`);
  const pill = (page: Page) => page.locator("[data-undo-pill]");
  const undoButton = (page: Page) => pill(page).getByRole("button", { name: /^Undo: Removed / });

  async function removeFirstByKeyboard(page: Page): Promise<void> {
    await removeButton(page, lines[0]).focus();
    await page.keyboard.press("Enter");
    await expect(pill(page)).toBeVisible();
    expect((await readCart(page)).map((i) => i.id)).toEqual([lines[1].id]);
    // The removed line's button is gone: focus is on the next line's Remove button.
    await expect(removeButton(page, lines[1])).toBeFocused();
  }

  test("announced with the Undo action and its key; held while no pointer moves", async ({ page }) => {
    await removeFirstByKeyboard(page);
    // The toaster's always-mounted polite region (the page has other live regions too).
    const region = page.locator('[aria-live="polite"]').filter({ hasText: "To undo, press" });
    await expect(region).toHaveCount(1);
    await expect(region).toContainText(
      /Removed .+\. To undo, press (Control|Command)\+Z or use the Undo button at the end of the page\./,
    );
    await expect(undoButton(page)).toHaveAttribute("aria-keyshortcuts", "Control+Z Meta+Z");
    // Longer than the 8-second countdown: with no pointer move it is still on offer (WCAG 2.2.1).
    await page.waitForTimeout(9_000);
    await expect(pill(page)).toBeVisible();
  });

  test("Control+Z restores the line in place and focuses it", async ({ page }) => {
    await removeFirstByKeyboard(page);
    await page.keyboard.press("Control+z");
    await expect(pill(page)).toHaveCount(0);
    expect((await readCart(page)).map((i) => i.id)).toEqual(lines.map((l) => l.id));
    await expect(removeButton(page, lines[0])).toBeFocused();
  });

  test("the Undo button restores the line and focus moves to it, never <body>", async ({ page }) => {
    await removeFirstByKeyboard(page);
    await undoButton(page).focus();
    await expectVisibleFocusOn(undoButton(page));
    await page.keyboard.press("Enter");
    await expect(pill(page)).toHaveCount(0);
    expect((await readCart(page)).map((i) => i.id)).toEqual(lines.map((l) => l.id));
    await expect(removeButton(page, lines[0])).toBeFocused();
  });

  test("Escape dismisses without undoing and gives focus back, never <body>", async ({ page }) => {
    await removeFirstByKeyboard(page);
    await undoButton(page).focus();
    await page.keyboard.press("Escape");
    await expect(pill(page)).toHaveCount(0);
    expect((await readCart(page)).map((i) => i.id)).toEqual([lines[1].id]);
    // Back where focus came from (the next line's Remove button).
    await expect(removeButton(page, lines[1])).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });
});
