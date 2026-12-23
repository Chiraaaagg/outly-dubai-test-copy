import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareWithBaseline, findStaffMarkers, isPublicRoute, measureBuild } from "../../../scripts/check-public-bundle.mjs";

/** The public bundle guard (doc 31 §2.17) on a small build folder in the manifest shape of Next 16.4 (Turbopack). */

let dir: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const page = (key: string, chunks: string[], lazy: string[] = []) => {
  const manifest = { clientModules: {}, entryJSFiles: { [`[project]/src/app${key}`]: chunks } };
  write(`server/app${key}_client-reference-manifest.js`, `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST[${JSON.stringify(key)}] = ${JSON.stringify(manifest)};`);
  write(`server/app${key}/react-loadable-manifest.json`, JSON.stringify(lazy.length ? { "1": { id: 1, files: lazy } } : {}));
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "bundle-guard-"));
  write("app-path-routes-manifest.json", JSON.stringify({ "/page": "/", "/cart/page": "/cart", "/admin/desk/page": "/admin/desk", "/api/pay/view/route": "/api/pay/view" }));
  write("build-manifest.json", JSON.stringify({ rootMainFiles: ["static/chunks/main.js"] }));
  write("static/chunks/main.js", "main()");
  write("static/chunks/cart.js", "cart()");
  write("static/chunks/lazy.js", "lazy()");
  write("static/chunks/desk.js", `go("/admin/desk")`);
  page("/page", []);
  page("/cart/page", ["static/chunks/cart.js"], ["static/chunks/lazy.js"]);
  page("/admin/desk/page", ["static/chunks/desk.js"]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("public bundle guard", () => {
  it("measures public pages only, and also lists the parts loaded later", () => {
    const m = measureBuild(dir);
    expect(Object.keys(m)).toEqual(["/", "/cart"]);
    expect(m["/cart"].gzipBytes).toBeGreaterThan(m["/"].gzipBytes);
    expect(m["/cart"].chunks).toContain("static/chunks/lazy.js");
    expect(isPublicRoute("/administration")).toBe(true);
  });

  it("finds staff code in a public chunk, a lazy one included, and ignores the console's own", () => {
    expect(findStaffMarkers(dir, measureBuild(dir))).toEqual([]);
    write("static/chunks/lazy.js", `can("desk.commit")`);
    expect(findStaffMarkers(dir, measureBuild(dir))).toEqual([{ chunk: "static/chunks/lazy.js", marker: "desk.commit", routes: ["/cart"] }]);
  });

  it("fails on more than 2 KB or more than 2%, reports a removed route, and does not judge a new one", () => {
    const at = (gzipBytes: number) => ({ gzipBytes, chunks: [] });
    const baseline = { routes: { "/": 100_000, "/big": 200_000, "/gone": 1 } };
    expect(compareWithBaseline(baseline, { "/": at(102_000), "/big": at(202_048), "/gone": at(1), "/pay": at(9) })).toEqual({ grown: [], missing: [], added: ["/pay"] });
    const bad = compareWithBaseline(baseline, { "/": at(102_001), "/big": at(202_049) });
    expect(bad.grown.map((g) => g.route)).toEqual(["/", "/big"]);
    expect(bad.missing).toEqual(["/gone"]);
  });

  it("an unknown manifest shape or a missing chunk fails instead of proving nothing", () => {
    write("server/app/cart/page_client-reference-manifest.js", "something else");
    expect(() => measureBuild(dir)).toThrow(/expected shape/);
    page("/cart/page", ["static/chunks/none.js"]);
    expect(() => measureBuild(dir)).toThrow(/not in the build/);
    write("build-manifest.json", JSON.stringify({ rootMainFiles: [] }));
    expect(() => measureBuild(dir)).toThrow(/rootMainFiles/);
  });
});
