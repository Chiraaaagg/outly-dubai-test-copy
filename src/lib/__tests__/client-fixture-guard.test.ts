import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The browser API client (src/lib/api/) and search (src/lib/search.ts) ship
 * in every storefront page through the header. Neither may reach the fixture
 * catalogue or any other module under src/lib/data/, directly or through
 * another module, or the fixtures ride along into the client bundle
 * (quality batch E). Type-only imports are erased at build time and are
 * not followed.
 */

const root = resolve(import.meta.dirname, "../../..");
const src = join(root, "src");
const dataDir = join(src, "lib", "data");

/** Value imports and re-exports (not `import type` / `export type`), side-effect imports, and dynamic imports. */
const IMPORT = /^\s*(?:import|export)\s+(?!type\s)[^;]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;

function resolveSpec(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(src, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

function entryFiles(): string[] {
  const api = join(src, "lib", "api");
  return [join(src, "lib", "search.ts"), ...readdirSync(api).filter((f) => /\.tsx?$/.test(f)).map((f) => join(api, f))];
}

/** Every repo module reachable from the entries, with the module that first imported it. */
function reachable(entries: string[]): Map<string, string | null> {
  const seen = new Map<string, string | null>();
  const queue: [string, string | null][] = entries.map((f) => [f, null]);
  while (queue.length) {
    const [file, by] = queue.shift()!;
    if (seen.has(file)) continue;
    seen.set(file, by);
    for (const m of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const target = resolveSpec(file, m[1] ?? m[2] ?? m[3]);
      if (target) queue.push([target, file]);
    }
  }
  return seen;
}

describe("client code stays off the fixture data (quality batch E)", () => {
  it("nothing reachable from src/lib/api/ or src/lib/search.ts imports src/lib/data/", () => {
    const graph = reachable(entryFiles());
    expect(graph.size).toBeGreaterThan(5);
    const offenders = [...graph]
      .filter(([file]) => file.startsWith(`${dataDir}/`))
      .map(([file, by]) => `${relative(root, file)} (imported by ${by ? relative(root, by) : "?"})`);
    expect(offenders).toEqual([]);
  });

  it("the import scan follows value imports, re-exports and dynamic imports, and skips type-only imports", () => {
    const text = [
      'import { a } from "@/lib/data/activities";',
      'import type { B } from "../data/b";',
      'export { c } from "./c";',
      "import {\n  d,\n  type E,\n} from \"./d\";",
      'const f = await import("./f");',
      'import "./g";',
    ].join("\n");
    const specs = [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]);
    expect(specs).toEqual(["@/lib/data/activities", "./c", "./d", "./f", "./g"]);
  });
});
