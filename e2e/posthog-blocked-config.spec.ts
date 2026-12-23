import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { CONSENT_COOKIE, CONSENT_VERSION } from "../src/lib/consent";
import { POSTHOG_API_HOST, POSTHOG_ASSETS_HOST } from "../src/lib/analytics-vendors";

/**
 * PostHog with its remote configuration blocked (analytics plan, O4; owner
 * decision of 8 Dec 2026). Ad blockers and strict networks commonly block
 * PostHog's assets host and its config endpoints; the storefront must not
 * depend on them.
 *
 * The app is built with a dummy, public PostHog project key (CI build env
 * only: `NEXT_PUBLIC_POSTHOG_KEY` in the e2e job, see .github/workflows/ci.yml),
 * so the loader, the CSP origins and `posthog-js` are all live. In the
 * browser (which also resolves every PostHog host to loopback, see below):
 *  - every request to a PostHog host is intercepted, so nothing ever reaches
 *    the real PostHog: the assets host (remote config `/array/<key>/config`,
 *    scripts) and the `/flags` and `/decide` config endpoints are aborted;
 *    event captures to the EU ingestion host are answered locally with 200
 *    and recorded; anything else on a PostHog host is aborted and recorded;
 *  - every other off-site request is aborted;
 *  - `navigator.webdriver` reads false and `navigator.userAgentData` is
 *    hidden, in this test only. posthog-js drops every event from a browser
 *    it takes for a bot, and an automated Chromium always reports
 *    `webdriver: true`; without this the test could not tell "capture still
 *    attempted" from "dropped as a bot". The app's own setting (bot filter
 *    on) is unchanged.
 *
 * With the app's settings (`advanced_disable_flags`,
 * `disable_external_dependency_loading`) posthog-js 1.456 makes no remote
 * config or flags request at all; the routes still abort them, so the test
 * also fails safe if a later version starts depending on them.
 *
 * Proves: the page renders; before consent PostHog makes no request at all;
 * "Accept all" stores consent v2 and closes the banner; PostHog still
 * attempts its captures, to the EU host only, with config unreachable; no
 * uncaught error is thrown; a reload keeps the choice and the page works.
 */

const API = new URL(POSTHOG_API_HOST);
const ASSETS = new URL(POSTHOG_ASSETS_HOST);
/** Any PostHog cloud host, any region. */
const POSTHOG_HOST = /(^|\.)posthog\.com$/i;
/** PostHog's capture endpoints (events, batches). */
const CAPTURE_PATH = /^\/(e|i\/v0\/e|batch|capture|track)(\/|$)/;
/** PostHog's config endpoints on the API host. */
const CONFIG_PATH = /^\/(flags|decide)(\/|$)/;

/**
 * Belt and braces under the routes: this file's browser resolves every
 * PostHog host to loopback (Chromium's `--host-resolver-rules`), where
 * nothing listens on 443. A request the routes might miss (an unload beacon
 * sent as the page closes) fails locally and can never reach the real
 * PostHog. Routes are applied before name resolution, so their recording and
 * local answers are unchanged. File level: it needs its own browser.
 */
test.use({ launchOptions: { args: ["--host-resolver-rules=MAP *.posthog.com 127.0.0.1, MAP posthog.com 127.0.0.1"] } });

interface PosthogTraffic {
  captures: URL[];
  blockedConfig: URL[];
  otherPosthog: URL[];
  offSite: string[];
}

async function interceptOffSite(page: Page): Promise<PosthogTraffic> {
  const origin = new URL(test.info().project.use.baseURL ?? "http://localhost:3000").origin;
  const seen: PosthogTraffic = { captures: [], blockedConfig: [], otherPosthog: [], offSite: [] };
  await page.route(
    (url) => url.protocol.startsWith("http") && url.origin !== origin,
    (route: Route, request: Request) => {
      const url = new URL(request.url());
      if (POSTHOG_HOST.test(url.hostname)) {
        if (url.hostname === ASSETS.hostname || (url.hostname === API.hostname && CONFIG_PATH.test(url.pathname))) {
          seen.blockedConfig.push(url);
          return route.abort("blockedbyclient");
        }
        if (url.hostname === API.hostname && CAPTURE_PATH.test(url.pathname)) {
          seen.captures.push(url);
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: 1 }) });
        }
        seen.otherPosthog.push(url);
        return route.abort("blockedbyclient");
      }
      seen.offSite.push(url.origin);
      return route.abort("blockedbyclient");
    },
  );
  return seen;
}

