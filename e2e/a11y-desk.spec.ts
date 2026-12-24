import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, NARROW_320 } from "./support/a11y";
import { expectAxeClean, preparePage } from "./support/controls";

/**
 * The staff Desk in the browser (docs/backend/31-staff-booking-workspace-plan.md
 * §2.14, §2.18), against the synthetic shop: one Desk agent and one Desk manager
 * made by scripts/shop/desk-staff.ts. No supplier and no payment provider is
 * reachable here, so the run stops before the price check; the steps after it
 * have database and render suites.
 *
 * Checked: one Desk for every client, a booking started with the keyboard alone,
 * no field for a staff code, axe, 320 and 375 px, and who may see what.
 */

type Person = "agent" | "manager";

async function signIn(context: BrowserContext, person: Person): Promise<void> {
  const file = process.env.SHOP_DESK_LOGIN_FILE;
  if (!file) throw new Error("SHOP_DESK_LOGIN_FILE is not set: run this suite through scripts/shop/a11y.sh");
  const logins = JSON.parse(readFileSync(file, "utf8")) as Record<Person, { cookie: string }>;
  const [name, ...value] = logins[person].cookie.split("=");
  const url = process.env.E2E_BASE_URL ?? "http://localhost:3000";
  await context.addCookies([{ name: name!, value: value.join("="), url, httpOnly: true, sameSite: "Lax" }]);
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

async function startBooking(page: Page, name: string, phone: string): Promise<void> {
  await page.goto("/admin/desk");
  await expect(page.getByLabel("Name")).toBeFocused();
  await page.keyboard.type(name);
  await page.getByLabel(/^Phone/).last().fill(phone);
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/admin\/desk\/[0-9a-f-]{36}$/);
  await expect(heading(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await preparePage(page);
});

test("signed out: the Desk is not shown", async ({ page }) => {
  await page.goto("/admin/desk");
  await expect(page.getByRole("button", { name: "Start booking" })).toHaveCount(0);
});

test.describe("Desk agent", () => {
  test.beforeEach(({ context }) => signIn(context, "agent"));

  test("one Desk: one menu item, one form, one list, no choice of client type", async ({ page }) => {
    await page.goto("/admin/desk");
    await expect(heading(page)).toHaveText("Desk");
    await expect(page.getByRole("link", { name: /^Desk/ })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Start booking" })).toHaveCount(1);
    await expect(page.getByRole("tab")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(/walk-?in/i);
    await expect(page.getByRole("link", { name: "Sales to review" })).toHaveCount(0);
    await expectAxeClean(page);
  });

  test("a booking starts from the keyboard, asks for no staff code, and stays in the list", async ({ page }) => {
    await startBooking(page, "Zz Test Client", "500000141");
    await expect(page.locator('input[autocomplete="one-time-code"]')).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(/authenticator/i);
    await expectAxeClean(page);
    await page.goto("/admin/desk");
    await expect(page.getByRole("link", { name: /Zz Test Client/ }).first()).toBeVisible();
  });

  test("activity search marks the first result, and Enter never takes one that cannot be booked", async ({ page }) => {
    await startBooking(page, "Zz Search Client", "500000143");
    const search = page.getByRole("combobox", { name: "Search activities" });
    await search.click();
    await page.keyboard.type("aquarium");
    const first = page.getByRole("option").first();
    // No supplier here, so nothing in this run can be booked.
    await expect(first).toBeVisible();
    await expect(first).toHaveAttribute("aria-disabled", "true");
    await expect(first).toHaveAttribute("data-highlighted", "");
    await page.keyboard.press("Enter");
    await expect(search).toHaveValue("aquarium");
    await expect(search).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("main")).toContainText("Still needed: activity");
  });

  test("the sales review is for managers", async ({ page }) => {
    await page.goto("/admin/desk/sales");
    await expect(page.getByRole("button", { name: "Mark reviewed" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Sales to review" })).toHaveCount(0);
  });

  test.describe("320 px wide", () => {
    test.use(NARROW_320);
    test("the Desk and a booking fit without sideways scrolling", async ({ page }) => {
      await startBooking(page, "Zz Narrow Client", "500000142");
      await expectNoHorizontalScroll(page);
      await page.goto("/admin/desk");
      await expect(heading(page)).toBeVisible();
      await expectNoHorizontalScroll(page);
    });
  });
});

test.describe("Desk manager", () => {
  test.beforeEach(({ context }) => signIn(context, "manager"));

  test("reaches the sales review from the Desk", async ({ page }) => {
    await page.goto("/admin/desk");
    await page.getByRole("link", { name: "Sales to review" }).click();
    await page.waitForURL(/\/admin\/desk\/sales$/);
    await expect(heading(page)).toBeVisible();
    await expectAxeClean(page);
  });
});
