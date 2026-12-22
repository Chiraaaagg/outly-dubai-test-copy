import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FOOTER_STATEMENT, PAYMENT_STATEMENT, SUPPORT_HOURS_SHORT } from "@/lib/claims";

/**
 * Site chrome copy (frontend review 140, package B1-1; FR-14, FR-15, owner
 * change 4). The header and footer render on every page and have no render
 * harness here (the header is a client component, the footer an async Server
 * Component), so their copy is pinned on the source. The header keeps no top
 * trust bar; the footer reads its statements from `lib/claims.ts`; the links
 * that sat in the old bar stay reachable from the footer and the mobile menu
 * (`mobile-menu.tsx` since package B6-2).
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

const HEADER = "src/components/layout/header.tsx";
const FOOTER = "src/components/layout/footer.tsx";
const MENU = "src/components/layout/mobile-menu.tsx";

/** Comments are not customer copy. */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** The three links the removed top bar carried. */
const BAR_LINKS = ["/support", "/inquiry/track", "/manage-booking"];

describe("header has no top trust bar", () => {
  const src = read(HEADER);
  const code = stripComments(src);

  it("makes no reply-time or pricing promise", () => {
    expect(code).not.toContain("Human reply");
    expect(code).not.toContain("All-in pricing");
    expect(code).not.toContain("No hidden fees");
    expect(code).not.toMatch(/30 min/);
  });

  it("renders no dark bar above the sticky header", () => {
    // The skip link uses focus:bg-ink-900 and the active nav pill sets bg-ink-900 in cn();
    // neither is a <div className="… bg-ink-900 …"> band.
    expect(code).not.toMatch(/<div\s+className="[^"]*(?<![\w:-])bg-ink-900\b/);
    expect(code).not.toContain("h-9 items-center justify-between");
  });

  it("keeps the skip link and the sticky header", () => {
    expect(code).toContain('href="#main"');
    expect(code).toContain("Skip to content");
    expect(code).toMatch(/<header className="sticky top-0 /);
    expect(code).toContain("<HeaderSearch />");
    expect(code).toContain('aria-label="Open menu"');
  });

  it.each(BAR_LINKS)("the mobile menu still links to %s", (href) => {
    expect(stripComments(read(MENU))).toContain(`href: "${href}"`);
  });

  it("names the traveller group 'Ideas by traveller' (preview P00)", () => {
    const menu = stripComments(read(MENU));
    expect(menu).toContain('title="Ideas by traveller"');
    expect(menu).not.toContain("Curated for you");
    expect(menu).not.toContain("Travelling with…");
  });
});

describe("footer reads its statements from the claims register", () => {
  const src = read(FOOTER);
  const code = stripComments(src);

  it("imports the statements and hours from lib/claims", () => {
    expect(src).toMatch(/from "@\/lib\/claims"/);
    expect(code).toContain("{FOOTER_STATEMENT}");
    expect(code).toContain("{PAYMENT_STATEMENT}");
    expect(code).toContain("{SUPPORT_HOURS_SHORT}");
  });

  it("does not repeat the claims as literals", () => {
    expect(code).not.toContain(FOOTER_STATEMENT);
    expect(code).not.toContain(PAYMENT_STATEMENT);
    expect(code).not.toContain(SUPPORT_HOURS_SHORT);
  });

  it("drops the superlative, the second payment provider and the reply promise", () => {
    expect(code).not.toMatch(/most trusted/i);
    expect(code).not.toMatch(/razorpay/i);
    expect(code).not.toMatch(/30-minute/i);
    expect(code).not.toContain("trustLine");
    expect(code).not.toContain("Nothing charged before the operator confirms");
  });

  it("has a 'Your booking' column carrying the old bar's links", () => {
    const start = code.indexOf('title: "Your booking"');
    expect(start).toBeGreaterThan(-1);
    const column = code.slice(start, code.indexOf("],", start));
    for (const href of [...BAR_LINKS, "/faq"]) {
      expect(column).toContain(`href: "${href}"`);
    }
    expect(column).toContain('"Booking status"');
    expect(column).toContain('"Track an inquiry"');
    expect(column).toContain('"Help"');
    expect(column).toContain('"Questions"');
  });
});

describe("no reply-time figure in the other chrome surfaces", () => {
  it.each([
    "src/components/commerce/whatsapp.tsx",
    "src/components/pages/legal-page.tsx",
    "src/app/account/page.tsx",
  ])("%s states hours, not a reply time", (file) => {
    const code = stripComments(read(file));
    expect(code).not.toMatch(/about 30 minutes/i);
    expect(code).not.toMatch(/~\s?30 min/i);
    expect(code).not.toMatch(/reply in \d+ ?min/i);
    expect(code).not.toContain("RESPONSE_SLA");
  });

  it("the WhatsApp card prints the hours line from lib/claims", () => {
    const code = stripComments(read("src/components/commerce/whatsapp.tsx"));
    expect(code).toContain("{WHATSAPP_HOURS_LINE}");
  });

  // The account Help tile was removed in Batch 7 (account-shell.test.ts pins its absence).
});
