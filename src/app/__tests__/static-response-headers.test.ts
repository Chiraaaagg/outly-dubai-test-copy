import { describe, expect, it } from "vitest";
// Security audit M5 (B12): baseline security headers for the static/metadata
// responses the request proxy excludes. The rule builder is pure and lives in
// next.config.mjs so the build and this test share one source of truth.
import { staticResponseHeaderRules } from "../../../next.config.mjs";
import { config as proxyConfig } from "@/proxy";

/**
 * The exact paths src/proxy.ts's matcher excludes — the ones this must cover.
 * Read from the matcher itself, so adding an exclusion there without a header
 * rule here fails this test. (The matcher has to stay a literal string: Next
 * reads `config` statically, so it cannot be built from a shared constant.)
 */
function matcherExcludedSources(): string[] {
  const matcher = proxyConfig.matcher[0]!;
  const lookahead = /^\/\(\(\?!([^)]+)\)\.\*\)$/.exec(matcher);
  if (!lookahead) throw new Error(`unexpected proxy matcher shape: ${matcher}`);
  // `_next/static` is a directory; every other exclusion is a single path.
  return lookahead[1]!.split("|").map((p) => (p === "_next/static" ? "/_next/static/:path*" : `/${p}`));
}
const EXPECTED_SOURCES = matcherExcludedSources();

function headerMap(rule: { headers: { key: string; value: string }[] }): Record<string, string> {
  return Object.fromEntries(rule.headers.map((h) => [h.key, h.value]));
}

describe("staticResponseHeaderRules (M5)", () => {
  it("reads the proxy matcher's exclusions (sanity check on the parser)", () => {
    expect(proxyConfig.matcher).toHaveLength(1);
    expect(EXPECTED_SOURCES).toEqual(expect.arrayContaining(["/_next/static/:path*", "/_next/image", "/robots.txt", "/sitemap.xml"]));
  });

  it("covers exactly the paths the proxy matcher excludes", () => {
    const rules = staticResponseHeaderRules({ siteUrl: "https://outlyy.com", isProd: true });
    expect(rules.map((r) => r.source).sort()).toEqual([...EXPECTED_SOURCES].sort());
  });

  it("applies the baseline security headers to every static path", () => {
    const rules = staticResponseHeaderRules({ siteUrl: "https://outlyy.com", isProd: true });
    for (const rule of rules) {
      const h = headerMap(rule);
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
      expect(h["X-Frame-Options"]).toBe("DENY");
      expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["Permissions-Policy"]).toContain("geolocation=()");
    }
  });

  it("sends HSTS with includeSubDomains in production, and omits it otherwise", () => {
    const prod = headerMap(staticResponseHeaderRules({ siteUrl: "https://outlyy.com", isProd: true })[0]!);
    expect(prod["Strict-Transport-Security"]).toBe("max-age=63072000; includeSubDomains; preload");
    const dev = headerMap(staticResponseHeaderRules({ siteUrl: "http://localhost:3000", isProd: false })[0]!);
    expect(dev["Strict-Transport-Security"]).toBeUndefined();
  });

  it("scopes Access-Control-Allow-Origin to the site origin, never a blanket *", () => {
    const rules = staticResponseHeaderRules({ siteUrl: "https://outlyy.com/", isProd: true });
    for (const rule of rules) {
      const h = headerMap(rule);
      expect(h["Access-Control-Allow-Origin"]).toBe("https://outlyy.com");
      expect(h["Access-Control-Allow-Origin"]).not.toBe("*");
    }
  });

  it("never emits a Content-Security-Policy on static responses (M2 owns CSP)", () => {
    const rules = staticResponseHeaderRules({ siteUrl: "https://outlyy.com", isProd: true });
    for (const rule of rules) {
      const h = headerMap(rule);
      expect(h["Content-Security-Policy"]).toBeUndefined();
      expect(h["Content-Security-Policy-Report-Only"]).toBeUndefined();
    }
  });

  it("omits the ACAO override when the site URL is missing or unparseable", () => {
    for (const siteUrl of [undefined, "", "not a url"]) {
      const h = headerMap(staticResponseHeaderRules({ siteUrl, isProd: true })[0]!);
      expect(h["Access-Control-Allow-Origin"]).toBeUndefined();
      // The rest of the baseline is still present.
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
    }
  });
});
