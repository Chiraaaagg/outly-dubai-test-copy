import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AboutPage from "@/app/about/page";
import { exportDateLabel } from "@/components/pages/content-grid";
import { LegalPageView } from "@/components/pages/legal-page";
import { Table } from "@/components/ui/table";
import { activeTocId, TableOfContents } from "@/components/ui/table-of-contents";
import { legalPages } from "@/lib/data/legal";

/**
 * Plan 11 B7-1 (frontend review 140, P27; owner picks 32, 33, 35): the legal
 * layout, the contents list, the cookie table and the About page.
 */

const root = process.cwd();
/** Source without comments, so a comment cannot satisfy or fail a check. */
const code = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("Table (pick 33)", () => {
  const html = renderToStaticMarkup(
    createElement(Table, {
      caption: "Strictly necessary",
      columns: [
        { key: "name", label: "Name" },
        { key: "purpose", label: "Purpose" },
        { key: "lifetime", label: "Lifetime" },
      ],
      rows: [
        { name: "outlyy_consent", purpose: "your cookie choice", lifetime: "6 months" },
        { name: "Local storage", purpose: "your cart", lifetime: undefined },
      ],
    }),
  );

  it("is a captioned table with column headers", () => {
    expect(html).toContain('<caption class="sr-only">Strictly necessary</caption>');
    expect(html.match(/<th[^>]*scope="col"/g)).toHaveLength(3);
    expect(html).toMatch(/role="columnheader"[^>]*>Name<\/th>/);
  });

  it("keeps table roles so stacking on phones does not drop the semantics", () => {
    expect(html).toContain('role="table"');
    expect(html.match(/role="row"/g)).toHaveLength(3);
    expect(html.match(/role="cell"/g)).toHaveLength(6);
  });

  it("prints a hidden-from-readers label in each filled cell for the stacked view, and hides empty cells there", () => {
    expect(html.match(/aria-hidden="true"[^>]*>Lifetime<\/span>/g)).toHaveLength(1);
    expect(html).toContain("hidden sm:table-cell");
  });
});

describe("TableOfContents (pick 32)", () => {
  it("activeTocId: none before the first section, the last passed one after, the last at the bottom", () => {
    const pos = [
      { id: "s-0", top: 300 },
      { id: "s-1", top: 900 },
    ];
    expect(activeTocId(pos, 128)).toBeNull();
    expect(activeTocId([{ id: "s-0", top: 100 }, { id: "s-1", top: 600 }], 128)).toBe("s-0");
    expect(activeTocId([{ id: "s-0", top: -800 }, { id: "s-1", top: 120 }], 128)).toBe("s-1");
    expect(activeTocId(pos, 128, true)).toBe("s-1");
    expect(activeTocId([], 128)).toBeNull();
  });

  const html = renderToStaticMarkup(
    createElement(TableOfContents, {
      items: [
        { id: "s-0", title: "What we collect" },
        { id: "s-1", title: "Cookies" },
      ],
    }),
  );

  it("is a named nav of real #id links, folded behind a Contents button on phones", () => {
    expect(html).toMatch(/^<nav aria-label="Contents"/);
    expect(html).toMatch(/<button type="button" aria-expanded="false" aria-controls="[^"]+"[^>]*lg:hidden/);
    expect(html).toContain('href="#s-0"');
    expect(html).toContain('href="#s-1"');
    expect(html).toContain("hidden lg:grid");
  });

  it("links are 44px tall and the title is not a kicker", () => {
    expect(html.match(/<a [^>]*min-h-11/g)).toHaveLength(2);
    expect(code("src/components/ui/table-of-contents.tsx")).not.toMatch(/uppercase|tracking-/);
  });

  it("respects reduced motion, never rotates and never loops", () => {
    const src = code("src/components/ui/table-of-contents.tsx");
    expect(src).toContain("useReducedMotion");
    expect(src).toContain("reduce ? { duration: 0 }");
    expect(src).not.toMatch(/rotate|infinite|repeat:/);
    expect(src).not.toContain("table-of-contents-utils");
  });
});

describe("legal page layout (P27)", () => {
  const html = renderToStaticMarkup(createElement(LegalPageView, { page: legalPages.cookies }));
  const src = code("src/components/pages/legal-page.tsx");

  it("prose at 68ch, Last updated at 14px ink-700, no WhatsApp band", () => {
    expect(src).toContain("max-w-[68ch]");
    expect(html).toContain('<p class="mt-2 text-sm text-ink-700">Last updated 22 September 2026</p>');
    expect(src).not.toContain("WhatsAppCard");
    expect(src).not.toContain("Rather just ask");
    expect(src).not.toContain("Policies are policies");
  });

  it("has a contents list with one link per section", () => {
    const n = legalPages.cookies.sections.length;
    expect(html).toContain('aria-label="Contents"');
    for (let i = 0; i < n; i++) expect(html).toContain(`href="#s-${i}"`);
  });

  it("shows the cookie list as a Name, Purpose, Lifetime table", () => {
    expect(html.match(/<table/g)).toHaveLength(2);
    expect(html).toMatch(/>Name<\/th>.*>Purpose<\/th>.*>Lifetime<\/th>/s);
    expect(html).toContain("<code");
    expect(html).toContain("outlyy_consent");
  });

  it("links internal references", () => {
    expect(html).toContain('href="/privacy"');
  });

  it("closes with one line", () => {
    expect(html).toContain("Questions about this policy?");
  });
});

describe("About page (pick 35)", () => {
  const html = renderToStaticMarkup(createElement(AboutPage));
  const grid = code("src/components/pages/content-grid.tsx");
  const page = code("src/app/about/page.tsx");

  it("is its own page, not a legal page", () => {
    expect(page).not.toContain("LegalPageView");
    expect(page).not.toContain("legalPages");
    expect(legalPages.about).toBeUndefined();
    expect(html).toContain("<h1");
    expect(html).toContain("About OUTLYY");
  });

  it("says how booking works in the owner's instant-first words", () => {
    expect(page).toContain("HOW_BOOKING_WORKS");
    expect(html).toContain("Book and get confirmed straight away.");
  });

  it("gives the way to reach the team and the sister-company line with its export date", () => {
    expect(html).toContain("Talk to us");
    expect(html).toContain("WhatsApp replies 10am–6pm GST, Mon–Sat");
    expect(html).toContain("Our sister company Holiday Planner has 202 Google reviews, as exported on 23 Sep 2026.");
    expect(exportDateLabel("2026-09-23")).toBe("23 Sep 2026");
  });

  it("lists facts as dt then dd", () => {
    const dt = html.indexOf("<dt");
    const dd = html.indexOf("<dd");
    expect(dt).toBeGreaterThan(-1);
    expect(dt).toBeLessThan(dd);
    expect(html).toContain("Support hours");
  });

  it("has no pricing card, invented stats, rating, photo or quote", () => {
    for (const s of [grid, page]) {
      expect(s).not.toMatch(/pricing|\/month|Retainer|Rating|Verified since|Total jobs|Total hours|cdn\.21st\.dev|avatarSrc/i);
    }
  });

  it("has no motion: no rotation, flip, ping or scroll link", () => {
    expect(grid).not.toMatch(/motion\/react|useScroll|rotate|animate-|transition|role=['"]button/);
    expect(grid).not.toContain('"use client"');
    expect(grid).not.toMatch(/dark:/);
  });
});
