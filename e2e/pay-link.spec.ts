import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, recordRequests, standardChecks } from "./support/a11y";
import { PAY_API, PAY_LINK_REFUSAL_TEXT, type PayLinkState, type PayLinkStart, type PayLinkView } from "../src/lib/pay-link";

/**
 * `/pay`: the page a client opens from a payment link in our chat
 * (docs/backend/31-staff-booking-workspace-plan.md §2.26).
 *
 * The four routes are answered in the browser with contract-typed bodies, so no
 * link, order or payment page is needed; the routes themselves have database
 * suites. Checked here is what only a browser shows: the token leaves the
 * address bar and never appears in a request address, the page starts nothing
 * by itself, one press sends one request, coming back from the payment page in
 * the same tab works, and the site's menu, footer and cookie notice stay away.
 *
 * Synthetic data only.
 */

const TOKEN = "e2e-pay-token-0123456789-abcdefghijklmnopqA";
const LINK = `/pay#${TOKEN}`;

const summary = {
  activity: "Evening desert safari",
  option: "Shared 4x4",
  when: "Fri 25 Dec, 15:00",
  guests: "2 adults",
  lines: [{ label: "2 adults", amountMinor: 62_500 }],
  totalMinor: 62_500,
  currency: "AED" as const,
  cancellation: "Free cancellation until Thu 24 Dec, 15:00",
  strict: false,
  payBefore: "2026-12-24T10:42:00.000Z",
  lastDay: null,
  seller: "HPD Tourism LLC",
};

const NO_SUMMARY: PayLinkState[] = ["ended", "replaced", "changed", "unavailable"];
const view = (state: PayLinkState): PayLinkView => ({
  state,
  summary: NO_SUMMARY.includes(state) ? null : summary,
  reference: ["open", ...NO_SUMMARY].includes(state) ? null : "OUT-10000017",
  email: null,
});

interface Fake {
  state: PayLinkState;
  views: number;
  starts: string[];
}

async function routePay(page: Page, state: PayLinkState, start?: (fake: Fake) => PayLinkStart): Promise<Fake> {
  const fake: Fake = { state, views: 0, starts: [] };
  const answer = (body: unknown) => ({ status: 200, contentType: "application/json", headers: { "cache-control": "private, no-store" }, body: JSON.stringify(body) });
  await page.route(`**${PAY_API.view}`, async (route) => {
    fake.views += 1;
    await route.fulfill(answer(view(fake.state)));
  });
  await page.route(`**${PAY_API.start}`, async (route) => {
    fake.starts.push(route.request().postData() ?? "");
    await new Promise((r) => setTimeout(r, 300));
    await route.fulfill(answer(start?.(fake) ?? { ok: false, reason: "try_again", view: view(fake.state) }));
  });
  return fake;
}

const payButton = (page: Page) => page.getByRole("button", { name: "Continue to payment" });

standardChecks({
  name: "payment link, open",
  path: LINK,
  before: async (page) => void (await routePay(page, "open")),
  ready: (page) => expect(payButton(page)).toBeVisible(),
  primary: payButton,
});

test.describe("payment link", () => {
  test("the token leaves the address bar and is never part of a request address", async ({ page }) => {
    const requests = recordRequests(page);
    const fake = await routePay(page, "open");
    await page.goto(LINK);
    await expect(payButton(page)).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    expect(page.url()).not.toContain(TOKEN);
    await page.waitForLoadState("networkidle");
    expect(requests.urls.filter((u) => u.href.includes(TOKEN))).toEqual([]);
    expect(fake.views).toBeGreaterThan(0);
    expect(fake.starts, "opening the page starts no payment").toEqual([]);
  });

  test("shows what is bought, the total and the seller, and no way out of the page", async ({ page }) => {
    await routePay(page, "open");
    await page.goto(LINK);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(summary.activity);
    await expect(page.locator("main")).toContainText("625");
    await expect(page.locator("main")).toContainText(summary.seller);
    await expect(page.locator("footer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open menu" })).toHaveCount(0);
    await expect(page.getByText("Cookies, honestly")).toHaveCount(0);
    await expect(page).toHaveTitle("OUTLYY payment");
  });

  test("a double press sends one request, and a refusal is said out loud with the button still there", async ({ page }) => {
    const fake = await routePay(page, "open");
    await page.goto(LINK);
    await payButton(page).dblclick();
    await expect(page.getByRole("alert").filter({ hasText: PAY_LINK_REFUSAL_TEXT.try_again })).toBeVisible();
    expect(fake.starts).toHaveLength(1);
    expect(JSON.parse(fake.starts[0]!)).toEqual({ token: TOKEN });
    await expect(payButton(page)).toBeEnabled();
  });

  test("goes to the payment page, and back in the same tab shows the result without a pay button", async ({ page }) => {
    const checkout = "https://checkout.stripe.com/c/pay/cs_test_e2e";
    await page.route("https://checkout.stripe.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Synthetic payment page</title>" }));
    const fake = await routePay(page, "open", (f) => {
      f.state = "paying";
      return { ok: true, redirectUrl: checkout };
    });
    await page.goto(LINK);
    await payButton(page).click();
    await page.waitForURL(checkout);

    await page.goto("/pay?result=success");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Checking your payment");
    await expect(payButton(page)).toHaveCount(0);
    fake.state = "booked";
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're booked", { timeout: 15_000 });
  });

  test("back from the payment page in another tab, without the link", async ({ page }) => {
    const fake = await routePay(page, "open");
    await page.goto("/pay?result=success");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("You can close this page");
    expect(fake.views, "no token, no request").toBe(0);
  });

  for (const state of ["paid", "booked", "ticket_ready", "not_booked_released", "not_booked_refunded", ...NO_SUMMARY] as const) {
    test(`${state}: a heading of its own, no pay button, fits a phone`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await routePay(page, state);
      await page.goto(LINK);
      await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("");
      await expect(page.getByText("Loading your booking")).toHaveCount(0);
      await expect(payButton(page)).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });
  }
});
