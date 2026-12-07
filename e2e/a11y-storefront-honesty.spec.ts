import { expect, test, type Page } from "@playwright/test";
import { LISTED_START_SLUG } from "./support/a11y-shop";
import { preparePage } from "./support/controls";

/**
 * Storefront honesty in the browser (frontend review 140; build plan 07
 * section 4 "Browser specs", plan 10 step 14). Runs in the `a11y` project
 * against the synthetic shop (scripts/shop/a11y.sh).
 *
 * Checked on rendered pages: no dark trust bar above the site header; home,
 * search and one product page show none of a short list of template phrases;
 * the contact form hands the message to WhatsApp and never claims "Message
 * received"; the old review page is a 404; a listing card has one link, one
 * button and no "Compare".
 *
 * Template-owned text only: listing text in the synthetic shop comes from seed
 * data (that is data, B-2, not template). The form is filled with synthetic
 * values, and WhatsApp is never opened: `window.open` is replaced before the
 * page loads and only records the address it was given.
 */

/** Phrases no template may show (lib/claims.ts BANNED_PHRASES has the full list with reasons). */
const TEMPLATE_PHRASES: readonly RegExp[] = [
  /human reply/i,
  /most trusted/i,
  /\bbestseller\b/i,
  /verified supplier/i,
  /nothing added at checkout/i,
  /message received/i,
];

const PAGES = [
  { name: "home", path: "/" },
  { name: "search", path: "/search" },
  { name: "product page", path: `/activities/${LISTED_START_SLUG}` },
] as const;

test.beforeEach(async ({ page }) => {
  await preparePage(page);
});

async function open(page: Page, path: string): Promise<void> {
  const res = await page.goto(path);
  expect(res?.status(), `${path} answers`).toBeLessThan(400);
  await expect(page.locator("main h1").first()).toBeAttached();
}

async function visibleText(page: Page): Promise<string> {
  return page.locator("body").innerText();
}

test.describe("storefront honesty", () => {
  test("the site header is the first thing on the page: no dark trust bar above it", async ({ page }) => {
    await open(page, "/");
    const header = page.locator("body header").first();
    await expect(header).toBeVisible();
    const top = await header.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    expect(top, "nothing is drawn above the sticky header").toBeLessThan(1);
    // The bar's three links are still reachable elsewhere (footer).
    for (const href of ["/support", "/inquiry/track", "/manage-booking"]) {
      await expect(page.locator(`footer a[href="${href}"]`).first(), `footer link ${href}`).toBeAttached();
    }
  });

  for (const p of PAGES) {
    test(`${p.name}: none of the template phrases`, async ({ page }) => {
      await open(page, p.path);
      const text = await visibleText(page);
      for (const phrase of TEMPLATE_PHRASES) expect(text, `${p.path} shows ${phrase}`).not.toMatch(phrase);
    });
  }

  test("/contact hands the message to WhatsApp and never says Message received", async ({ page }) => {
    await page.addInitScript(() => {
      const opened: string[] = [];
      (window as unknown as { __opened: string[] }).__opened = opened;
      window.open = ((url?: string | URL) => {
        opened.push(String(url ?? ""));
        return null;
      }) as typeof window.open;
    });
    await open(page, "/contact");
    await page.locator("#name").fill("Synthetic Visitor");
    await page.locator("#email").fill("visitor@example.test");
    await page.locator("#message").fill("A synthetic question for the browser check.");
    const send = page.getByRole("button", { name: "Open WhatsApp with this message" });
    await expect(send).toBeVisible();
    await send.click();

    await expect(page.getByRole("status").filter({ hasText: "Your message is ready in WhatsApp. Press send there." })).toBeVisible();
    const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
    expect(opened, "one WhatsApp hand-off").toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\/wa\.me\//);
    expect(await visibleText(page)).not.toMatch(/message received/i);
    // The WhatsApp action stays on offer beside the form.
    await expect(page.getByRole("heading", { name: "Contact us on WhatsApp" })).toBeVisible();
  });

  test("/reviews/anything is a 404", async ({ page }) => {
    const res = await page.goto("/reviews/anything");
    expect(res?.status()).toBe(404);
  });

  test("a listing card has one link and one button, and no Compare", async ({ page }) => {
    await open(page, "/search");
    const card = page.locator("main article").first();
    await expect(card).toBeVisible();
    await expect(card.locator("a")).toHaveCount(1);
    await expect(card.locator("button")).toHaveCount(1);
    await expect(card.getByRole("button", { name: /^(Save|Remove) .+/ })).toBeVisible();
    expect(await card.innerText()).not.toMatch(/compare/i);
    await expect(card.getByRole("link", { name: /compare/i })).toHaveCount(0);
  });
});
