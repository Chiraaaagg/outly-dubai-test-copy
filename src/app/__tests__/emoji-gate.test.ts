import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Emoji gate (frontend review 140, FR-53; plan 07 B2-6, plan 10 wave 2B).
 *
 * No emoji in the storefront's source: icons come from Lucide or the brand
 * illustrations. Two exclusions only: `/design-system` (the showcase page)
 * and the country flags inside `phone-input.tsx`, which are the country
 * picker's content (regional-indicator letters, nothing else).
 *
 * The pattern catches characters that draw as emoji by default and any
 * pictograph followed by the emoji variation selector (U+FE0F). It does not
 * match plain text symbols such as the copyright sign or a typographic arrow.
 * The category records keep their `emoji` field (the admin edits it and the
 * server reads it), so the last check makes sure no storefront page prints it.
 */
const root = process.cwd();

function walk(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return name === "__tests__" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu;
const FLAG_LETTER = /^\p{Regional_Indicator}$/u;
const PHONE_INPUT = "src/components/checkout/phone-input.tsx";

/** Emoji found in a file's source, flags allowed only in the phone input. */
function emojiIn(file: string, src: string): string[] {
  const found = src.match(EMOJI) ?? [];
  return file === PHONE_INPUT ? found.filter((e) => !FLAG_LETTER.test(e)) : found;
}

describe("emoji gate", () => {
  it("the pattern finds emoji and leaves text symbols alone", () => {
    expect(emojiIn("x.tsx", "\u{1F42A} \u{1F3D9}\u{FE0F} \u2728 \u{1F4B0}")).toHaveLength(4);
    expect(emojiIn("x.tsx", "\u00A9 \u2192 \u2713 \u20B9 \u00B7")).toEqual([]);
    expect(emojiIn(PHONE_INPUT, "\u{1F1E6}\u{1F1EA}")).toEqual([]);
    expect(emojiIn("x.tsx", "\u{1F1E6}\u{1F1EA}")).toHaveLength(2);
  });

  it("no emoji in src/app or src/components (design-system excluded)", () => {
    const files = [...walk("src/app"), ...walk("src/components")].filter(
      (f) => !f.startsWith("src/app/design-system/"),
    );
    const offenders = files
      .map((file) => ({ file, emoji: emojiIn(file, readFileSync(join(root, file), "utf8")) }))
      .filter((r) => r.emoji.length > 0)
      .map((r) => `${r.file}: ${[...new Set(r.emoji)].join(" ")}`);
    expect(offenders).toEqual([]);
  });

  it("no storefront page renders the category emoji field (admin edits it, so admin is excluded)", () => {
    const files = [...walk("src/app"), ...walk("src/components")].filter(
      (f) => !f.startsWith("src/app/design-system/") && !f.startsWith("src/app/admin/"),
    );
    const offenders = files.filter((file) => /\{\s*\w+(\.\w+)*\.emoji\s*\}/.test(readFileSync(join(root, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});
