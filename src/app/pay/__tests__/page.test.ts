import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PayPage, { metadata } from "../page";

/** `/pay` as it is served: the same for everyone, unlisted, unmeasured, and silent about how we work. */

const root = process.cwd();
const FILES = ["src/app/pay", "src/components/pay"].flatMap((dir) =>
  readdirSync(path.join(root, dir))
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => ({ name, src: readFileSync(path.join(root, dir, name), "utf8") })),
);

describe("/pay", () => {
  it("has a fixed title and preview, no index and no referrer", () => {
    expect(metadata.title).toEqual({ absolute: "OUTLYY payment" });
    expect(metadata.openGraph).toMatchObject({ title: "OUTLYY payment", description: "OUTLYY payment" });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });

  it("serves an empty page with no links and hides the site's own", () => {
    const html = renderToStaticMarkup(PayPage());
    expect(html).toContain("Loading your booking");
    expect(html).not.toContain("<a ");
  });

  it("imports no analytics, no admin code and no server code", () => {
    expect(FILES.length).toBeGreaterThan(5);
    for (const { name, src } of FILES) {
      const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      for (const from of imports) expect(from, name).not.toMatch(/analytics|admin|server|desk|^@\/lib\/api$/);
      expect(src, name).not.toMatch(/\btrack\(|<PageView/);
    }
  });

  it("never names the staff side", () => {
    for (const { name, src } of FILES) expect(src, name).not.toMatch(/\b(desk|staff|supplier|margin)\b/i);
  });
});
