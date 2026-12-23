import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Kicker gate (frontend review 140, FR-22; plan 07 B2-6, plan 10 wave 2B).
 *
 * A section kicker states a fact (a count, "Sister company") or is not there.
 * Task pages carry none. Everywhere else the `kicker=` uses are a counted
 * allow-list, so a new decorative kicker fails here until it is argued for.
 * `/design-system` is the component showcase and is not gated.
 */
const root = process.cwd();
/** Source without block and line comments, so a comment that names a kicker cannot fail or mask a test. */
const read = (path: string) =>
  readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function walk(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return name === "__tests__" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const kickerCount = (src: string) => (src.match(/\bkicker=/g) ?? []).length;

/** Pages where a kicker never belongs (product, task and system pages). */
const NO_KICKER = [
  "src/app/activities/[slug]/page.tsx",
  "src/app/cart/page.tsx",
  "src/app/cart/cart-client.tsx",
  "src/components/commerce/cart-row.tsx",
  "src/app/checkout/page.tsx",
  "src/app/account/page.tsx",
  "src/app/support/page.tsx",
  "src/app/faq/page.tsx",
  "src/app/not-found.tsx",
];

/** Every remaining `kicker=`, by file, with the fact it carries. */
const ALLOW: Record<string, { count: number; fact: RegExp }> = {
  // "{n} hand-picked" / "{n} experiences": the number of cards rendered below.
  "src/app/collections/[slug]/page.tsx": { count: 1, fact: /kicker=\{[\s\S]*?items\.length/ },
  // "{n} experiences": the number of parts rendered below.
  "src/app/combos/[slug]/page.tsx": { count: 1, fact: /kicker=\{`\$\{included\.length\}/ },
};

const EXCLUDED = (file: string) => file.startsWith("src/app/design-system/");

describe("kicker gate", () => {
  it.each(NO_KICKER)("%s has no kicker", (file) => {
    expect(kickerCount(read(file))).toBe(0);
  });

  it("every other kicker is on the counted allow-list", () => {
    const files = [...walk("src/app"), ...walk("src/components")].filter((f) => !EXCLUDED(f));
    const found: Record<string, number> = {};
    for (const file of files) {
      const n = kickerCount(read(file));
      if (n > 0) found[file] = n;
    }
    const expected = Object.fromEntries(Object.entries(ALLOW).map(([f, a]) => [f, a.count]));
    expect(found).toEqual(expected);
  });

  it.each(Object.entries(ALLOW))("%s: the allowed kicker carries a count", (file, { fact }) => {
    expect(read(file)).toMatch(fact);
  });
});
