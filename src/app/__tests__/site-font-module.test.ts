import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// The site face (Clash Grotesk) may not be published in a public repository,
// so its file lives in the private-only top-level fonts/ folder and the public
// test copy builds with a stand-in. The chooser is pure and lives in
// next.config.mjs so the build and this test share one source of truth.
import { siteFontModule } from "../../../next.config.mjs";

describe("siteFontModule", () => {
  it("uses the licensed face whenever its file is present", () => {
    expect(siteFontModule({ fontPresent: true, onVercel: true })).toBe("./src/app/site-font/licensed.ts");
    expect(siteFontModule({ fontPresent: true, onVercel: false })).toBe("./src/app/site-font/licensed.ts");
  });

  it("uses the stand-in only outside Vercel (the public test copy)", () => {
    expect(siteFontModule({ fontPresent: false, onVercel: false })).toBe("./src/app/site-font/stand-in.ts");
  });

  it("stops a Vercel build that lacks the licensed file", () => {
    expect(() => siteFontModule({ fontPresent: false, onVercel: true })).toThrow(/ClashGrotesk-Variable\.woff2 is missing/);
  });

  it("points at modules that exist and export the same name", () => {
    for (const mode of [true, false]) {
      const rel = siteFontModule({ fontPresent: mode, onVercel: false });
      const file = join(process.cwd(), rel);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf8")).toMatch(/export const siteFont = /);
    }
  });

  it("keeps the licensed file out of src/, which the public test copy exports", () => {
    const licensed = readFileSync(join(process.cwd(), "src/app/site-font/licensed.ts"), "utf8");
    expect(licensed).toContain('src: "../../../fonts/ClashGrotesk-Variable.woff2"');
    const fontFiles = (readdirSync(join(process.cwd(), "src"), { recursive: true }) as string[]).filter(
      (p) => /\.(woff2?|ttf|otf)$/i.test(p) || /clash[-_ ]?grotesk/i.test(p),
    );
    expect(fontFiles).toEqual([]);
  });

  it("type-checks @site-font against the licensed module", () => {
    const tsconfig = readFileSync(join(process.cwd(), "tsconfig.json"), "utf8");
    expect(tsconfig).toMatch(/"@site-font":\s*\[\s*"\.\/src\/app\/site-font\/licensed\.ts"\s*\]/);
  });
});
