import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BANNED_ALLOW, BANNED_PHRASES } from "../claims";
import { attractions } from "../data/collections";
import { landingPages, landingBySlug } from "../data/landing-pages";

/**
 * Landing, collection and category copy (frontend review 140, FR-3, FR-14,
 * FR-15; build plan 07, B1-4). The global banned-phrase test covers the same
 * three data files; this one keeps the landing-specific rules next to them.
 */
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

const DATA_FILES = ["src/lib/data/landing-pages.ts", "src/lib/data/collections.ts", "src/lib/data/categories.ts"];

describe("landing page copy", () => {
  it("no landing page repeats its H1 as a benefit title", () => {
    const repeats = landingPages.flatMap((p) =>
      p.benefits
        .filter((b) => {
          const title = b.title.trim().toLowerCase();
          const h1 = p.h1.trim().toLowerCase();
          return title === h1 || title.includes(h1) || h1.includes(title);
        })
        .map((b) => `${p.slug}: "${b.title}"`),
    );
    expect(repeats).toEqual([]);
  });

  it("every benefit survives the banned list, so the benefits block can render", () => {
    const failing = landingPages.flatMap((p) =>
      p.benefits
        .filter((b) => BANNED_PHRASES.some((ph) => ph.pattern.test(`${b.title} ${b.detail}`)))
        .map((b) => `${p.slug}: "${b.title}"`),
    );
    expect(failing).toEqual([]);
  });

  it("no page claims instant confirmation in its data (the label is gated per listing)", () => {
    const text = JSON.stringify(landingPages);
    expect(text).not.toMatch(/instant\s+confirmation/i);
  });

  it("the last-minute page promises no availability, only what happens today", () => {
    const page = landingBySlug("last-minute-dubai-activities")!;
    const text = JSON.stringify(page);
    expect(text).not.toMatch(/real availability|forty-eight hours|re-checked against the supplier/i);
    expect(page.body).toContain("Tell us your date. We check with the operator and reply during our hours.");
    expect(page.internalLinks.some((l) => l.href.includes("when="))).toBe(false);
  });

  it("no page says UPI is the primary or first payment option (O-3)", () => {
    const text = JSON.stringify(landingPages);
    expect(text).not.toMatch(/UPI is the (primary|default|first)/i);
    expect(text).not.toMatch(/UPI first, not buried/i);
  });

  it("no hand-typed combo saving figure (owner change 3)", () => {
    const text = JSON.stringify(landingPages);
    expect(text).not.toMatch(/saves (about )?₹/i);
  });
});

describe("no unbacked scarcity in rendered copy (review L, S-1)", () => {
  // No field holds sell-out data, so body copy, answers and hub facts may not state it as fact.
  // Questions are the visitor's words ("What if it sells out while I'm paying?") and are not checked.
  const SCARCITY = /sells? out|sold out|selling out|unavailable at any price|most likely to be sold out|days ahead (year-round|in winter|between)/i;

  it("landing body and FAQ answers", () => {
    const hits = landingPages.flatMap((p) =>
      [...p.body, ...p.faqs.map((f) => f.a)].filter((t) => SCARCITY.test(t)).map((t) => `${p.slug}: ${t.slice(0, 60)}`),
    );
    expect(hits).toEqual([]);
  });

  it("hub best time, facts and FAQ answers", () => {
    const hits = attractions.flatMap((a) =>
      [a.bestTime, ...a.practical.map((x) => x.value), ...a.faqs.map((f) => f.a)]
        .filter((t) => SCARCITY.test(t))
        .map((t) => `${a.slug}: ${t.slice(0, 60)}`),
    );
    expect(hits).toEqual([]);
  });
});

describe("banned phrases in the three B1-4 data files", () => {
  it.each(DATA_FILES)("%s has no banned phrase outside the allow-list", (file) => {
    const src = read(file);
    const hits = BANNED_PHRASES.filter((b) => b.pattern.test(src))
      .filter((b) => !BANNED_ALLOW.some((a) => a.file === file && a.id === b.id))
      .map((b) => b.id);
    expect(hits).toEqual([]);
  });
});