test.describe("PostHog with its remote config blocked", () => {
  test("the storefront renders, consent works, no uncaught error, and captures are still attempted to the EU host only", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(`${e.name}: ${e.message}`));
    // For the failure message only: console lines and every off-site request the page made (beacons included).
    const consoleLines: string[] = [];
    page.on("console", (m) => consoleLines.push(`${m.type()}: ${m.text().slice(0, 200)}`));
    const offSiteRequests: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.protocol.startsWith("http") && !r.url().startsWith(new URL(test.info().project.use.baseURL ?? "http://localhost:3000").origin)) offSiteRequests.push(`${r.method()} ${r.resourceType()} ${u.hostname}${u.pathname.replace(/\/array\/[^/]+\//, "/array/<key>/")}`);
    });
    const traffic = await interceptOffSite(page);
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "webdriver", { configurable: true, get: () => false });
      Object.defineProperty(Navigator.prototype, "userAgentData", { configurable: true, get: () => undefined });
    });

    const res = await page.goto("/");
    expect(res?.status(), "home answers").toBeLessThan(400);
    const csp = res?.headers()["content-security-policy"] ?? "";
    if (!csp.includes(POSTHOG_API_HOST)) {
      // The CI e2e job always builds with the dummy key; a local run without it has nothing to test.
      test.skip(!process.env.CI, "built without NEXT_PUBLIC_POSTHOG_KEY: PostHog is off in this build");
      throw new Error("CI build has no PostHog origins in its CSP: NEXT_PUBLIC_POSTHOG_KEY did not reach the build");
    }
    expect(csp).toContain(POSTHOG_ASSETS_HOST);
    await expect(page.locator("main h1").first()).toBeVisible();

    // No consent yet: the banner is shown and PostHog stays silent.
    const accept = page.getByRole("button", { name: "Accept all" });
    await expect(accept).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect([...traffic.captures, ...traffic.blockedConfig, ...traffic.otherPosthog], "PostHog requests before consent").toEqual([]);

    await accept.click();
    await expect(accept).toBeHidden();
    const cookie = (await page.context().cookies()).find((c) => c.name === CONSENT_COOKIE);
    expect(cookie, "consent cookie").toBeDefined();
    expect(JSON.parse(decodeURIComponent(cookie!.value))).toMatchObject({ v: CONSENT_VERSION, measurement: true, marketing: true });

    // PostHog loads after consent and still attempts its captures although its config is unreachable.
    const deadline = Date.now() + 30_000;
    while (traffic.captures.length === 0 && Date.now() < deadline) await page.waitForTimeout(250);
    if (traffic.captures.length === 0) {
      const storage = await page.evaluate(() => Object.keys(localStorage).map((k) => k.replace(/phc_[A-Za-z0-9]+/, "<key>")));
      throw new Error(
        `no PostHog capture request within 30 s of consent. ${JSON.stringify({
          blockedConfig: traffic.blockedConfig.map((u) => `${u.hostname}${u.pathname.replace(/\/array\/[^/]+\//, "/array/<key>/")}`),
          otherPosthog: traffic.otherPosthog.map((u) => `${u.hostname}${u.pathname}`),
          offSite: traffic.offSite,
          offSiteRequests,
          localStorageKeys: storage,
          console: consoleLines.slice(-30),
        })}`,
      );
    }
    for (const u of traffic.captures) expect(u.origin).toBe(API.origin);
    expect(traffic.otherPosthog.map((u) => u.href), "PostHog requests other than captures and config").toEqual([]);
    test.info().annotations.push({ type: "posthog", description: `${traffic.captures.length} capture(s) answered locally; ${traffic.blockedConfig.length} config request(s) blocked: ${[...new Set(traffic.blockedConfig.map((u) => `${u.hostname}${u.pathname.replace(/\/array\/[^/]+\//, "/array/<key>/")}`))].join(", ") || "none made"}` });

    // The page keeps working: still rendered, and a reload keeps the choice and renders again.
    await expect(page.locator("main h1").first()).toBeVisible();
    const again = await page.reload();
    expect(again?.status()).toBeLessThan(400);
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Accept all" })).toHaveCount(0);
    await page.waitForLoadState("networkidle");

    expect(pageErrors, "uncaught errors in the page").toEqual([]);
    expect(traffic.otherPosthog).toEqual([]);
  });
});
