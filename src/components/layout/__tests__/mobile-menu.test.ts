import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Mobile menu (frontend review 140, package B6-2, owner pick 25; FR-26, FR-51,
 * FR-53; preview P00 "Mobile menu open"). The menu renders inside the shared
 * Sheet's portal, which a node render does not mount, so its markup is pinned on
 * the source. The Sheet's own behaviour (dialog role, focus trap, Escape, 44px
 * close, `inert` page behind) is pinned in `ui/__tests__/sheet.test.ts`.
 */
const root = process.cwd();
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const menu = stripComments(readFileSync(join(root, "src/components/layout/mobile-menu.tsx"), "utf8"));
const header = stripComments(readFileSync(join(root, "src/components/layout/header.tsx"), "utf8"));

describe("mobile menu is the shared Sheet as a right drawer", () => {
  it("opens a Sheet titled 'Menu' with the drawer variant", () => {
    expect(menu).toMatch(/from "@\/components\/ui\/sheet"/);
    expect(menu).toMatch(/<Sheet[\s\S]*?title="Menu"[\s\S]*?variant="drawer"/);
  });

  it("is full height and about 88% wide on phones", () => {
    expect(menu).toContain('const PANEL_CLASS = "w-[88%] max-w-sm"');
    expect(menu).toContain("className={PANEL_CLASS}");
  });

  it("has no hand-built overlay, close button or backdrop of its own", () => {
    // Close, Escape, focus trap and the backdrop come from the Sheet.
    expect(menu).not.toContain("fixed inset-0");
    expect(menu).not.toContain("Close menu");
    expect(menu).not.toMatch(/from "lucide-react"/);
  });

  it("keeps the currency switch and WhatsApp in the footer", () => {
    expect(menu).toMatch(/footer=\{[\s\S]*?<CurrencyToggle \/>[\s\S]*?placement: "mobile_menu"/);
  });
});

describe("mobile menu rows", () => {
  it("has the three groups of preview P00, in order", () => {
    const groups = [...menu.matchAll(/<MenuGroup title="([^"]+)"/g)].map((m) => m[1]);
    expect(groups).toEqual(["Browse", "Ideas by traveller", "Account and help"]);
    expect(menu).not.toContain("Your inquiries");
    expect(menu).not.toContain("Categories");
  });

  it("labels each list by its group heading", () => {
    expect(menu).toContain("<h3 id={headingId}");
    expect(menu).toContain("<ul aria-labelledby={headingId}");
  });

  it("rows are plain text links at least 44px tall with visible focus", () => {
    const row = menu.match(/const ROW_CLASS =\s*"([^"]+)"/)?.[1] ?? "";
    expect(row).toMatch(/\bmin-h-11\b/);
    expect(row).toContain("focus-visible:outline");
    expect(row).not.toMatch(/\btext-(2xs|xs)\b/);
  });

  it("carries no emoji", () => {
    expect(menu).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it.each([
    "/activities",
    "/last-minute-dubai-activities",
    "/abu-dhabi-day-tours-from-dubai",
    "/collections/dubai-with-kids",
    "/collections/dubai-honeymoon",
    "/collections/senior-friendly",
    "/collections/jain-veg-friendly",
    "/account",
    "/login",
    "/account/inquiries",
    "/login?next=%2Faccount%2Finquiries",
    "/inquiry/track",
    "/manage-booking",
    "/saved",
    "/support",
  ])("links to %s", (href) => {
    expect(menu).toContain(`"${href}"`);
  });

  it("keeps 'Saved activities' on /saved and lists every catalogue category", () => {
    expect(menu).toContain('{ label: "Saved activities", href: "/saved" }');
    expect(menu).toContain("href: `/categories/${c.slug}`");
  });

  it("marks the current page", () => {
    expect(menu).toContain('aria-current={pathname === item.href ? "page" : undefined}');
  });
});

describe("header opens and closes the menu", () => {
  it("renders the menu from its own file, not an inline overlay", () => {
    expect(header).toMatch(/import \{ MobileMenu \} from "\.\/mobile-menu"/);
    expect(header).not.toMatch(/function MobileMenu\(/);
    expect(header).toMatch(/<MobileMenu\s+open=\{menuOpen\}/);
  });

  it("the menu button is a 44px named trigger for a dialog", () => {
    expect(header).toContain('aria-label="Open menu"');
    expect(header).toContain('aria-haspopup="dialog"');
    expect(header).toContain("aria-expanded={menuOpen}");
    expect(header).toContain("ref={menuButtonRef}");
    expect(header).toMatch(/aria-label="Open menu"[\s\S]*?h-11 w-11/);
  });

  it("returns focus to the menu button when the visitor dismisses the menu", () => {
    expect(header).toContain("onClose={closeMenu}");
    expect(header).toContain("menuButtonRef.current?.focus()");
    expect(header).toContain("SHEET_EXIT_MS");
  });

  it("closes without moving focus when a link is followed or the route changes", () => {
    expect(header).toContain("onNavigate={leaveMenu}");
    expect(header).toContain("useEffect(() => leaveMenu(), [pathname, leaveMenu])");
  });

  it("keeps the skip link, the sticky header and the header search", () => {
    expect(header).toContain('href="#main"');
    expect(header).toMatch(/<header className="sticky top-0 /);
    expect(header.match(/<HeaderSearch \/>/g)?.length).toBe(2);
  });
});
